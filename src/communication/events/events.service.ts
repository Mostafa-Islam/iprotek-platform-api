/**
 * File: src/communication/events/events.service.ts
 * Purpose: Events for residents (Step 42); the answer rules are rsvp-rules.ts. Rules:
 *          - DRAFT → PUBLISHED → CANCELLED. "Past" comes from the end time. Only drafts are deleted
 *          - publish / cancel need events.approve; changing a published one needs it too (not after it ended)
 *          - answer(): NO OVERBOOKING — every answer and every capacity change first locks the event row (SELECT … FOR UPDATE),
 *            then counts the places again (→ 409)
 *          - cancel(): needs a reason (residents see it); residents who answered "going" get an email when sending is on for the
 *            server and the company (settings "communication-emails"); the event stays visible to residents as "Cancelled"
 *          - attendees + Excel (events.export, EXPORT audit row)
 *          - scope: audienceScope() — outside → 404; conditional writes (status + updatedAt → 409); ONE audit row per write
 */
import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from "@nestjs/common";
import { diffChanges, type AuditChanges } from "../../audit/audit-redact.js";
import { AuditService } from "../../audit/audit.service.js";
import { AUDIT_ENTITY } from "../../audit/audit.types.js";
import { actorCan, allowsBuilding, DataScopeService, type Actor } from "../../auth/data-scope.js";
import { StorageService } from "../../common/storage/storage.service.js";
import { withSavedUploads, type UploadedFile } from "../../common/storage/uploads.js";
import { localToInstant } from "../../common/time-zone.js";
import { EmailService, type NewEmail } from "../../email/email.service.js";
import { eventCancelledEmail } from "../../email/templates/event-cancelled.js";
import type { AuditAction, Prisma } from "../../generated/prisma/client.js";
import { NotificationService } from "../../notifications/notification.service.js";
import { PrismaService } from "../../prisma/prisma.service.js";
import type { ReportResult } from "../../reports/report.types.js";
import { buildReportWorkbook } from "../../reports/reports-xlsx.js";
import { SettingsService } from "../../settings/settings.service.js";
import type { AudienceShape } from "../audience/audience-rules.js";
import { AUDIENCE_SELECT, audienceLabel, audiencePlaces, audienceScope, AudienceService, countPeople, toAudience } from "../audience/audience.service.js";
import { checkCover, CommunicationContext, instantText } from "../communication-context.js";
import type { EventDto, RsvpDto } from "./event.schema.js";
import { capacityEditProblem, capacityProblem, placesTaken, rsvpClosedReason } from "./rsvp-rules.js";

type Tx = Prisma.TransactionClient;

// Most rows in one list answer
const LIST_LIMIT = 500;

const SELECT = {
    id: true,
    companyId: true,
    audienceId: true,
    title: true,
    description: true,
    placeUnitId: true,
    placeText: true,
    startsAt: true,
    endsAt: true,
    rsvpEnabled: true,
    rsvpDeadline: true,
    capacity: true,
    status: true,
    imageStored: true,
    imageName: true,
    publishedAt: true,
    publishedByName: true,
    cancelledAt: true,
    cancelledByName: true,
    cancelReason: true,
    createdByName: true,
    createdAt: true,
    updatedAt: true,
    audience: { select: AUDIENCE_SELECT },
    rsvps: { select: { answer: true, guests: true } },
} satisfies Prisma.CommunityEventSelect;
type Row = Prisma.CommunityEventGetPayload<{ select: typeof SELECT }>;

const toRow = (e: Row) => ({
    id: e.id,
    title: e.title,
    description: e.description,
    placeUnitId: e.placeUnitId,
    placeText: e.placeText,
    startsAt: e.startsAt,
    endsAt: e.endsAt,
    rsvpEnabled: e.rsvpEnabled,
    rsvpDeadline: e.rsvpDeadline,
    capacity: e.capacity,
    status: e.status,
    hasImage: e.imageStored !== null,
    audience: toAudience(e.audience),
    going: e.rsvps.filter((r) => r.answer === "GOING").length, // residents
    notGoing: e.rsvps.filter((r) => r.answer === "NOT_GOING").length,
    places: placesTaken(e.rsvps), // residents + guests
    publishedAt: e.publishedAt,
    publishedByName: e.publishedByName,
    cancelledAt: e.cancelledAt,
    cancelledByName: e.cancelledByName,
    cancelReason: e.cancelReason,
    createdByName: e.createdByName,
    createdAt: e.createdAt,
    updatedAt: e.updatedAt,
});

// "plant-room" → "Plant room"
const areaName = (type: string) => type.charAt(0).toUpperCase() + type.slice(1).replace(/[-_]/g, " ");

// The resident who answers (my-community checked that the event is for them)
export type Guest = { residentId: string; name: string; buildingId: string; buildingName: string; unitId: string; unitNumber: string };

@Injectable()
export class EventsService {
    constructor(
        private readonly prisma: PrismaService,
        private readonly scopes: DataScopeService,
        private readonly settings: SettingsService,
        private readonly storage: StorageService,
        private readonly audit: AuditService,
        private readonly emails: EmailService,
        private readonly audiences: AudienceService,
        private readonly context: CommunicationContext,
        private readonly notifications: NotificationService, // core (Step 44)
    ) { }

    // ---------- Reads ----------

    async findAll(companyCode: string, userId: string) {
        const actor = await this.scopes.actor(userId);
        const rows = await this.prisma.communityEvent.findMany({ where: { company: { code: companyCode }, audience: { is: audienceScope(actor.scope) } }, orderBy: { startsAt: "desc" }, take: LIST_LIMIT, select: SELECT });
        return rows.map(toRow);
    }

    async findOne(companyCode: string, userId: string, id: string) {
        const e = await this.findVisible(companyCode, await this.scopes.actor(userId), id);
        const people = await this.audiences.homes(e.companyId);
        return { ...toRow(e), reach: countPeople(e.audience, people).residents, emailsOn: await this.emailsOn(companyCode), attendees: await this.attendees(id) };
    }

    async image(companyCode: string, userId: string, id: string) {
        await this.findVisible(companyCode, await this.scopes.actor(userId), id);
        return this.imageBytes(id);
    }

    // The bytes. The CALLER checked who asks: the office scope above, the live audience in my-community
    async imageBytes(id: string) {
        const e = await this.prisma.communityEvent.findUnique({ where: { id }, select: { imageStored: true, imageName: true, imageMime: true } });
        if (!e?.imageStored) throw new NotFoundException("No image");
        return { bytes: await this.storage.read(e.imageStored), mimeType: e.imageMime!, fileName: e.imageName! };
    }

    // The attendee list as .xlsx
    async export(companyCode: string, userId: string, id: string) {
        const e = await this.findVisible(companyCode, await this.scopes.actor(userId), id);
        const { tz } = await this.context.company(companyCode);
        const attendees = await this.attendees(id);
        const answerText = { GOING: "Going", NOT_GOING: "Not going" };
        const report: ReportResult = {
            key: "event-attendees",
            title: `Attendees — ${e.title}`,
            generatedAt: new Date().toISOString(),
            timeZone: tz,
            filters: [
                { label: "When", value: `${instantText(e.startsAt, tz)} – ${instantText(e.endsAt, tz)}` },
                { label: "Place", value: e.placeText },
                { label: "For", value: audienceLabel(e.audience) },
                ...(e.status === "CANCELLED" ? [{ label: "Status", value: "Cancelled" }] : []),
            ],
            kpis: [
                { label: "Residents going", value: attendees.filter((a) => a.answer === "GOING").length },
                { label: "Places taken (with guests)", value: placesTaken(attendees) },
                { label: "Capacity", value: e.capacity },
                { label: "Not going", value: attendees.filter((a) => a.answer === "NOT_GOING").length },
            ],
            bars: [],
            tables: [
                {
                    title: "Attendees",
                    columns: [
                        { key: "name", label: "Resident" },
                        { key: "building", label: "Building" },
                        { key: "unit", label: "Unit" },
                        { key: "answer", label: "Answer" },
                        { key: "guests", label: "Guests", type: "number" },
                        { key: "places", label: "Places", type: "number" },
                        { key: "at", label: "Answered at", type: "date" },
                    ],
                    rows: attendees.map((a) => ({ name: a.residentName, building: a.buildingName, unit: a.unitNumber, answer: answerText[a.answer], guests: a.guests, places: placesTaken([a]), at: a.answeredAt.toISOString() })),
                },
            ],
        };
        const buffer = await buildReportWorkbook(report);
        await this.audit.log(this.prisma, { action: "EXPORT", entityType: AUDIT_ENTITY.communityEvent, entityId: id, summary: `Exported the attendees of "${e.title}" to Excel`, places: audiencePlaces(e.audience) });
        return { buffer, fileName: `event-attendees-${e.startsAt.toISOString().slice(0, 10)}.xlsx` };
    }

    // ---------- Writes ----------

    async create(companyCode: string, userId: string, dto: EventDto) {
        const actor = await this.scopes.actor(userId);
        const { id: companyId, tz } = await this.context.company(companyCode);
        const audience = await this.audiences.resolve(companyCode, actor, dto.audience);
        const place = await this.placeOf(companyCode, actor, dto, null);
        return this.prisma.$transaction(async (tx) => {
            const audienceId = await this.audiences.create(tx, companyId, audience);
            const row = await tx.communityEvent.create({ data: { companyId, audienceId, ...fieldsOf(dto, tz), ...place, createdById: actor.userId, createdByName: actor.name }, select: { id: true } });
            await this.log(tx, row.id, audience, "CREATE", `Drafted event "${dto.title}"`);
            return row;
        });
    }

    async update(companyCode: string, userId: string, id: string, dto: EventDto) {
        const actor = await this.scopes.actor(userId);
        const before = await this.findEditable(companyCode, actor, id);
        const { tz } = await this.context.company(companyCode);
        const audience = await this.audiences.resolve(companyCode, actor, dto.audience);
        const { placeUnitId, placeText } = await this.placeOf(companyCode, actor, dto, before.placeUnitId);
        const data = { ...fieldsOf(dto, tz), placeText };
        if (before.status === "PUBLISHED" && data.endsAt <= new Date()) throw new BadRequestException("The new end time has already passed");
        const changes = diffChanges(before, data);
        await this.prisma.$transaction(async (tx) => {
            await this.lock(tx, id);
            const answers = await tx.eventRsvp.findMany({ where: { eventId: id }, select: { answer: true, guests: true } });
            const tooSmall = capacityEditProblem(data.capacity, placesTaken(answers));
            if (tooSmall) throw new ConflictException(tooSmall);
            await this.claim(tx, before, { ...data, placeUnitId });
            await this.audiences.replace(tx, before.companyId, before.audienceId, audience);
            const label = { from: audienceLabel(before.audience), to: await this.audiences.label(tx, before.audienceId) };
            if (label.from !== label.to) changes.audience = label;
            await this.log(tx, id, audience, "UPDATE", `Edited event "${dto.title}"`, changes);
        });
        return { ok: true };
    }

    async publish(companyCode: string, userId: string, id: string) {
        const actor = await this.scopes.actor(userId);
        const e = await this.findVisible(companyCode, actor, id);
        if (e.status !== "DRAFT") throw new ConflictException("This event is already published");
        if (e.startsAt <= new Date()) throw new BadRequestException("The start time has passed — change it first");
        await this.prisma.$transaction(async (tx) => {
            await this.claim(tx, e, { status: "PUBLISHED", publishedAt: new Date(), publishedById: actor.userId, publishedByName: actor.name });
            await this.log(tx, id, e.audience, "STATUS_CHANGE", `Published event "${e.title}" for ${audienceLabel(e.audience)}`, { status: { from: "DRAFT", to: "PUBLISHED" } });
        });
        return { ok: true };
    }

    // → how many residents were told, and how many have to be told another way
    async cancel(companyCode: string, userId: string, id: string, reason: string) {
        const actor = await this.scopes.actor(userId);
        const e = await this.findVisible(companyCode, actor, id);
        if (e.status === "DRAFT") throw new ConflictException("A draft can't be cancelled — delete it instead");
        if (e.status === "CANCELLED") throw new ConflictException("This event is already cancelled");
        if (e.endsAt <= new Date()) throw new BadRequestException("This event is already over");
        const company = await this.context.company(companyCode);
        const emailsOn = await this.emailsOn(companyCode);

        return this.prisma.$transaction(
            async (tx) => {
                await this.lock(tx, id); // an answer at the same moment is counted, or refused after us
                const going = await tx.eventRsvp.findMany({ where: { eventId: id, answer: "GOING" }, select: { resident: { select: { id: true, name: true, email: true, buildingId: true } } } });
                await this.claim(tx, e, { status: "CANCELLED", cancelledAt: new Date(), cancelledById: actor.userId, cancelledByName: actor.name, cancelReason: reason });
                const emails: NewEmail[] = emailsOn
                    ? going.flatMap(({ resident: r }) =>
                          r.email
                              ? [{
                                    companyId: e.companyId,
                                    buildingId: r.buildingId,
                                    type: "event-cancelled" as const,
                                    to: r.email,
                                    ...eventCancelledEmail({ company: company.name, phone: company.phone, residentName: r.name, title: e.title, when: instantText(e.startsAt, company.tz), place: e.placeText, reason }),
                                    related: { type: "CommunityEvent", id },
                                    dedupeKey: `event-cancelled:${id}:${r.id}`,
                                    createdBy: { id: actor.userId, name: actor.name },
                                }]
                              : [],
                      )
                    : [];
                // Everybody who was going: bell and push (Step 44); the email exactly as before, with the company's own switch
                await this.notifications.notifyMany(
                    tx,
                    going.map(({ resident: r }) => ({
                        companyId: e.companyId,
                        type: "event-cancelled" as const,
                        to: { residentId: r.id },
                        text: { title: `Cancelled: ${e.title}`, body: `${instantText(e.startsAt, company.tz)}: ${reason}`, titleAr: `أُلغيت: ${e.title}`, bodyAr: `${instantText(e.startsAt, company.tz)}: ${reason}` },
                        href: "/my-events",
                        related: { type: "CommunityEvent", id },
                        dedupeKey: `event-cancelled:${id}:${r.id}`,
                        email: emails.find((m) => m.dedupeKey === `event-cancelled:${id}:${r.id}`),
                    })),
                );
                await this.log(tx, id, e.audience, "STATUS_CHANGE", `Cancelled event "${e.title}": ${reason} (${going.length} going, ${emails.length} told by email)`, { status: { from: "PUBLISHED", to: "CANCELLED" } });
                return { ok: true, going: going.length, notified: emails.length };
            },
            { timeout: 60_000, maxWait: 10_000 },
        );
    }

    async remove(companyCode: string, userId: string, id: string) {
        const e = await this.findVisible(companyCode, await this.scopes.actor(userId), id);
        if (e.status !== "DRAFT") throw new ConflictException("Only drafts can be deleted — cancel it instead");
        await this.prisma.$transaction(async (tx) => {
            await this.claim(tx, e, {}); // still the same draft?
            await tx.audience.delete({ where: { id: e.audienceId } }); // the event goes with it (cascade)
            await this.log(tx, id, e.audience, "DELETE", `Deleted draft event "${e.title}"`);
        });
        if (e.imageStored) await this.storage.removeQuietly([e.imageStored]);
        return { ok: true };
    }

    // ---------- A resident's answer ----------

    async answer(me: Guest, id: string, dto: RsvpDto) {
        return this.prisma.$transaction(async (tx) => {
            await this.lock(tx, id);
            const e = await tx.communityEvent.findUniqueOrThrow({ where: { id } });
            const closed = rsvpClosedReason(e, new Date());
            if (closed) throw new ConflictException(closed);
            const answers = await tx.eventRsvp.findMany({ where: { eventId: id }, select: { residentId: true, answer: true, guests: true } });
            const mine = answers.find((a) => a.residentId === me.residentId);
            const full = capacityProblem(e.capacity, placesTaken(answers.filter((a) => a !== mine)), dto);
            if (full) throw new ConflictException(full);
            if (mine && mine.answer === dto.answer && mine.guests === dto.guests) return { ok: true }; // nothing changed

            const data = { answer: dto.answer, guests: dto.guests, buildingName: me.buildingName, unitNumber: me.unitNumber };
            await tx.eventRsvp.upsert({ where: { eventId_residentId: { eventId: id, residentId: me.residentId } }, create: { companyId: e.companyId, eventId: id, residentId: me.residentId, ...data }, update: data });
            const text = dto.answer === "GOING" ? `is going to "${e.title}"${dto.guests ? ` with ${dto.guests} guest(s)` : ""}` : `is not going to "${e.title}"`;
            await this.audit.log(tx, {
                action: mine ? "UPDATE" : "CREATE",
                entityType: AUDIT_ENTITY.communityEvent,
                entityId: id,
                summary: `${me.name} (resident) ${text}`,
                changes: diffChanges(mine ?? {}, { answer: dto.answer, guests: dto.guests }),
                places: [{ buildingId: me.buildingId, unitId: me.unitId }],
            });
            return { ok: true };
        });
    }

    // ---------- Cover image ----------

    async setImage(companyCode: string, userId: string, id: string, file: UploadedFile | undefined) {
        const e = await this.findEditable(companyCode, await this.scopes.actor(userId), id);
        const checked = checkCover(file);
        await withSavedUploads(this.storage, `communication/${e.companyId}`, [checked], ([stored]) =>
            this.saveImage(e, { imageStored: stored, imageName: checked.fileName, imageMime: checked.type.mime }),
        );
        if (e.imageStored) await this.storage.removeQuietly([e.imageStored]);
        return { ok: true };
    }

    async removeImage(companyCode: string, userId: string, id: string) {
        const e = await this.findEditable(companyCode, await this.scopes.actor(userId), id);
        if (!e.imageStored) throw new NotFoundException("No image");
        await this.saveImage(e, { imageStored: null, imageName: null, imageMime: null });
        await this.storage.removeQuietly([e.imageStored]);
        return { ok: true };
    }

    // ---------- Private ----------

    private saveImage(e: Row, image: { imageStored: string | null; imageName: string | null; imageMime: string | null }) {
        return this.prisma.$transaction(async (tx) => {
            await this.claim(tx, e, image);
            await this.log(tx, e.id, e.audience, "UPDATE", `${image.imageStored ? "Changed" : "Removed"} the image of event "${e.title}"`, { image: { from: e.imageName, to: image.imageName } });
        });
    }

    private async emailsOn(companyCode: string) {
        return this.emails.enabled && (await this.settings.getSetting(companyCode, "communication-emails")).eventCancellations;
    }

    private async attendees(eventId: string) {
        const rows = await this.prisma.eventRsvp.findMany({
            where: { eventId },
            orderBy: [{ answer: "asc" }, { buildingName: "asc" }, { unitNumber: "asc" }],
            select: { id: true, answer: true, guests: true, buildingName: true, unitNumber: true, updatedAt: true, resident: { select: { name: true } } },
        });
        return rows.map(({ resident, updatedAt, ...r }) => ({ ...r, residentName: resident.name, answeredAt: updatedAt }));
    }

    // A common area of the company in my scope (its name is copied), or the typed text. An unchanged area isn't checked again
    private async placeOf(companyCode: string, actor: Actor, dto: EventDto, current: string | null): Promise<{ placeUnitId: string | null; placeText: string }> {
        if (!dto.placeUnitId) return { placeUnitId: null, placeText: dto.placeText };
        const unit = await this.prisma.unit.findFirst({ where: { id: dto.placeUnitId, category: "AREA", company: { code: companyCode } }, select: { id: true, number: true, type: true, buildingId: true, building: { select: { name: true } } } });
        if (!unit) throw new BadRequestException("Common area not found in your company");
        if (unit.id !== current && !allowsBuilding(actor.scope, unit.buildingId)) throw new ForbiddenException("You can only use the common areas of your own buildings");
        return { placeUnitId: unit.id, placeText: `${areaName(unit.type)} (${unit.number}), ${unit.building.name}` };
    }

    private async findVisible(companyCode: string, actor: Actor, id: string): Promise<Row> {
        const e = await this.prisma.communityEvent.findFirst({ where: { id, company: { code: companyCode }, audience: { is: audienceScope(actor.scope) } }, select: SELECT });
        if (!e) throw new NotFoundException("Event not found");
        return e;
    }

    private async findEditable(companyCode: string, actor: Actor, id: string): Promise<Row> {
        const e = await this.findVisible(companyCode, actor, id);
        if (e.status === "CANCELLED") throw new ConflictException("A cancelled event can't be changed");
        if (e.status === "PUBLISHED" && e.endsAt <= new Date()) throw new ConflictException("This event is over — it can't be changed");
        if (e.status === "PUBLISHED" && !actorCan(actor, "events.approve")) throw new ForbiddenException("It is already published — only someone who may publish can change it");
        return e;
    }

    private async lock(tx: Tx, id: string) {
        await tx.$queryRaw`SELECT id FROM "CommunityEvent" WHERE id = ${id} FOR UPDATE`;
    }

    // The write itself, only if nobody changed the row since it was read
    private async claim(tx: Tx, e: Row, data: Prisma.CommunityEventUncheckedUpdateManyInput) {
        const done = await tx.communityEvent.updateMany({ where: { id: e.id, status: e.status, updatedAt: e.updatedAt }, data: { ...data, updatedAt: new Date() } });
        if (done.count === 0) throw new ConflictException("Someone changed this event — reload the page and try again");
    }

    private log(tx: Tx, id: string, audience: Pick<AudienceShape, "targets">, action: AuditAction, summary: string, changes?: AuditChanges) {
        return this.audit.log(tx, { action, entityType: AUDIT_ENTITY.communityEvent, entityId: id, summary, changes, places: audiencePlaces(audience) });
    }
}

// The form → the columns (times in the company time zone)
const fieldsOf = (dto: EventDto, tz: string) => ({
    title: dto.title,
    description: dto.description,
    startsAt: localToInstant(dto.startsAt, tz),
    endsAt: localToInstant(dto.endsAt, tz),
    rsvpEnabled: dto.rsvpEnabled,
    rsvpDeadline: dto.rsvpDeadline ? localToInstant(dto.rsvpDeadline, tz) : null,
    capacity: dto.capacity,
});
