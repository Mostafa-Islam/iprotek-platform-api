/**
 * File: src/privileges/classes/classes.service.ts
 * Purpose: Classes for residents (Step 44): timetable, seats, waitlist, attendance. Rules: class-rules.ts.
 *          - saving a class makes its dates (ClassSession). The timetable changes only while nobody has a seat on a coming date (409);
 *            title, price, capacity… any time. More seats → the waitlist moves up; fewer than already booked → 409
 *          - NO OVERBOOKING: every booking, cancelling and capacity change first locks the session row, then counts again
 *          - cancelling a seat promotes the first one waiting (and tells them) in the same transaction
 *          - clashes: facility bookings in the same common area at that time are SHOWN as a warning (core ModuleLinks, Facility Booking);
 *            nothing is closed or cancelled by itself
 *          - scope: assigned = classes of my buildings; company-wide ones are read only for them
 */
import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from "@nestjs/common";
import { diffChanges, type AuditChanges } from "../../audit/audit-redact.js";
import { AuditService } from "../../audit/audit.service.js";
import { AUDIT_ENTITY } from "../../audit/audit.types.js";
import { DataScopeService, type Actor } from "../../auth/data-scope.js";
import { nextCode, withCodeRetry } from "../../common/codes.js";
import { windowLabel } from "../../common/slots/slot-rules.js";
import type { AuditAction, ClassSession, CommunityClass, Prisma } from "../../generated/prisma/client.js";
import { ModuleLinks } from "../../module-links/module-links.js";
import { NotificationService, type Notice, type NoticeText } from "../../notifications/notification.service.js";
import { PrismaService } from "../../prisma/prisma.service.js";
import type { ReportResult } from "../../reports/report.types.js";
import { buildReportWorkbook } from "../../reports/reports-xlsx.js";
import { homesOfResidents, type ResidentHome } from "../../residents/resident-home.js";
import { SettingsService } from "../../settings/settings.service.js";
import { assertTiers, canEditClass, classScope, day, privilegeClock, toDay, toNum, type Clock, type Tx } from "../privilege-context.js";
import type { ClassDto, ClassFilterDto } from "../privilege.schema.js";
import { bookProblem, leaveProblem, MAX_SESSIONS, promoted, seatFor, sessionWindows, type Schedule } from "./class-rules.js";

const PAST_DAYS = 60; // dates shown on the detail page
const INCLUDE = { tiers: { select: { id: true, name: true } }, building: { select: { name: true } } } satisfies Prisma.CommunityClassInclude;
type Row = Prisma.CommunityClassGetPayload<{ include: typeof INCLUDE }>;

const toRow = ({ tiers, building, price, startsOn, endsOn, companyId: _c, createdById: _b, ...c }: Row) => ({ ...c, price: toNum(price), startsOn: day(startsOn), endsOn: day(endsOn), tiers, tierIds: tiers.map((t) => t.id), buildingName: building?.name ?? null });

const scheduleOf = (c: Pick<CommunityClass, "repeat" | "weekdays" | "startsOn" | "endsOn" | "startTime" | "durationMinutes">): Schedule => ({ repeat: c.repeat, weekdays: c.weekdays, startsOn: day(c.startsOn), endsOn: day(c.endsOn), startTime: c.startTime, durationMinutes: c.durationMinutes });
const scheduleKey = (s: Schedule) => [s.repeat, [...s.weekdays].sort((a, b) => a - b).join(""), s.startsOn, s.endsOn, s.startTime, s.durationMinutes].join("|");
const areaName = (type: string) => type.charAt(0).toUpperCase() + type.slice(1).replace(/[-_]/g, " ");

type By = { id: string | null; name: string };

@Injectable()
export class ClassesService {
    constructor(
        private readonly prisma: PrismaService,
        private readonly audit: AuditService,
        private readonly scopes: DataScopeService,
        private readonly settings: SettingsService,
        private readonly links: ModuleLinks, // core: facility bookings in the same area
        private readonly notifications: NotificationService,
    ) { }

    // ---------- Office: read ----------

    async findAll(companyCode: string, userId: string, f: ClassFilterDto) {
        const actor = await this.scopes.actor(userId);
        const text = f.search ? { contains: f.search, mode: "insensitive" as const } : null;
        const rows = await this.prisma.communityClass.findMany({
            where: { AND: [{ company: { code: companyCode } }, classScope(actor.scope), f.status ? { status: f.status } : {}, f.kind ? { kind: f.kind } : {}, text ? { OR: [{ code: text }, { title: text }, { instructor: text }, { placeText: text }] } : {}] },
            orderBy: [{ status: "asc" }, { title: "asc" }],
            include: { ...INCLUDE, sessions: { where: { startsAt: { gt: new Date() }, cancelledAt: null }, orderBy: { startsAt: "asc" }, take: 1, select: { startsAt: true, capacity: true, _count: { select: { bookings: { where: { status: "BOOKED" } } } } } } },
        });
        return rows.map(({ sessions: [next], ...c }) => ({ ...toRow(c), canEdit: canEditClass(actor.scope, c.buildingId), next: next ? { startsAt: next.startsAt, booked: next._count.bookings, capacity: next.capacity } : null }));
    }

    async findOne(companyCode: string, userId: string, id: string) {
        const actor = await this.scopes.actor(userId);
        const c = await this.visible(companyCode, actor, id);
        const sessions = await this.prisma.classSession.findMany({
            where: { classId: id, startsAt: { gte: new Date(Date.now() - PAST_DAYS * 86_400_000) } },
            orderBy: { startsAt: "asc" },
            include: { bookings: { where: { cancelledAt: null }, select: { status: true, attended: true } } },
        });
        const clashes = await this.clashesOf(companyCode, c.placeUnitId, sessions.filter((s) => !s.cancelledAt && s.startsAt > new Date()));
        return {
            ...toRow(c),
            canEdit: canEditClass(actor.scope, c.buildingId),
            sessions: sessions.map(({ bookings, companyId: _c, ...s }) => ({
                ...s,
                day: day(s.day),
                booked: bookings.filter((b) => b.status === "BOOKED").length,
                waiting: bookings.filter((b) => b.status === "WAITLISTED").length,
                attended: bookings.filter((b) => b.attended === true).length,
                clashes: clashes.filter((x) => x.startsAt < s.endsAt && s.startsAt < x.endsAt),
            })),
        };
    }

    // Before saving: which facility bookings are in the same area at these times? A warning only
    async clashes(companyCode: string, userId: string, dto: ClassDto) {
        const actor = await this.scopes.actor(userId);
        await this.placeOf(companyCode, actor, dto, null);
        const { tz } = await privilegeClock(this.prisma, this.settings, companyCode);
        return this.clashesOf(companyCode, dto.placeUnitId, sessionWindows(dto, tz).filter((w) => w.startsAt > new Date()));
    }

    async attendees(companyCode: string, userId: string, sessionId: string) {
        const actor = await this.scopes.actor(userId);
        const s = await this.session(companyCode, actor, sessionId);
        const rows = await this.prisma.classBooking.findMany({ where: { sessionId, OR: [{ cancelledAt: null }, { session: { cancelledAt: { not: null } } }] }, orderBy: [{ status: "asc" }, { queuedAt: "asc" }], select: { id: true, residentId: true, residentName: true, unitNumber: true, buildingName: true, status: true, queuedAt: true, promotedAt: true, attended: true, price: true } });
        return { session: { id: s.id, classId: s.classId, title: s.class.title, startsAt: s.startsAt, endsAt: s.endsAt, capacity: s.capacity, cancelledAt: s.cancelledAt, cancelReason: s.cancelReason, canEdit: canEditClass(actor.scope, s.class.buildingId) }, rows: rows.map((r) => ({ ...r, price: toNum(r.price) })) };
    }

    async exportAttendees(companyCode: string, userId: string, sessionId: string) {
        const { session, rows } = await this.attendees(companyCode, userId, sessionId);
        const { tz } = await privilegeClock(this.prisma, this.settings, companyCode);
        const booked = rows.filter((r) => r.status === "BOOKED");
        const report: ReportResult = {
            key: "class-attendees",
            title: `Attendees — ${session.title}`,
            generatedAt: new Date().toISOString(),
            timeZone: tz,
            filters: [{ label: "When", value: windowLabel(session, tz) }, ...(session.cancelledAt ? [{ label: "Status", value: `Cancelled: ${session.cancelReason}` }] : [])],
            kpis: [
                { label: "Seats booked", value: booked.length },
                { label: "Capacity", value: session.capacity },
                { label: "Attended", value: booked.filter((r) => r.attended).length },
                { label: "Waiting", value: rows.filter((r) => r.status === "WAITLISTED").length },
            ],
            bars: [],
            tables: [
                {
                    title: "Attendees",
                    columns: [
                        { key: "name", label: "Resident" },
                        { key: "building", label: "Building" },
                        { key: "unit", label: "Unit" },
                        { key: "status", label: "Status" },
                        { key: "attended", label: "Attended" },
                        { key: "price", label: "Price", type: "money" },
                        { key: "at", label: "Booked at", type: "date" },
                    ],
                    rows: rows.map((r) => ({ name: r.residentName, building: r.buildingName, unit: r.unitNumber, status: { BOOKED: "Booked", WAITLISTED: "Waiting", CANCELLED: "Cancelled" }[r.status], attended: r.attended === null ? null : r.attended ? "Yes" : "No", price: r.price, at: r.queuedAt.toISOString() })),
                },
            ],
        };
        const buffer = await buildReportWorkbook(report);
        await this.audit.log(this.prisma, { action: "EXPORT", entityType: AUDIT_ENTITY.communityClass, entityId: session.classId, summary: `Exported the attendees of "${session.title}" (${windowLabel(session, tz)}) to Excel` });
        return { buffer, fileName: `class-attendees-${session.startsAt.toISOString().slice(0, 10)}.xlsx` };
    }

    // ---------- Office: write ----------

    async create(companyCode: string, userId: string, dto: ClassDto) {
        const actor = await this.scopes.actor(userId);
        const clock = await privilegeClock(this.prisma, this.settings, companyCode);
        const place = await this.placeOf(companyCode, actor, dto, null);
        await assertTiers(this.prisma, clock.companyId, dto.tierIds);
        const windows = this.windows(dto, clock);
        return withCodeRetry(() =>
            this.prisma.$transaction(async (tx) => {
                const used = await tx.communityClass.findMany({ where: { companyId: clock.companyId }, select: { code: true } });
                const c = await tx.communityClass.create({
                    data: { ...this.fields(dto), ...place, companyId: clock.companyId, code: nextCode("CLS-", 4, used.map((x) => x.code)), createdById: actor.userId, createdByName: actor.name, tiers: { connect: dto.tierIds.map((id) => ({ id })) } },
                    select: { id: true, code: true, buildingId: true, placeUnitId: true },
                });
                await tx.classSession.createMany({ data: windows.map((w) => ({ companyId: clock.companyId, classId: c.id, startsAt: w.startsAt, endsAt: w.endsAt, day: toDay(w.day), capacity: dto.capacity })) });
                await this.log(tx, "CREATE", c, `Added class ${c.code}: ${dto.title} (${windows.length} date(s))`);
                return { id: c.id, code: c.code };
            }),
        );
    }

    async update(companyCode: string, userId: string, id: string, dto: ClassDto) {
        const actor = await this.scopes.actor(userId);
        const clock = await privilegeClock(this.prisma, this.settings, companyCode);
        const before = await this.editable(companyCode, actor, id);
        const place = await this.placeOf(companyCode, actor, dto, before.placeUnitId);
        await assertTiers(this.prisma, clock.companyId, dto.tierIds);
        const newTimetable = scheduleKey(scheduleOf(before)) !== scheduleKey(dto);
        const windows = newTimetable ? this.windows(dto, clock) : [];
        const changes = diffChanges({ ...before, price: toNum(before.price) }, { ...this.fields(dto), ...place });
        if (before.tiers.map((t) => t.id).sort().join() !== [...dto.tierIds].sort().join()) changes.tiers = { from: before.tiers.map((t) => t.name).join(", ") || "all", to: dto.tierIds.length ? `${dto.tierIds.length} tier(s)` : "all" };
        if (Object.keys(changes).length === 0) return { ok: true };

        await this.prisma.$transaction(
            async (tx) => {
                const coming = await this.lockComing(tx, id);
                if (newTimetable) {
                    // Nobody's seat moves by itself
                    const taken = await tx.classBooking.count({ where: { sessionId: { in: coming.map((s) => s.id) }, cancelledAt: null } });
                    if (taken) throw new ConflictException(`${taken} resident(s) have a seat on coming dates — cancel those dates first, or add a new class`);
                    await tx.classBooking.deleteMany({ where: { sessionId: { in: coming.map((s) => s.id) } } }); // only cancelled ones are left
                    await tx.classSession.deleteMany({ where: { id: { in: coming.map((s) => s.id) } } });
                    await tx.classSession.createMany({ data: windows.map((w) => ({ companyId: clock.companyId, classId: id, startsAt: w.startsAt, endsAt: w.endsAt, day: toDay(w.day), capacity: dto.capacity })), skipDuplicates: true });
                } else if (dto.capacity !== before.capacity) {
                    for (const s of coming.filter((x) => !x.cancelledAt)) {
                        const booked = await tx.classBooking.count({ where: { sessionId: s.id, status: "BOOKED" } });
                        if (booked > dto.capacity) throw new ConflictException(`${booked} seats are already booked on ${windowLabel(s, clock.tz)} — the class can't have fewer`);
                        await tx.classSession.update({ where: { id: s.id }, data: { capacity: dto.capacity } });
                        await this.promote(tx, { ...s, capacity: dto.capacity }, { ...before, title: dto.title, titleAr: dto.titleAr }, clock.tz);
                    }
                }
                const done = await tx.communityClass.updateMany({ where: { id, updatedAt: before.updatedAt }, data: { ...this.fields(dto), ...place } });
                if (done.count === 0) throw new ConflictException("Someone changed this class — reload the page and try again");
                await tx.communityClass.update({ where: { id }, data: { tiers: { set: dto.tierIds.map((t) => ({ id: t })) } } });
                await this.log(tx, "UPDATE", before, `Edited class ${before.code}`, changes);
            },
            { timeout: 30_000 },
        );
        return { ok: true };
    }

    async remove(companyCode: string, userId: string, id: string) {
        const c = await this.editable(companyCode, await this.scopes.actor(userId), id);
        const bookings = await this.prisma.classBooking.count({ where: { session: { classId: id } } });
        if (bookings > 0) throw new ConflictException(`${c.title} has bookings — deactivate it instead of deleting`);
        await this.prisma.$transaction(async (tx) => {
            await tx.communityClass.delete({ where: { id } });
            await this.log(tx, "DELETE", c, `Deleted class ${c.code}: ${c.title}`);
        });
        return { ok: true };
    }

    // One date is cancelled: everybody with a seat or on the waitlist is told
    async cancelSession(companyCode: string, userId: string, sessionId: string, reason: string) {
        const actor = await this.scopes.actor(userId);
        const s = await this.session(companyCode, actor, sessionId, true);
        const { tz } = await privilegeClock(this.prisma, this.settings, companyCode);
        if (s.startsAt <= new Date()) throw new ConflictException("This class has already started");
        return this.prisma.$transaction(async (tx) => {
            await this.lock(tx, sessionId);
            const fresh = await tx.classSession.findUniqueOrThrow({ where: { id: sessionId } });
            if (fresh.cancelledAt) throw new ConflictException("This date is already cancelled");
            const people = await tx.classBooking.findMany({ where: { sessionId, cancelledAt: null }, select: { residentId: true } });
            const now = new Date();
            await tx.classSession.update({ where: { id: sessionId }, data: { cancelledAt: now, cancelledByName: actor.name, cancelReason: reason } });
            await tx.classBooking.updateMany({ where: { sessionId, cancelledAt: null }, data: { status: "CANCELLED", cancelledAt: now } });
            const when = windowLabel(s, tz);
            await this.notifications.notifyMany(tx, people.flatMap((p) => this.notice(s.class, sessionId, p.residentId, "cancelled", {
                title: `Cancelled: ${s.class.title}`,
                body: `${when} is cancelled: ${reason}`,
                titleAr: `أُلغيت: ${s.class.titleAr ?? s.class.title}`,
                bodyAr: `أُلغي موعد ${when}: ${reason}`,
            })));
            await this.log(tx, "STATUS_CHANGE", s.class, `${s.class.code}: cancelled ${when} (${people.length} resident(s) told): ${reason}`);
            return { ok: true, told: people.length };
        });
    }

    async mark(companyCode: string, userId: string, bookingId: string, attended: boolean | null) {
        const actor = await this.scopes.actor(userId);
        const b = await this.prisma.classBooking.findFirst({ where: { id: bookingId, company: { code: companyCode }, session: { class: { is: classScope(actor.scope) } } }, include: { session: { include: { class: true } } } });
        if (!b) throw new NotFoundException("Booking not found");
        if (!canEditClass(actor.scope, b.session.class.buildingId)) throw new ForbiddenException("This class belongs to every building — ask an administrator");
        if (b.status !== "BOOKED") throw new ConflictException("Only residents with a seat can be marked");
        if (b.session.startsAt > new Date()) throw new ConflictException("Attendance can be marked once the class has started");
        if (b.attended === attended) return { ok: true };
        await this.prisma.$transaction(async (tx) => {
            await tx.classBooking.update({ where: { id: bookingId }, data: { attended } });
            await this.log(tx, "UPDATE", b.session.class, `${b.session.class.code}: ${b.residentName} ${attended === null ? "not marked" : attended ? "attended" : "didn't come"}`, { attended: { from: b.attended, to: attended } });
        });
        return { ok: true };
    }

    // The office books for a resident (same seats and waitlist; the cut-off doesn't apply to the office)
    async bookFor(companyCode: string, userId: string, sessionId: string, residentId: string) {
        const actor = await this.scopes.actor(userId);
        const s = await this.session(companyCode, actor, sessionId, true);
        const [home] = await homesOfResidents(this.prisma, s.companyId, [residentId]);
        if (!home) throw new BadRequestException("This resident doesn't live in a unit now");
        return this.book(home, sessionId, { id: actor.userId, name: actor.name }, true);
    }

    async cancelFor(companyCode: string, userId: string, bookingId: string) {
        const actor = await this.scopes.actor(userId);
        const b = await this.prisma.classBooking.findFirst({ where: { id: bookingId, company: { code: companyCode }, session: { class: { is: classScope(actor.scope) } } }, select: { session: { select: { class: { select: { buildingId: true } } } } } });
        if (!b) throw new NotFoundException("Booking not found");
        if (!canEditClass(actor.scope, b.session.class.buildingId)) throw new ForbiddenException("This class belongs to every building — ask an administrator");
        return this.leave(bookingId, null);
    }

    // ---------- Residents (my-privileges) ----------

    // Coming dates this resident may book (their building, their tier) with their own place
    async comingFor(home: ResidentHome, tierId: string | null, days = 60) {
        const now = new Date();
        const rows = await this.prisma.classSession.findMany({
            where: { companyId: home.companyId, startsAt: { gt: now, lt: new Date(now.getTime() + days * 86_400_000) }, class: { is: this.forResident(home) }, OR: [{ class: { is: { status: "ACTIVE" } } }, { bookings: { some: { residentId: home.residentId } } }] },
            orderBy: { startsAt: "asc" },
            take: 300,
            include: { class: { include: INCLUDE }, bookings: { where: { cancelledAt: null }, select: { id: true, residentId: true, status: true, queuedAt: true } } },
        });
        return rows.flatMap(({ class: c, bookings, ...s }) => {
            const mine = bookings.find((b) => b.residentId === home.residentId);
            if (s.cancelledAt) return [];
            const allowed = c.tiers.length === 0 || (tierId !== null && c.tiers.some((t) => t.id === tierId));
            const booked = bookings.filter((b) => b.status === "BOOKED").length;
            const waiting = bookings.filter((b) => b.status === "WAITLISTED").sort((a, b) => a.queuedAt.getTime() - b.queuedAt.getTime() || a.id.localeCompare(b.id));
            const rule = { startsAt: s.startsAt, cancelledAt: s.cancelledAt, cutoffHours: c.cutoffHours, classStatus: c.status };
            return [{
                sessionId: s.id,
                classId: c.id,
                title: c.title,
                titleAr: c.titleAr,
                kind: c.kind,
                description: c.description,
                instructor: c.instructor,
                placeText: c.placeText,
                startsAt: s.startsAt,
                endsAt: s.endsAt,
                price: toNum(c.price),
                cutoffHours: c.cutoffHours,
                tierNames: c.tiers.map((t) => t.name),
                allowed,
                seatsLeft: Math.max(0, s.capacity - booked),
                waiting: waiting.length,
                mine: mine ? { bookingId: mine.id, status: mine.status, position: mine.status === "WAITLISTED" ? waiting.findIndex((w) => w.id === mine.id) + 1 : null } : null,
                canBook: !mine && allowed && bookProblem(rule, now) === null,
                canLeave: !!mine && leaveProblem(rule, mine.status, now) === null,
            }];
        });
    }

    // byOffice: no cut-off and no tier check
    async book(home: ResidentHome, sessionId: string, by: By, byOffice = false) {
        const { tz, today } = await privilegeClock(this.prisma, this.settings, home.companyCode);
        return this.prisma.$transaction(async (tx) => {
            await this.lock(tx, sessionId);
            const s = await tx.classSession.findFirst({ where: { id: sessionId, companyId: home.companyId, class: { is: this.forResident(home) } } });
            if (!s) throw new NotFoundException("Class not found");
            const c = await tx.communityClass.findUniqueOrThrow({ where: { id: s.classId }, include: { tiers: { select: { id: true, name: true } } } });
            const problem = bookProblem({ startsAt: s.startsAt, cancelledAt: s.cancelledAt, cutoffHours: byOffice ? 0 : c.cutoffHours, classStatus: c.status }, new Date());
            if (problem) throw new ConflictException(problem);
            if (c.tiers.length && !byOffice) {
                const card = await tx.privilegeCard.findFirst({ where: { residentId: home.residentId, endedAt: null, validUntil: { gte: toDay(today) } }, select: { tierId: true } });
                if (!card || !c.tiers.some((t) => t.id === card.tierId)) throw new ForbiddenException(`This class is for ${c.tiers.map((t) => t.name).join(" and ")} card holders`);
            }
            if (await tx.classBooking.findFirst({ where: { sessionId, residentId: home.residentId, cancelledAt: null }, select: { id: true } })) throw new ConflictException("You already have a place in this class");
            const booked = await tx.classBooking.count({ where: { sessionId, status: "BOOKED" } });
            const status = seatFor(s.capacity, booked);
            const b = await tx.classBooking.create({ data: { companyId: home.companyId, sessionId, residentId: home.residentId, residentName: home.name, unitNumber: home.unitNumber, buildingName: home.buildingName, status, price: c.price, createdById: by.id, createdByName: by.name }, select: { id: true } });
            await this.log(tx, "CREATE", c, `${c.code}: ${home.name} ${status === "BOOKED" ? "booked a seat" : "joined the waitlist"} for ${windowLabel(s, tz)}`, undefined, home);
            return { id: b.id, status };
        });
    }

    // residentId = the resident themselves (cut-off); null = the office
    async leave(bookingId: string, residentId: string | null) {
        const found = await this.prisma.classBooking.findFirst({ where: { id: bookingId, ...(residentId ? { residentId } : {}) }, select: { sessionId: true, company: { select: { code: true } } } });
        if (!found) throw new NotFoundException("Booking not found");
        const { tz } = await privilegeClock(this.prisma, this.settings, found.company.code);
        return this.prisma.$transaction(async (tx) => {
            await this.lock(tx, found.sessionId);
            const b = await tx.classBooking.findUniqueOrThrow({ where: { id: bookingId } });
            const s = await tx.classSession.findUniqueOrThrow({ where: { id: found.sessionId } });
            const c = await tx.communityClass.findUniqueOrThrow({ where: { id: s.classId } });
            const problem = leaveProblem({ startsAt: s.startsAt, cancelledAt: s.cancelledAt, cutoffHours: residentId ? c.cutoffHours : 0, classStatus: c.status }, b.status, new Date());
            if (problem) throw new ConflictException(problem);
            await tx.classBooking.update({ where: { id: bookingId }, data: { status: "CANCELLED", cancelledAt: new Date() } });
            const moved = b.status === "BOOKED" ? await this.promote(tx, s, c, tz) : 0;
            await this.log(tx, "STATUS_CHANGE", c, `${c.code}: ${b.residentName} gave up ${b.status === "BOOKED" ? "a seat" : "a waitlist place"} on ${windowLabel(s, tz)}${moved ? " — the next one waiting got it" : ""}`);
            return { ok: true };
        });
    }

    // ---------- Private ----------

    // The caller holds the session lock
    private async promote(tx: Tx, s: ClassSession, c: Pick<CommunityClass, "title" | "titleAr" | "companyId">, tz: string): Promise<number> {
        if (s.startsAt <= new Date() || s.cancelledAt) return 0;
        const booked = await tx.classBooking.count({ where: { sessionId: s.id, status: "BOOKED" } });
        const waiting = await tx.classBooking.findMany({ where: { sessionId: s.id, status: "WAITLISTED" }, select: { id: true, queuedAt: true, residentId: true } });
        const ids = promoted(s.capacity, booked, waiting);
        if (ids.length === 0) return 0;
        await tx.classBooking.updateMany({ where: { id: { in: ids } }, data: { status: "BOOKED", promotedAt: new Date() } });
        const when = windowLabel(s, tz);
        await this.notifications.notifyMany(tx, waiting.filter((w) => ids.includes(w.id)).flatMap((w) => this.notice(c, s.id, w.residentId, `seat:${w.id}`, {
            title: "You got a seat",
            body: `${c.title}, ${when}: a seat is free and it is yours.`,
            titleAr: "حصلت على مقعد",
            bodyAr: `${c.titleAr ?? c.title}، ${when}: أصبح هناك مقعد متاح وهو لك.`,
        })));
        return ids.length;
    }

    private notice(c: { companyId: string }, sessionId: string, residentId: string | null, kind: string, text: NoticeText): Notice[] {
        if (!residentId) return [];
        return [{ companyId: c.companyId, type: "class-seat", to: { residentId }, text, href: "/my-classes", related: { type: "ClassSession", id: sessionId }, dedupeKey: `class:${sessionId}:${residentId}:${kind}` }];
    }

    private forResident = (home: ResidentHome): Prisma.CommunityClassWhereInput => ({ companyId: home.companyId, OR: [{ buildingId: null }, { buildingId: home.buildingId }] });

    private async lock(tx: Tx, sessionId: string) {
        await tx.$queryRaw`SELECT id FROM "ClassSession" WHERE id = ${sessionId} FOR UPDATE`;
    }

    // Every coming date of a class, locked in one order
    private async lockComing(tx: Tx, classId: string): Promise<ClassSession[]> {
        await tx.$queryRaw`SELECT id FROM "ClassSession" WHERE "classId" = ${classId} AND "startsAt" > now() AT TIME ZONE 'UTC' ORDER BY id FOR UPDATE`;
        return tx.classSession.findMany({ where: { classId, startsAt: { gt: new Date() } }, orderBy: { startsAt: "asc" } });
    }

    private windows(dto: ClassDto, clock: Clock) {
        const all = sessionWindows(dto, clock.tz);
        if (all.length > MAX_SESSIONS) throw new BadRequestException(`A class can have at most ${MAX_SESSIONS} dates — choose an earlier last day`);
        const coming = all.filter((w) => w.startsAt > clock.now);
        if (coming.length === 0) throw new BadRequestException("There is no date in the future with these days — check the days and the time");
        return coming;
    }

    private fields({ tierIds: _t, placeUnitId: _u, placeText: _p, startsOn, endsOn, ...dto }: ClassDto) {
        return { ...dto, startsOn: toDay(startsOn), endsOn: toDay(endsOn) };
    }

    // A common area in my scope (its building must fit the class), or the typed text
    private async placeOf(companyCode: string, actor: Actor, dto: ClassDto, current: string | null): Promise<{ placeUnitId: string | null; placeText: string }> {
        if (!canEditClass(actor.scope, dto.buildingId)) throw new ForbiddenException("Choose one of your own buildings for this class");
        if (dto.buildingId && !(await this.prisma.building.findFirst({ where: { id: dto.buildingId, company: { code: companyCode } }, select: { id: true } }))) throw new BadRequestException("Building not found in your company");
        if (!dto.placeUnitId) return { placeUnitId: null, placeText: dto.placeText };
        const unit = await this.prisma.unit.findFirst({ where: { id: dto.placeUnitId, category: "AREA", company: { code: companyCode } }, select: { id: true, number: true, type: true, buildingId: true, building: { select: { name: true } } } });
        if (!unit) throw new BadRequestException("Common area not found in your company");
        if (unit.id !== current && actor.scope.kind === "assigned" && !actor.scope.buildingIds.includes(unit.buildingId)) throw new ForbiddenException("You can only use the common areas of your own buildings");
        return { placeUnitId: unit.id, placeText: `${areaName(unit.type)} (${unit.number}), ${unit.building.name}` };
    }

    private async clashesOf(companyCode: string, placeUnitId: string | null, windows: { startsAt: Date; endsAt: Date }[]) {
        if (!placeUnitId || windows.length === 0) return [];
        const facilities = await this.links.get("facilities", companyCode);
        return facilities ? facilities.bookingsAt(companyCode, placeUnitId, windows) : [];
    }

    private async visible(companyCode: string, actor: Actor, id: string): Promise<Row> {
        const c = await this.prisma.communityClass.findFirst({ where: { AND: [{ id, company: { code: companyCode } }, classScope(actor.scope)] }, include: INCLUDE });
        if (!c) throw new NotFoundException("Class not found");
        return c;
    }

    private async editable(companyCode: string, actor: Actor, id: string) {
        const c = await this.visible(companyCode, actor, id);
        if (!canEditClass(actor.scope, c.buildingId)) throw new ForbiddenException("This class belongs to every building — ask an administrator to change it");
        return c;
    }

    private async session(companyCode: string, actor: Actor, id: string, edit = false) {
        const s = await this.prisma.classSession.findFirst({ where: { id, company: { code: companyCode }, class: { is: classScope(actor.scope) } }, include: { class: true } });
        if (!s) throw new NotFoundException("Class not found");
        if (edit && !canEditClass(actor.scope, s.class.buildingId)) throw new ForbiddenException("This class belongs to every building — ask an administrator to change it");
        return s;
    }

    private log(tx: Tx, action: AuditAction, c: { id: string; code: string; buildingId: string | null; placeUnitId: string | null }, summary: string, changes?: AuditChanges, home?: ResidentHome) {
        return this.audit.log(tx, { action, entityType: AUDIT_ENTITY.communityClass, entityId: c.id, entityCode: c.code, summary, changes, places: home ? [{ buildingId: home.buildingId, unitId: home.unitId }] : [{ buildingId: c.buildingId, unitId: c.buildingId ? c.placeUnitId : null }] });
    }
}
