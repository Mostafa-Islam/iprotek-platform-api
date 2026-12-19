/**
 * File: src/facilities/bookings/bookings.service.ts
 * Purpose: Facility bookings (Step 37, module "facilities"). Rules:
 *          - residents (bookings.view / .create, a login linked to an ACTIVE resident with an OPEN stay): book facilities
 *            of THEIR building for THEIR unit (another building's facility → 404), see their unit's bookings in a
 *            reduced shape (no office notes, ids of staff, other units), cancel before the facility's cut-off
 *          - the office (facilities.*, data scope: assigned = facilities in my buildings, own = bookings I made) books for
 *            a current resident (facilities.create → CONFIRMED at once), approves / rejects REQUESTED ones, cancels any open
 *            one with a reason, marks CONFIRMED ones completed / no-show from their start (facilities.approve)
 *          - THE rules are booking-rules.ts. An office booking with overrideReason (facilities.approve) skips ONLY the
 *            overridable rules (notice, advance window, limits) and the SAME audit row says "override"
 *          - NO DOUBLE BOOKING: every create / approve runs in ONE transaction that first locks the facility row
 *            (SELECT … FOR UPDATE), then re-reads the open bookings, closures and the unit's counts and checks capacity /
 *            closures / limits — so two bookings of the same facility are checked one after the other (→ 409)
 *          - a facility that needs approval → REQUESTED (it already holds its places, like a confirmed one)
 *          - status changes are conditional (status + updatedAt → 409 when changed meanwhile)
 *          - every change: a FacilityBookingEvent + ONE audit row on the booking, place = the facility's building + area
 *          TODO (Email step): notify the resident when a booking is confirmed / rejected / cancelled, remind the day before.
 */
import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from "@nestjs/common";
import type { FacilityActorType, FacilityBookingEventType, FacilityBookingStatus, Prisma } from "../../generated/prisma/client.js";
import { AuditService } from "../../audit/audit.service.js";
import { AUDIT_ENTITY } from "../../audit/audit.types.js";
import type { AuditChanges } from "../../audit/audit-redact.js";
import { actorCan, DataScopeService, type Actor, type DataScope } from "../../auth/data-scope.js";
import { nextCode, withCodeRetry } from "../../common/codes.js";
import { addDays, zonedMidnight } from "../../common/time-zone.js";
import { UnitRestrictionsService } from "../../locations/restrictions/unit-restrictions.service.js";
import { NotificationService } from "../../notifications/notification.service.js";
import { PrismaService } from "../../prisma/prisma.service.js";
import { facilityRules, FacilitiesService, type VisibleFacility } from "../facilities/facilities.service.js";
import type { AvailabilityDto } from "../facilities/facility.schema.js";
import { bookingListWhere, bookingScopeFilter, facilityScopeFilter, toNum, type FacilityClock } from "../facility-scope.js";
import {
    bookingWindow,
    cancelProblem,
    capacityProblem,
    closureProblem,
    dayCells,
    limitProblems,
    localClock,
    OVERRIDABLE_RULES,
    staticProblems,
    weekRange,
    windowLabel,
    type LocalWindow,
    type Problem,
} from "./booking-rules.js";
import { BOOKING_STATUS_LABEL, bookingMoveError, canMoveBooking, LIMIT_BOOKING_STATUSES, OPEN_BOOKING_STATUSES } from "./booking-status.js";
import type { BookingFilterDto, MyBookingDto, OfficeBookingDto, OptionalNoteDto, ReasonDto, UpdateBookingDto } from "./booking.schema.js";

type Tx = Prisma.TransactionClient;

// Most rows in one list answer (the filters narrow it)
const LIST_LIMIT = 500;

// Finished bookings a resident still sees (days)
const RESIDENT_PAST_DAYS = 90;

// What the office list / detail show
const OFFICE_SELECT = {
    id: true,
    code: true,
    status: true,
    startsAt: true,
    endsAt: true,
    guests: true,
    pax: true,
    notes: true,
    officeNotes: true,
    fee: true,
    deposit: true,
    source: true,
    bookedByName: true,
    decidedByName: true,
    decidedAt: true,
    reason: true,
    rulesOverridden: true,
    closureFlag: true,
    closureNote: true,
    closedAt: true,
    createdAt: true,
    updatedAt: true,
    residentId: true,
    residentName: true,
    facility: { select: { id: true, code: true, name: true, kind: true, requiresApproval: true } },
    building: { select: { id: true, code: true, name: true } },
    unit: { select: { id: true, number: true } },
} satisfies Prisma.FacilityBookingSelect;
type OfficeRow = Prisma.FacilityBookingGetPayload<{ select: typeof OFFICE_SELECT }>;

// The booking as it is now (rules + messages)
const CURRENT_SELECT = {
    id: true,
    companyId: true,
    code: true,
    status: true,
    startsAt: true,
    endsAt: true,
    updatedAt: true,
    unitId: true,
    residentId: true,
    residentName: true,
    closureFlag: true,
    facility: { select: { id: true, code: true, name: true, buildingId: true, unitId: true, cancelCutoffHours: true } },
} satisfies Prisma.FacilityBookingSelect;
type Current = Prisma.FacilityBookingGetPayload<{ select: typeof CURRENT_SELECT }>;

// The resident's view: no office notes, staff names, other units or ids of the office
const RESIDENT_SELECT = {
    id: true,
    code: true,
    status: true,
    startsAt: true,
    endsAt: true,
    guests: true,
    notes: true,
    fee: true,
    deposit: true,
    reason: true,
    closureFlag: true,
    residentName: true,
    createdAt: true,
    facility: { select: { id: true, name: true, kind: true, cancelCutoffHours: true, building: { select: { name: true } } } },
} satisfies Prisma.FacilityBookingSelect;

// Who acts in an event
type EventActor = { type: FacilityActorType; id: string | null; name: string };
const office = (actor: Actor): EventActor => ({ type: "OFFICE", id: actor.userId, name: actor.name });

// The resident behind a login with their open stay (My bookings)
export type Me = { residentId: string; name: string; type: string; companyId: string; stayId: string; unitId: string; unitNumber: string; buildingId: string; buildingName: string };

// The facility fields the booking code needs (office: findVisible; resident: own building)
type BookableFacility = Pick<
    VisibleFacility,
    | "id" | "companyId" | "code" | "name" | "status" | "buildingId" | "unitId" | "requiresApproval" | "fee" | "deposit" | "capacity" | "maxGuests" | "mode" | "slotMinutes"
    | "minMinutes" | "maxMinutes" | "openingHours" | "minNoticeHours" | "maxAdvanceDays" | "cancelCutoffHours" | "maxPerDay" | "maxPerWeek" | "allowedTypes"
>;

// What one new booking needs
type BookInput = {
    facility: BookableFacility;
    resident: { id: string; name: string; type: string; stayId: string; unitId: string; unitNumber: string };
    window: LocalWindow;
    guests: number;
    notes: string | null;
    officeNotes: string | null;
    by: EventActor;
    overrideReason: string | null; // office only (facilities.approve)
    clock: FacilityClock;
};

@Injectable()
export class BookingsService {
    constructor(
        private readonly prisma: PrismaService,
        private readonly facilities: FacilitiesService, // same module
        private readonly scopes: DataScopeService, // core: data scope
        private readonly audit: AuditService, // core audit log
        private readonly restrictions: UnitRestrictionsService, // core: "bookings blocked" (by hand / rent overdue)
        private readonly notifications: NotificationService, // core: the resident hears the decision (Step 44)
    ) { }

    // ---------- Read (office) ----------

    // GET /bookings: rows of the filter + the quick-view counts (same scope)
    async findAll(companyCode: string, userId: string, filter: BookingFilterDto) {
        const actor = await this.scopes.actor(userId);
        const clock = await this.facilities.clock(companyCode);
        const base: Prisma.FacilityBookingWhereInput[] = [{ company: { code: companyCode } }, bookingScopeFilter(actor.scope)];
        const count = (view: BookingFilterDto["view"]) => this.prisma.facilityBooking.count({ where: { AND: [...base, ...bookingListWhere({ view }, clock)] } });
        const [rows, toApprove, today, upcoming, closure, ended] = await Promise.all([
            this.prisma.facilityBooking.findMany({ where: { AND: [...base, ...bookingListWhere(filter, clock)] }, orderBy: orderFor(filter.view), take: LIST_LIMIT, select: OFFICE_SELECT }),
            count("to-approve"),
            count("today"),
            count("upcoming"),
            count("closure"),
            count("ended"),
        ]);
        return { bookings: rows.map(toBooking), counts: { toApprove, today, upcoming, closure, ended }, today: clock.todayIso, truncated: rows.length === LIST_LIMIT };
    }

    // GET /bookings/:id: one booking + its timeline
    async findOne(companyCode: string, userId: string, id: string) {
        const actor = await this.scopes.actor(userId);
        const row = await this.prisma.facilityBooking.findFirst({
            where: { AND: [{ id, company: { code: companyCode } }, bookingScopeFilter(actor.scope)] },
            select: { ...OFFICE_SELECT, events: { orderBy: { at: "asc" }, select: { id: true, type: true, note: true, actorType: true, actorName: true, at: true } } },
        });
        if (!row) throw new NotFoundException("Booking not found");
        const { events, ...rest } = row;
        return { ...toBooking(rest), events };
    }

    // GET /bookings/form-options: ACTIVE facilities in scope + current residents of their buildings (book on behalf)
    // TODO: replace big lists in form-options with search endpoints (async pickers)
    async formOptions(companyCode: string, userId: string) {
        const actor = await this.scopes.actor(userId);
        const facilities = await this.prisma.facility.findMany({
            where: { AND: [{ company: { code: companyCode }, status: "ACTIVE" }, facilityScopeFilter(actor.scope)] },
            orderBy: [{ building: { code: "asc" } }, { name: "asc" }],
            select: { id: true, code: true, name: true, kind: true, buildingId: true, capacity: true, maxGuests: true, mode: true, slotMinutes: true, minMinutes: true, maxMinutes: true, openingHours: true, allowedTypes: true, requiresApproval: true },
        });
        const buildingIds = [...new Set(facilities.map((f) => f.buildingId))];
        const stays = await this.prisma.residentStay.findMany({
            where: { buildingId: { in: buildingIds }, movedOutOn: null, resident: { is: { status: "ACTIVE" } } },
            orderBy: [{ unit: { number: "asc" } }, { residentName: "asc" }],
            select: { residentId: true, residentName: true, type: true, buildingId: true, unit: { select: { id: true, number: true } } },
        });
        return {
            facilities,
            residents: stays.map((s) => ({ residentId: s.residentId!, name: s.residentName, type: s.type, buildingId: s.buildingId, unitId: s.unit.id, unitNumber: s.unit.number })),
            canOverride: actorCan(actor, "facilities.approve"),
        };
    }

    // GET /facilities/:id/availability: the grid of 1–7 days + who booked (office)
    async availability(companyCode: string, userId: string, facilityId: string, dto: AvailabilityDto) {
        const actor = await this.scopes.actor(userId);
        const facility = await this.facilities.findVisible(companyCode, actor, facilityId);
        const clock = await this.facilities.clock(companyCode);
        return this.grid(facility, dto, clock, true);
    }

    // ---------- Write (office) ----------

    // POST /bookings → for a current resident of the facility's building (CONFIRMED at once)
    async createForResident(companyCode: string, userId: string, dto: OfficeBookingDto) {
        const actor = await this.scopes.actor(userId);
        if (dto.overrideReason && !actorCan(actor, "facilities.approve")) throw new ForbiddenException("Only users who approve bookings can override the booking rules");
        const facility = await this.facilities.findVisible(companyCode, actor, dto.facilityId);
        const resident = await this.prisma.resident.findFirst({
            where: { id: dto.residentId, companyId: facility.companyId },
            select: { id: true, name: true, status: true, stays: { where: { movedOutOn: null }, select: { id: true, type: true, buildingId: true, unit: { select: { id: true, number: true } } } } },
        });
        if (!resident) throw new BadRequestException("Resident not found in your company");
        const stay = resident.stays[0];
        if (resident.status !== "ACTIVE" || !stay) throw new BadRequestException(`${resident.name} doesn't live in a unit now`);
        if (stay.buildingId !== facility.buildingId) throw new BadRequestException(`${resident.name} doesn't live in ${facility.building.name}`);

        const clock = await this.facilities.clock(companyCode);
        return this.book({
            facility,
            resident: { id: resident.id, name: resident.name, type: stay.type, stayId: stay.id, unitId: stay.unit.id, unitNumber: stay.unit.number },
            window: this.window(dto, clock.tz),
            guests: dto.guests,
            notes: dto.notes || null,
            officeNotes: dto.officeNotes || null,
            by: office(actor),
            overrideReason: dto.overrideReason || null,
            clock,
        });
    }

    // POST /bookings/:id/approve → REQUESTED → CONFIRMED (closures re-checked under the facility lock)
    async approve(companyCode: string, userId: string, id: string, dto: OptionalNoteDto) {
        const actor = await this.scopes.actor(userId);
        const current = await this.findVisible(companyCode, actor, id);
        this.assertMove(current, "CONFIRMED");
        if (current.startsAt <= new Date()) throw new BadRequestException("This booking has already started — reject or cancel it");
        const clock = await this.facilities.clock(companyCode);
        const by = office(actor);

        await this.prisma.$transaction(async (tx) => {
            await this.lockFacility(tx, current.facility.id);
            const problem = closureProblem(current, await this.closuresIn(tx, current.facility, current), clock.tz);
            if (problem) throw new BadRequestException(`${problem.message} — cancel the booking instead`);
            await this.claim(tx, current, { status: "CONFIRMED", decidedById: by.id, decidedByName: by.name, decidedAt: new Date() });
            await this.event(tx, current, "APPROVED", by, dto.note || null);
            await this.auditRow(tx, current, "STATUS_CHANGE", `${current.code}: approved ${current.facility.name} ${windowLabel(current, clock.tz)} for ${current.residentName}`, { status: { from: "REQUESTED", to: "CONFIRMED" } });
            await this.tellResident(tx, current, "CONFIRMED", clock.tz, null);
        });
        return { ok: true };
    }

    // POST /bookings/:id/reject → REQUESTED → REJECTED (reason)
    async reject(companyCode: string, userId: string, id: string, dto: ReasonDto) {
        return this.finish(companyCode, userId, id, "REJECTED", dto.reason, "REJECT");
    }

    // POST /bookings/:id/cancel → any open booking, by the office (reason)
    async cancel(companyCode: string, userId: string, id: string, dto: ReasonDto) {
        return this.finish(companyCode, userId, id, "CANCELLED", dto.reason, "STATUS_CHANGE");
    }

    // POST /bookings/:id/complete · /no-show → CONFIRMED, from the start time on
    async complete(companyCode: string, userId: string, id: string, dto: OptionalNoteDto) {
        return this.finish(companyCode, userId, id, "COMPLETED", dto.note || null, "STATUS_CHANGE");
    }

    async noShow(companyCode: string, userId: string, id: string, dto: OptionalNoteDto) {
        return this.finish(companyCode, userId, id, "NO_SHOW", dto.note || null, "STATUS_CHANGE");
    }

    // PATCH /bookings/:id → office notes
    async update(companyCode: string, userId: string, id: string, dto: UpdateBookingDto) {
        const actor = await this.scopes.actor(userId);
        const current = await this.findVisible(companyCode, actor, id);
        const before = await this.prisma.facilityBooking.findUnique({ where: { id }, select: { officeNotes: true } });
        const next = dto.officeNotes || null;
        if ((before?.officeNotes ?? null) === next) return { ok: true };
        await this.prisma.$transaction(async (tx) => {
            await this.claim(tx, current, { officeNotes: next });
            await this.auditRow(tx, current, "UPDATE", `${current.code}: office notes edited`, { officeNotes: { from: before?.officeNotes ?? null, to: next } });
        });
        return { ok: true };
    }

    // ---------- Resident (bookings.view / .create) ----------

    // GET /my-bookings: my unit's bookings (upcoming + the last 90 days) and whether the unit is blocked.
    // Not a resident login (e.g. an Auditor with bookings.view) → an empty answer, not an error.
    async mine(companyCode: string, userId: string) {
        const me = await this.residentOf(companyCode, userId);
        if (!me) return { resident: false, unitNumber: null, buildingName: null, blockedReason: null, bookings: [] };
        const since = new Date(Date.now() - RESIDENT_PAST_DAYS * 86_400_000);
        const [rows, blockedReason] = await Promise.all([
            this.prisma.facilityBooking.findMany({
                where: { companyId: me.companyId, unitId: me.unitId, OR: [{ closedAt: null }, { startsAt: { gte: since } }] },
                orderBy: [{ startsAt: "desc" }],
                select: RESIDENT_SELECT,
            }),
            this.restrictions.reasonFor(me.unitId, "FACILITY_BOOKING"),
        ]);
        const now = new Date();
        return {
            resident: true,
            unitNumber: me.unitNumber,
            buildingName: me.buildingName,
            blockedReason,
            bookings: rows.map(({ facility, fee, deposit, ...b }) => ({
                ...b,
                fee: toNum(fee),
                deposit: toNum(deposit),
                facilityId: facility.id,
                facilityName: facility.name,
                facilityKind: facility.kind,
                buildingName: facility.building.name,
                cancelCutoffHours: facility.cancelCutoffHours,
                canCancel: OPEN_BOOKING_STATUSES.includes(b.status) && !cancelProblem(b.startsAt, facility.cancelCutoffHours, now),
            })),
        };
    }

    // GET /my-bookings/facilities: ACTIVE facilities of my building (+ whether my type may book each)
    async myFacilities(companyCode: string, userId: string) {
        const me = await this.residentOf(companyCode, userId);
        if (!me) return { resident: false, facilities: [] };
        const rows = await this.prisma.facility.findMany({
            where: { companyId: me.companyId, buildingId: me.buildingId, status: "ACTIVE" },
            orderBy: { name: "asc" },
            select: {
                id: true,
                name: true,
                nameAr: true,
                kind: true,
                description: true,
                rulesText: true,
                capacity: true,
                maxGuests: true,
                mode: true,
                slotMinutes: true,
                minMinutes: true,
                maxMinutes: true,
                openingHours: true,
                minNoticeHours: true,
                maxAdvanceDays: true,
                cancelCutoffHours: true,
                maxPerDay: true,
                maxPerWeek: true,
                allowedTypes: true,
                requiresApproval: true,
                fee: true,
                deposit: true,
                level: { select: { name: true } },
                unit: { select: { number: true } },
                photos: { orderBy: [{ isMain: "desc" }, { createdAt: "asc" }], select: { id: true } },
            },
        });
        return {
            resident: true,
            buildingName: me.buildingName,
            unitNumber: me.unitNumber,
            facilities: rows.map(({ allowedTypes, fee, deposit, level, unit, photos, ...f }) => ({
                ...f,
                fee: toNum(fee),
                deposit: toNum(deposit),
                levelName: level?.name ?? null,
                areaNumber: unit?.number ?? null,
                photoIds: photos.map((p) => p.id),
                canBook: allowedTypes.includes(me.type as never),
            })),
        };
    }

    // GET /my-bookings/facilities/:id/availability: free / full / closed cells only (never who booked)
    async myAvailability(companyCode: string, userId: string, facilityId: string, dto: AvailabilityDto) {
        const me = await this.requireResident(companyCode, userId);
        const facility = await this.myFacility(me, facilityId);
        const clock = await this.facilities.clock(companyCode);
        return this.grid(facility, dto, clock, false);
    }

    // POST /my-bookings → for my unit (REQUESTED when the facility needs approval, else CONFIRMED)
    async bookMine(companyCode: string, userId: string, dto: MyBookingDto) {
        const me = await this.requireResident(companyCode, userId);
        const facility = await this.myFacility(me, dto.facilityId);
        const clock = await this.facilities.clock(companyCode);
        return this.book({
            facility,
            resident: { id: me.residentId, name: me.name, type: me.type, stayId: me.stayId, unitId: me.unitId, unitNumber: me.unitNumber },
            window: this.window(dto, clock.tz),
            guests: dto.guests,
            notes: dto.notes || null,
            officeNotes: null,
            by: { type: "RESIDENT", id: userId, name: me.name },
            overrideReason: null,
            clock,
        });
    }

    // POST /my-bookings/:id/cancel → my unit's open booking, before the facility's cut-off
    async cancelMine(companyCode: string, userId: string, id: string) {
        const me = await this.requireResident(companyCode, userId);
        const current = await this.prisma.facilityBooking.findFirst({ where: { id, companyId: me.companyId, unitId: me.unitId }, select: CURRENT_SELECT });
        if (!current) throw new NotFoundException("Booking not found");
        this.assertMove(current, "CANCELLED");
        const problem = cancelProblem(current.startsAt, current.facility.cancelCutoffHours, new Date());
        if (problem) throw new ConflictException(problem);
        const clock = await this.facilities.clock(companyCode);
        const by: EventActor = { type: "RESIDENT", id: userId, name: me.name };

        await this.prisma.$transaction(async (tx) => {
            await this.claim(tx, current, { status: "CANCELLED", closedAt: new Date(), decidedById: userId, decidedByName: me.name, decidedAt: new Date(), reason: "Cancelled by the resident" });
            await this.event(tx, current, "CANCELLED", by, "Cancelled by the resident");
            await this.auditRow(tx, current, "STATUS_CHANGE", `${current.code}: ${me.name} (resident) cancelled ${current.facility.name} ${windowLabel(current, clock.tz)}`, { status: { from: current.status, to: "CANCELLED" } });
        });
        return { ok: true };
    }

    // The resident behind a login, with their open stay → null when not a resident login (or no open stay)
    async residentOf(companyCode: string, userId: string): Promise<Me | null> {
        const r = await this.prisma.resident.findFirst({
            where: { userId, company: { code: companyCode }, status: "ACTIVE" },
            select: {
                id: true,
                name: true,
                companyId: true,
                stays: { where: { movedOutOn: null }, select: { id: true, type: true, unit: { select: { id: true, number: true } }, building: { select: { id: true, name: true } } } },
            },
        });
        const stay = r?.stays[0];
        if (!r || !stay) return null;
        return { residentId: r.id, name: r.name, type: stay.type, companyId: r.companyId, stayId: stay.id, unitId: stay.unit.id, unitNumber: stay.unit.number, buildingId: stay.building.id, buildingName: stay.building.name };
    }

    // Same, but 403 when the login isn't a current resident (writes and the grid)
    async requireResident(companyCode: string, userId: string): Promise<Me> {
        const me = await this.residentOf(companyCode, userId);
        if (!me) throw new ForbiddenException("Facility booking is for residents with a portal login who live in a unit now");
        return me;
    }

    // ---------- Dashboard (same numbers as the list's quick views) ----------

    // "Bookings to approve" (oldest request first) and "Today's bookings" in the actor's scope
    async dashboardLists(companyCode: string, scope: DataScope, take: number, wants: { toApprove: boolean; today: boolean }) {
        const clock = await this.facilities.clock(companyCode);
        const base: Prisma.FacilityBookingWhereInput[] = [{ company: { code: companyCode } }, bookingScopeFilter(scope)];
        const list = async (view: "to-approve" | "today") => {
            const where = { AND: [...base, ...bookingListWhere({ view }, clock)] };
            const [total, rows] = await Promise.all([this.prisma.facilityBooking.count({ where }), this.prisma.facilityBooking.findMany({ where, orderBy: orderFor(view), take, select: OFFICE_SELECT })]);
            return { total, rows: rows.map(toBooking) };
        };
        const [toApprove, today] = await Promise.all([wants.toApprove ? list("to-approve") : undefined, wants.today ? list("today") : undefined]);
        return { toApprove, today };
    }

    // ---------- The one booking writer ----------

    private async book(input: BookInput) {
        const { facility, resident, window, clock } = input;
        const rules = facilityRules(facility);
        const blockedReason = await this.restrictions.reasonFor(resident.unitId, "FACILITY_BOOKING");

        // 1. Rules that don't need other bookings (an override drops only the overridable ones)
        const overridden: Problem[] = [];
        const keep = (problems: Problem[]) => {
            const left = input.overrideReason ? problems.filter((p) => !OVERRIDABLE_RULES.includes(p.rule)) : problems;
            if (input.overrideReason) overridden.push(...problems.filter((p) => OVERRIDABLE_RULES.includes(p.rule)));
            return left;
        };
        const first = keep(staticProblems({ facility: rules, window, guests: input.guests, residentType: resident.type, blockedReason, now: clock.now, todayIso: clock.todayIso }))[0];
        if (first) throw new BadRequestException(first.message);

        const pax = 1 + input.guests;
        const status: FacilityBookingStatus = input.by.type === "RESIDENT" && facility.requiresApproval ? "REQUESTED" : "CONFIRMED";
        const day = new Date(`${window.date}T00:00:00.000Z`);
        const week = weekRange(window.date, clock.weekStart);
        const label = windowLabel(window, clock.tz);

        // 2. Under the facility lock: capacity, closures, limits — then the insert (a code clash retries the whole transaction)
        return withCodeRetry(() =>
            this.prisma.$transaction(async (tx) => {
                await this.lockFacility(tx, facility.id);

                const taken = await tx.facilityBooking.findMany({
                    where: { facilityId: facility.id, status: { in: OPEN_BOOKING_STATUSES }, startsAt: { lt: window.endsAt }, endsAt: { gt: window.startsAt } },
                    select: { startsAt: true, endsAt: true, pax: true },
                });
                const full = capacityProblem(facility.capacity, pax, window, taken);
                if (full) throw new ConflictException(full.message);

                const closed = closureProblem(window, await this.closuresIn(tx, facility, window), clock.tz);
                if (closed) throw new BadRequestException(closed.message);

                const counted = { facilityId: facility.id, unitId: resident.unitId, status: { in: LIMIT_BOOKING_STATUSES } };
                const countDay = await tx.facilityBooking.count({ where: { ...counted, day } });
                const countWeek = await tx.facilityBooking.count({ where: { ...counted, day: { gte: new Date(`${week.first}T00:00:00.000Z`), lte: new Date(`${week.last}T00:00:00.000Z`) } } });
                const limit = keep(limitProblems(rules, countDay, countWeek))[0];
                if (limit) throw new BadRequestException(limit.message);

                const code = await this.nextBookingCode(tx, facility.companyId);
                const now = new Date();
                const created = await tx.facilityBooking.create({
                    data: {
                        companyId: facility.companyId,
                        code,
                        facilityId: facility.id,
                        buildingId: facility.buildingId,
                        unitId: resident.unitId,
                        residentId: resident.id,
                        residentName: resident.name,
                        stayId: resident.stayId,
                        startsAt: window.startsAt,
                        endsAt: window.endsAt,
                        day,
                        guests: input.guests,
                        pax,
                        notes: input.notes,
                        officeNotes: input.officeNotes,
                        status,
                        fee: facility.fee,
                        deposit: facility.deposit,
                        source: input.by.type,
                        bookedById: input.by.id,
                        bookedByName: input.by.name,
                        rulesOverridden: overridden.length > 0,
                        ...(status === "CONFIRMED" && input.by.type === "OFFICE" ? { decidedById: input.by.id, decidedByName: input.by.name, decidedAt: now } : {}),
                    },
                    select: { id: true, code: true },
                });

                const who = input.by.type === "RESIDENT" ? `${input.by.name} (resident)` : `${input.by.name} for ${resident.name}`;
                const overrideText = overridden.length ? ` — override: ${input.overrideReason} (${overridden.map((p) => p.message).join("; ")})` : "";
                const eventNote = [status === "REQUESTED" ? "Waiting for approval" : null, overridden.length ? `Rules overridden: ${input.overrideReason}` : null].filter(Boolean).join(" — ") || null;
                await tx.facilityBookingEvent.create({ data: { companyId: facility.companyId, bookingId: created.id, type: "CREATED", note: eventNote, actorType: input.by.type, actorId: input.by.id, actorName: input.by.name } });
                await this.audit.log(tx, {
                    action: "CREATE",
                    entityType: AUDIT_ENTITY.facilityBooking,
                    entityId: created.id,
                    entityCode: created.code,
                    summary: `${created.code}: ${who} booked ${facility.name} ${label} (${resident.unitNumber}, ${pax} ${pax === 1 ? "person" : "people"})${status === "REQUESTED" ? " — waiting for approval" : ""}${overrideText}`,
                    changes: {
                        status: { from: null, to: status },
                        time: { from: null, to: label },
                        unit: { from: null, to: resident.unitNumber },
                        ...(overridden.length ? { override: { from: null, to: `${input.overrideReason} (${overridden.map((p) => p.rule).join(", ")})` } } : {}),
                    },
                    places: [{ buildingId: facility.buildingId, unitId: facility.unitId }],
                });
                return { ok: true, id: created.id, code: created.code, status };
            }),
        );
    }

    // ---------- Private helpers ----------

    // REJECTED / CANCELLED / COMPLETED / NO_SHOW by the office (facilities.approve on the route)
    private async finish(companyCode: string, userId: string, id: string, to: FacilityBookingStatus, note: string | null, action: "REJECT" | "STATUS_CHANGE") {
        const actor = await this.scopes.actor(userId);
        const current = await this.findVisible(companyCode, actor, id);
        this.assertMove(current, to);
        if ((to === "COMPLETED" || to === "NO_SHOW") && current.startsAt > new Date()) throw new BadRequestException("A booking can be marked completed or no-show from its start time on");
        const clock = await this.facilities.clock(companyCode);
        const by = office(actor);
        const type: FacilityBookingEventType = to === "REJECTED" ? "REJECTED" : to === "CANCELLED" ? "CANCELLED" : to === "COMPLETED" ? "COMPLETED" : "NO_SHOW";
        const verb = { REJECTED: "rejected", CANCELLED: "cancelled", COMPLETED: "marked completed", NO_SHOW: "marked no-show" }[to as "REJECTED"];

        await this.prisma.$transaction(async (tx) => {
            await this.claim(tx, current, { status: to, closedAt: new Date(), decidedById: by.id, decidedByName: by.name, decidedAt: new Date(), reason: note, closureFlag: false });
            await this.event(tx, current, type, by, note);
            await this.auditRow(tx, current, action, `${current.code}: ${verb} ${current.facility.name} ${windowLabel(current, clock.tz)} of ${current.residentName}${note ? ` — ${note}` : ""}`, {
                status: { from: current.status, to },
            });
            if (to === "REJECTED" || to === "CANCELLED") await this.tellResident(tx, current, to, clock.tz, note);
        });
        return { ok: true };
    }

    // The office decided → the resident is told (core notifications, same transaction)
    private async tellResident(tx: Tx, b: Current, to: "CONFIRMED" | "REJECTED" | "CANCELLED", tz: string, reason: string | null) {
        if (!b.residentId) return;
        const when = `${b.facility.name}, ${windowLabel(b, tz)}`;
        const text = {
            CONFIRMED: { title: "Booking approved", body: when, titleAr: "تمت الموافقة على الحجز", bodyAr: when },
            REJECTED: { title: "Booking not approved", body: `${when}${reason ? `: ${reason}` : ""}`, titleAr: "لم تتم الموافقة على الحجز", bodyAr: `${when}${reason ? `: ${reason}` : ""}` },
            CANCELLED: { title: "Booking cancelled by the office", body: `${when}${reason ? `: ${reason}` : ""}`, titleAr: "ألغى المكتب الحجز", bodyAr: `${when}${reason ? `: ${reason}` : ""}` },
        }[to];
        await this.notifications.notify(tx, { companyId: b.companyId, type: "booking-decision", to: { residentId: b.residentId }, text, href: "/my-bookings", related: { type: "FacilityBooking", id: b.id }, dedupeKey: `booking:${b.id}:${to}` });
    }

    // The grid of 1–7 days from "from" (default today): cells + (office) the bookings of each day
    private async grid(facility: BookableFacility, dto: AvailabilityDto, clock: FacilityClock, withBookings: boolean) {
        const from = dto.from ?? clock.todayIso;
        const start = zonedMidnight(from, clock.tz);
        const end = zonedMidnight(addDays(from, dto.days), clock.tz);
        const span = { startsAt: start, endsAt: end };
        const [taken, closures] = await Promise.all([
            this.prisma.facilityBooking.findMany({
                where: { facilityId: facility.id, status: { in: withBookings ? ["REQUESTED", "CONFIRMED", "COMPLETED", "NO_SHOW"] : OPEN_BOOKING_STATUSES }, startsAt: { lt: end }, endsAt: { gt: start } },
                orderBy: { startsAt: "asc" },
                select: { id: true, code: true, status: true, startsAt: true, endsAt: true, pax: true, residentName: true, unit: { select: { number: true } } },
            }),
            this.closuresIn(this.prisma, facility, span),
        ]);
        const open = taken.filter((t) => OPEN_BOOKING_STATUSES.includes(t.status));
        const rules = facilityRules(facility);
        const days = Array.from({ length: dto.days }, (_, i) => addDays(from, i)).map((date) => ({
            date,
            cells: dayCells(rules, date, clock.tz, open, closures, clock.now),
            ...(withBookings
                ? {
                      bookings: taken
                          .filter((t) => t.startsAt >= zonedMidnight(date, clock.tz) && t.startsAt < zonedMidnight(addDays(date, 1), clock.tz))
                          .map((t) => ({ id: t.id, code: t.code, status: t.status, start: localClock(t.startsAt, clock.tz), end: localClock(t.endsAt, clock.tz), pax: t.pax, residentName: t.residentName, unitNumber: t.unit.number })),
                  }
                : {}),
        }));
        return {
            facilityId: facility.id,
            capacity: facility.capacity,
            mode: facility.mode,
            today: clock.todayIso,
            days,
            closures: closures.map((c) => ({ startsAt: c.startsAt, endsAt: c.endsAt, reason: c.reason })),
        };
    }

    // Closures of this facility or of its whole building overlapping the window
    private closuresIn(db: Tx | PrismaService, facility: { id: string; buildingId: string }, window: { startsAt: Date; endsAt: Date }) {
        return db.facilityClosure.findMany({
            where: { OR: [{ facilityId: facility.id }, { buildingId: facility.buildingId }], startsAt: { lt: window.endsAt }, endsAt: { gt: window.startsAt } },
            orderBy: { startsAt: "asc" },
            select: { startsAt: true, endsAt: true, reason: true },
        });
    }

    // THE concurrency guard: locks the facility row until the transaction ends (parameterised, fixed SQL)
    private async lockFacility(tx: Tx, facilityId: string) {
        await tx.$queryRaw`SELECT id FROM "Facility" WHERE id = ${facilityId} FOR UPDATE`;
    }

    // BKG-000001: highest number in use + 1 (read by SQL — a company has many bookings); a clash → withCodeRetry
    private async nextBookingCode(tx: Tx, companyId: string) {
        const [row] = await tx.$queryRaw<{ n: number | null }[]>`SELECT max(CAST(substring("code" from 5) AS integer)) AS n FROM "FacilityBooking" WHERE "companyId" = ${companyId}`;
        return nextCode("BKG-", 6, row?.n ? [`BKG-${row.n}`] : []);
    }

    // My building's facility (any status: the rules say "not taking bookings") → 404 for another building
    private async myFacility(me: Me, facilityId: string): Promise<BookableFacility> {
        const facility = await this.prisma.facility.findFirst({ where: { id: facilityId, companyId: me.companyId, buildingId: me.buildingId } });
        if (!facility) throw new NotFoundException("Facility not found");
        return facility;
    }

    // Body → window (400 with the rule's message)
    private window(input: { date: string; start: string; end: string }, tz: string): LocalWindow {
        const w = bookingWindow(input, tz);
        if ("error" in w) throw new BadRequestException(w.error);
        return w;
    }

    // Booking of this company inside the booking scope → 404
    private async findVisible(companyCode: string, actor: Actor, id: string): Promise<Current> {
        const row = await this.prisma.facilityBooking.findFirst({ where: { AND: [{ id, company: { code: companyCode } }, bookingScopeFilter(actor.scope)] }, select: CURRENT_SELECT });
        if (!row) throw new NotFoundException("Booking not found");
        return row;
    }

    // Allowed status move → else 409
    private assertMove(current: Current, to: FacilityBookingStatus) {
        if (!canMoveBooking(current.status, to)) throw new ConflictException(bookingMoveError(current.status, to));
    }

    // Conditional update: only if nobody changed the booking meanwhile (status + updatedAt) → 409 otherwise
    private async claim(tx: Tx, current: Current, data: Prisma.FacilityBookingUncheckedUpdateManyInput) {
        const done = await tx.facilityBooking.updateMany({ where: { id: current.id, status: current.status, updatedAt: current.updatedAt }, data });
        if (done.count === 0) throw new ConflictException("This booking was changed meanwhile — reload the page");
    }

    // One step in the booking's timeline
    private event(tx: Tx, current: Current, type: FacilityBookingEventType, by: EventActor, note: string | null) {
        return tx.facilityBookingEvent.create({ data: { companyId: current.companyId, bookingId: current.id, type, note, actorType: by.type, actorId: by.id, actorName: by.name } });
    }

    // THE audit row of a booking change (same transaction), place = the facility's building + common area
    private auditRow(tx: Tx, current: Current, action: "UPDATE" | "STATUS_CHANGE" | "REJECT", summary: string, changes: AuditChanges) {
        return this.audit.log(tx, {
            action,
            entityType: AUDIT_ENTITY.facilityBooking,
            entityId: current.id,
            entityCode: current.code,
            summary,
            changes,
            places: [{ buildingId: current.facility.buildingId, unitId: current.facility.unitId }],
        });
    }
}

// Sort per view: to approve → the oldest request first; with a time → soonest first; else the latest booking first
function orderFor(view: BookingFilterDto["view"]): Prisma.FacilityBookingOrderByWithRelationInput[] {
    if (view === "to-approve") return [{ createdAt: "asc" }];
    if (view === "today" || view === "upcoming" || view === "closure") return [{ startsAt: "asc" }, { createdAt: "asc" }];
    return [{ startsAt: "desc" }];
}

// Flat office shape (money as numbers)
function toBooking({ facility, building, unit, fee, deposit, ...b }: OfficeRow) {
    return {
        ...b,
        fee: toNum(fee),
        deposit: toNum(deposit),
        statusLabel: BOOKING_STATUS_LABEL[b.status],
        facilityId: facility.id,
        facilityCode: facility.code,
        facilityName: facility.name,
        facilityKind: facility.kind,
        buildingId: building.id,
        buildingCode: building.code,
        buildingName: building.name,
        unitId: unit.id,
        unitNumber: unit.number,
    };
}
