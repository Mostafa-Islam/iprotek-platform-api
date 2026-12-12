/**
 * File: src/maintenance/appointments/appointments.service.ts
 * Purpose: Tenant appointments (Step 35, Maintenance module): a visit to an occupied unit for ONE work order, agreed with
 *          the unit's resident. Rules:
 *          - office (work-orders.view to see, work-orders.edit to act) works inside the WORK-ORDER data scope
 *            (appointmentScopeFilter = workOrderScopeFilter through the work order → a technician only on their own
 *            work orders; outside → 404)
 *          - only work orders in a unit of category UNIT, still open (OPEN / IN_PROGRESS / ON_HOLD); at most ONE open
 *            appointment per work order (database partial unique index → 409)
 *          - contact = a current resident of the unit (pickContact by default; another current one may be chosen, 400 else)
 *          - times: visitWindow() (not in the past, 15-minute steps, ≤ 12 h); another visit of the same technician at the
 *            same time → 409 starting with CLASH_PREFIX, unless allowClash ("Save anyway" — written in the audit row)
 *          - NO_ACCESS (reason): the visit ends, a new TO_BOOK one is opened for a current resident, and the work order
 *            goes IN_PROGRESS → ON_HOLD with the reason (an OPEN / ON_HOLD one keeps its status, timeline note only)
 *          - resident (appointments.view / .edit, a login linked to a resident): only visits of their CURRENT unit
 *            (open stay), reduced shape (no costs, notes, phones, staff ids, timeline or WO id); confirm a PROPOSED visit,
 *            or ask for another time (→ TO_BOOK with their note)
 *          - every write: AppointmentEvent row(s) + a work-order timeline line + ONE audit UPDATE row on the work order
 *            (place = the unit), all in one transaction; status changes are conditional (409 when changed meanwhile)
 *          - hooks for the same module, inside the caller's transaction: openForPlan() (PPM generator) and
 *            closeWithWorkOrder() (work order completed / cancelled)
 *          TODO (Email step): notify the resident when a visit is proposed / moved / cancelled, remind the day before.
 */
import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from "@nestjs/common";
import type { AppointmentActorType, AppointmentEventType, AppointmentStatus, Prisma } from "../../generated/prisma/client.js";
import { AuditService } from "../../audit/audit.service.js";
import { AUDIT_ENTITY } from "../../audit/audit.types.js";
import type { AuditChanges } from "../../audit/audit-redact.js";
import { actorCan, DataScopeService, type Actor, type DataScope } from "../../auth/data-scope.js";
import { withUniqueCheck } from "../../common/prisma-errors.js";
import { addDays, zonedMidnight } from "../../common/time-zone.js";
import { PrismaService } from "../../prisma/prisma.service.js";
import { SettingsService } from "../../settings/settings.service.js";
import { workOrderScopeFilter } from "../work-orders/work-order-scope.js";
import { OPEN_STATUSES, STATUS_LABEL } from "../work-orders/work-order-status.js";
import { localDay, outcomeProblem, overlaps, pickContact, visitWindow, windowLabel, type StayCandidate, type VisitWindow } from "./appointment-rules.js";
import {
    APPOINTMENT_STATUS_LABEL,
    appointmentMoveError,
    canMoveAppointment,
    FINAL_APPOINTMENT_STATUSES,
    SCHEDULED_STATUSES,
} from "./appointment-status.js";
import {
    CLASH_PREFIX,
    NO_ACCESS_DAYS,
    type AppointmentFilterDto,
    type CreateAppointmentDto,
    type OptionalNoteDto,
    type ReasonDto,
    type RequestChangeDto,
    type ScheduleDto,
    type UpdateAppointmentDto,
} from "./appointment.schema.js";

type Db = Prisma.TransactionClient;

// Data scope → appointment filter: the work order's own scope (technician = work orders assigned to me)
export const appointmentScopeFilter = (scope: DataScope): Prisma.AppointmentWhereInput => ({ workOrder: { is: workOrderScopeFilter(scope) } });

// The company's clock for the quick views (instants in the company time zone)
export type AppointmentClock = { tz: string; todayIso: string; todayStart: Date; tomorrowStart: Date; weekEnd: Date; noAccessSince: Date };

// Quick views + filters → Prisma "where" (without company and scope). Used by the list AND the dashboard (same numbers).
// today / week = visits with a time (PROPOSED / CONFIRMED) starting today / in the next 7 days; no-access = the last 30 days.
export function appointmentListWhere(filter: Partial<AppointmentFilterDto>, clock: AppointmentClock): Prisma.AppointmentWhereInput[] {
    const search = filter.search;
    const view =
        filter.view === "to-book"
            ? { status: "TO_BOOK" as const }
            : filter.view === "today"
              ? { status: { in: SCHEDULED_STATUSES }, startsAt: { gte: clock.todayStart, lt: clock.tomorrowStart } }
              : filter.view === "week"
                ? { status: { in: SCHEDULED_STATUSES }, startsAt: { gte: clock.todayStart, lt: clock.weekEnd } }
                : filter.view === "no-access"
                  ? { status: "NO_ACCESS" as const, closedAt: { gte: clock.noAccessSince } }
                  : {};
    return [
        view,
        filter.status ? { status: { in: filter.status } } : {},
        filter.buildingId ? { buildingId: filter.buildingId } : {},
        filter.workOrderId ? { workOrderId: filter.workOrderId } : {},
        filter.staffId ? { workOrder: { is: { assignees: { some: { id: filter.staffId } } } } } : {},
        search
            ? {
                  OR: [
                      { workOrder: { is: { woNumber: { contains: search, mode: "insensitive" } } } },
                      { unit: { is: { number: { contains: search, mode: "insensitive" } } } },
                      { contactName: { contains: search, mode: "insensitive" } },
                  ],
              }
            : {},
    ];
}

// Sort per view: to book → the work that is due first; with a time → soonest first; else the latest change first
function orderFor(view: AppointmentFilterDto["view"]): Prisma.AppointmentOrderByWithRelationInput[] {
    if (view === "to-book") return [{ workOrder: { dueDate: { sort: "asc", nulls: "last" } } }, { createdAt: "asc" }];
    if (view === "today" || view === "week") return [{ startsAt: "asc" }, { createdAt: "asc" }];
    return [{ updatedAt: "desc" }];
}

// Most rows in one list answer (the filters narrow it)
const LIST_LIMIT = 500;

// What the office list / cards show
const LIST_SELECT = {
    id: true,
    status: true,
    startsAt: true,
    endsAt: true,
    contactResidentId: true,
    contactName: true,
    notes: true,
    residentNote: true,
    changeRequested: true,
    outcomeNote: true,
    rescheduleCount: true,
    bookedByName: true,
    bookedAt: true,
    confirmedByName: true,
    confirmedAt: true,
    confirmedVia: true,
    closedAt: true,
    createdAt: true,
    updatedAt: true,
    contact: { select: { phone: true } },
    building: { select: { id: true, code: true, name: true } },
    unit: { select: { id: true, number: true } },
    workOrder: {
        select: {
            id: true,
            woNumber: true,
            title: true,
            status: true,
            dueDate: true,
            ppmPlanId: true,
            assignees: { select: { id: true, name: true }, orderBy: { name: "asc" } },
            vendor: { select: { name: true } },
        },
    },
} satisfies Prisma.AppointmentSelect;
type ListRow = Prisma.AppointmentGetPayload<{ select: typeof LIST_SELECT }>;

// The appointment as it is now (rules + messages)
const CURRENT_SELECT = {
    id: true,
    companyId: true,
    status: true,
    startsAt: true,
    endsAt: true,
    updatedAt: true,
    buildingId: true,
    unitId: true,
    contactResidentId: true,
    contactName: true,
    notes: true,
    unit: { select: { number: true } },
    workOrder: { select: { id: true, woNumber: true, status: true, assignees: { select: { id: true, name: true } } } },
} satisfies Prisma.AppointmentSelect;
type Current = Prisma.AppointmentGetPayload<{ select: typeof CURRENT_SELECT }>;

// The resident's view: no costs, notes, phones, staff ids, timeline or work-order id
const RESIDENT_SELECT = {
    id: true,
    status: true,
    startsAt: true,
    endsAt: true,
    residentNote: true,
    changeRequested: true,
    confirmedAt: true,
    unit: { select: { number: true } },
    building: { select: { name: true } },
    workOrder: { select: { title: true, ppmPlanId: true, assignees: { select: { name: true }, orderBy: { name: "asc" } }, vendor: { select: { name: true } } } },
} satisfies Prisma.AppointmentSelect;

// Finished visits the resident still sees (days)
const RESIDENT_PAST_DAYS = 30;

// Who acts in an event / timeline line
type EventActor = { type: AppointmentActorType; id: string | null; name: string };
const SYSTEM: EventActor = { type: "SYSTEM", id: null, name: "System" };
const office = (actor: Actor): EventActor => ({ type: "OFFICE", id: actor.userId, name: actor.name });

// The resident behind a login (My appointments)
type Me = { residentId: string; name: string; companyId: string; unitId: string | null };

@Injectable()
export class AppointmentsService {
    constructor(
        private readonly prisma: PrismaService,
        private readonly scopes: DataScopeService, // core: data scope
        private readonly settings: SettingsService, // core: company time zone
        private readonly audit: AuditService, // core audit log
    ) { }

    // ---------- Read (office) ----------

    // GET /appointments: the rows of the filter + the 4 quick-view counts (same scope)
    async findAll(companyCode: string, userId: string, filter: AppointmentFilterDto) {
        const actor = await this.scopes.actor(userId);
        const clock = await this.clock(companyCode);
        const base: Prisma.AppointmentWhereInput[] = [{ company: { code: companyCode } }, appointmentScopeFilter(actor.scope)];
        const count = (view: AppointmentFilterDto["view"]) => this.prisma.appointment.count({ where: { AND: [...base, ...appointmentListWhere({ view }, clock)] } });

        const [rows, toBook, today, week, noAccess] = await Promise.all([
            this.prisma.appointment.findMany({ where: { AND: [...base, ...appointmentListWhere(filter, clock)] }, orderBy: orderFor(filter.view), take: LIST_LIMIT, select: LIST_SELECT }),
            count("to-book"),
            count("today"),
            count("week"),
            count("no-access"),
        ]);
        const withPhone = actorCan(actor, "work-orders.edit");
        return { appointments: rows.map((r) => toAppointment(r, withPhone)), counts: { toBook, today, week, noAccess }, today: clock.todayIso, truncated: rows.length === LIST_LIMIT };
    }

    // GET /work-orders/:id/appointments: every visit of the work order (newest first, with events), the unit's current
    // residents (contact choices) and whether a new one can be booked now
    async forWorkOrder(companyCode: string, userId: string, workOrderId: string) {
        const actor = await this.scopes.actor(userId);
        const wo = await this.findWorkOrder(companyCode, actor, workOrderId);
        const withPhone = actorCan(actor, "work-orders.edit");

        const [rows, stays] = await Promise.all([
            this.prisma.appointment.findMany({
                where: { workOrderId },
                orderBy: { createdAt: "desc" },
                select: { ...LIST_SELECT, events: { orderBy: { at: "asc" }, select: { id: true, type: true, fromStartsAt: true, fromEndsAt: true, startsAt: true, endsAt: true, note: true, actorType: true, actorName: true, at: true } } },
            }),
            wo.unitId ? this.unitStays(this.prisma, wo.unitId) : Promise.resolve([]),
        ]);
        const contacts = stays
            .filter((s) => s.residentId && (s.residentStatus === "ACTIVE" || s.residentStatus === "PENDING"))
            .map((s) => ({ residentId: s.residentId!, name: s.residentName, type: s.type, phone: withPhone ? s.phone : null }));
        const unitProblem = this.unitProblem(wo);
        const open = rows.find((r) => !FINAL_APPOINTMENT_STATUSES.includes(r.status));
        return {
            appointments: rows.map(({ events, ...r }) => ({ ...toAppointment(r, withPhone), events })),
            contacts,
            defaultContactId: pickContact(stays)?.residentId ?? null,
            // A new visit: work order open, in a unit, nobody booked yet, someone lives there
            canBook: !open && !unitProblem && OPEN_STATUSES.includes(wo.status) && contacts.length > 0,
            bookProblem: open ? null : (unitProblem ?? (!OPEN_STATUSES.includes(wo.status) ? `The work order is ${STATUS_LABEL[wo.status].toLowerCase()}` : contacts.length === 0 ? "Nobody lives in this unit now" : null)),
        };
    }

    // ---------- Write (office: work-orders.edit + scope) ----------

    // POST /work-orders/:id/appointments → TO_BOOK, or PROPOSED / CONFIRMED when a time is given
    async create(companyCode: string, userId: string, workOrderId: string, dto: CreateAppointmentDto) {
        const actor = await this.scopes.actor(userId);
        const wo = await this.findWorkOrder(companyCode, actor, workOrderId);
        const problem = this.unitProblem(wo) ?? (!OPEN_STATUSES.includes(wo.status) ? `Visits can't be booked on a ${STATUS_LABEL[wo.status].toLowerCase()} work order` : null);
        if (problem) throw new BadRequestException(problem);
        const unitId = wo.unitId!;
        const unitNumber = wo.unit!.number;

        const contact = await this.chooseContact(unitId, unitNumber, dto.contactResidentId);
        const tz = await this.timeZone(companyCode);
        let window: VisitWindow | null = null;
        let clash: string | null = null;
        if (dto.date && dto.start && dto.end) {
            window = this.window({ date: dto.date, start: dto.start, end: dto.end }, tz);
            clash = await this.clashWith(wo.companyId, wo.assignees.map((a) => a.id), window, null, tz);
            if (clash && !dto.allowClash) throw new ConflictException(`${CLASH_PREFIX} ${clash} — save anyway?`);
        }
        const status: AppointmentStatus = window ? (dto.confirmed ? "CONFIRMED" : "PROPOSED") : "TO_BOOK";
        const by = office(actor);
        const now = new Date();
        const label = windowLabel({ startsAt: window?.startsAt ?? null, endsAt: window?.endsAt ?? null }, tz);

        await withUniqueCheck(
            () =>
                this.prisma.$transaction(async (tx) => {
                    const created = await tx.appointment.create({
                        data: {
                            companyId: wo.companyId,
                            workOrderId,
                            buildingId: wo.buildingId,
                            unitId,
                            contactResidentId: contact.residentId,
                            contactName: contact.name,
                            status,
                            startsAt: window?.startsAt ?? null,
                            endsAt: window?.endsAt ?? null,
                            notes: dto.notes || null,
                            ...(window ? { bookedById: by.id, bookedByName: by.name, bookedAt: now } : {}),
                            ...(status === "CONFIRMED" ? { confirmedById: by.id, confirmedByName: by.name, confirmedAt: now, confirmedVia: "OFFICE" as const } : {}),
                        },
                        select: { id: true },
                    });
                    await this.event(tx, wo.companyId, created.id, "CREATED", by, { note: `Contact: ${contact.name}` });
                    if (window) await this.event(tx, wo.companyId, created.id, status === "CONFIRMED" ? "CONFIRMED" : "PROPOSED", by, { ...window, note: status === "CONFIRMED" ? "Agreed by phone" : null });

                    const what = window ? (status === "CONFIRMED" ? `visit booked and confirmed by phone: ${label}` : `visit proposed: ${label}`) : "visit to book";
                    await this.timeline(tx, workOrderId, by, `Tenant ${what} (contact ${contact.name})`);
                    await this.auditRow(tx, wo, { buildingId: wo.buildingId, unitId }, `${wo.woNumber}: ${what} with ${contact.name}${clash ? " (saved despite a clash)" : ""}`, {
                        appointment: { from: null, to: status },
                        ...(window ? { visit: { from: null, to: label } } : {}),
                        contact: { from: null, to: contact.name },
                        ...(clash ? { clashWarning: { from: null, to: `Saved despite clash: ${clash}` } } : {}),
                    });
                }),
            "This work order already has an open visit — reload the page",
        );
        return { ok: true };
    }

    // POST /appointments/:id/schedule → book a time (TO_BOOK) or move it (PROPOSED / CONFIRMED → RESCHEDULED event)
    async schedule(companyCode: string, userId: string, id: string, dto: ScheduleDto) {
        const actor = await this.scopes.actor(userId);
        const current = await this.findVisible(companyCode, actor, id);
        const to: AppointmentStatus = dto.confirmed ? "CONFIRMED" : "PROPOSED";
        this.assertMove(current, to);
        this.assertWorkOrderOpen(current);

        const tz = await this.timeZone(companyCode);
        const window = this.window(dto, tz);
        const clash = await this.clashWith(current.companyId, current.workOrder.assignees.map((a) => a.id), window, current.id, tz);
        if (clash && !dto.allowClash) throw new ConflictException(`${CLASH_PREFIX} ${clash} — save anyway?`);

        const by = office(actor);
        const now = new Date();
        const reschedule = !!current.startsAt;
        const before = windowLabel(current, tz);
        const after = windowLabel(window, tz);
        const note = dto.note || null;

        await this.prisma.$transaction(async (tx) => {
            await this.claim(tx, current, {
                status: to,
                startsAt: window.startsAt,
                endsAt: window.endsAt,
                bookedById: by.id,
                bookedByName: by.name,
                bookedAt: now,
                changeRequested: false,
                ...(reschedule ? { rescheduleCount: { increment: 1 } } : {}),
                ...(to === "CONFIRMED"
                    ? { confirmedById: by.id, confirmedByName: by.name, confirmedAt: now, confirmedVia: "OFFICE" as const }
                    : { confirmedById: null, confirmedByName: null, confirmedAt: null, confirmedVia: null }),
            });
            const type: AppointmentEventType = reschedule ? "RESCHEDULED" : to === "CONFIRMED" ? "CONFIRMED" : "PROPOSED";
            await this.event(tx, current.companyId, current.id, type, by, {
                ...window,
                ...(reschedule ? { fromStartsAt: current.startsAt, fromEndsAt: current.endsAt } : {}),
                note: [to === "CONFIRMED" ? "Agreed by phone" : null, note].filter(Boolean).join(" — ") || null,
            });

            const what = reschedule
                ? `visit moved from ${before} to ${after}${to === "CONFIRMED" ? " (agreed by phone)" : " (to confirm)"}`
                : to === "CONFIRMED"
                  ? `visit booked and confirmed by phone: ${after}`
                  : `visit proposed: ${after}`;
            await this.timeline(tx, current.workOrder.id, by, `Tenant ${what}${note ? ` — ${note}` : ""}`);
            await this.auditRow(tx, current.workOrder, current, `${current.workOrder.woNumber}: ${what}${clash ? " (saved despite a clash)" : ""}`, {
                ...(current.status !== to ? { appointment: { from: current.status, to } } : {}),
                visit: { from: reschedule ? before : null, to: after },
                ...(clash ? { clashWarning: { from: null, to: `Saved despite clash: ${clash}` } } : {}),
            });
        });
        return { ok: true };
    }

    // POST /appointments/:id/confirm → the office confirms a PROPOSED visit for the resident (phone call)
    async confirm(companyCode: string, userId: string, id: string, dto: OptionalNoteDto) {
        const actor = await this.scopes.actor(userId);
        const current = await this.findVisible(companyCode, actor, id);
        if (current.status !== "PROPOSED") throw new ConflictException(current.status === "CONFIRMED" ? "This visit is already confirmed" : appointmentMoveError(current.status, "CONFIRMED"));
        this.assertWorkOrderOpen(current);
        const tz = await this.timeZone(companyCode);
        const by = office(actor);
        const label = windowLabel(current, tz);

        await this.prisma.$transaction(async (tx) => {
            await this.claim(tx, current, { status: "CONFIRMED", confirmedById: by.id, confirmedByName: by.name, confirmedAt: new Date(), confirmedVia: "OFFICE" });
            await this.event(tx, current.companyId, current.id, "CONFIRMED", by, { startsAt: current.startsAt, endsAt: current.endsAt, note: dto.note || "Confirmed by phone" });
            await this.timeline(tx, current.workOrder.id, by, `Tenant visit confirmed by phone: ${label}${dto.note ? ` — ${dto.note}` : ""}`);
            await this.auditRow(tx, current.workOrder, current, `${current.workOrder.woNumber}: visit ${label} confirmed by phone for ${current.contactName ?? "the resident"}`, {
                appointment: { from: "PROPOSED", to: "CONFIRMED" },
            });
        });
        return { ok: true };
    }

    // POST /appointments/:id/done → the visit happened (from its day on)
    async done(companyCode: string, userId: string, id: string, dto: OptionalNoteDto) {
        const actor = await this.scopes.actor(userId);
        const current = await this.findVisible(companyCode, actor, id);
        this.assertMove(current, "DONE");
        await this.assertOutcomeDay(companyCode, current);
        const tz = await this.timeZone(companyCode);
        const by = office(actor);
        const label = windowLabel(current, tz);

        await this.prisma.$transaction(async (tx) => {
            await this.claim(tx, current, { status: "DONE", outcomeNote: dto.note || null, closedAt: new Date() });
            await this.event(tx, current.companyId, current.id, "DONE", by, { startsAt: current.startsAt, endsAt: current.endsAt, note: dto.note || null });
            await this.timeline(tx, current.workOrder.id, by, `Tenant visit done (${label})${dto.note ? ` — ${dto.note}` : ""}`);
            await this.auditRow(tx, current.workOrder, current, `${current.workOrder.woNumber}: visit ${label} done`, { appointment: { from: current.status, to: "DONE" } });
        });
        return { ok: true };
    }

    // POST /appointments/:id/no-access → visit ends NO_ACCESS, a new TO_BOOK one opens (someone still lives there),
    // the work order goes IN_PROGRESS → ON_HOLD with the reason (OPEN / ON_HOLD: status kept, timeline note only)
    async noAccess(companyCode: string, userId: string, id: string, dto: ReasonDto) {
        const actor = await this.scopes.actor(userId);
        const current = await this.findVisible(companyCode, actor, id);
        this.assertMove(current, "NO_ACCESS");
        this.assertWorkOrderOpen(current);
        await this.assertOutcomeDay(companyCode, current);
        const tz = await this.timeZone(companyCode);
        const by = office(actor);
        const label = windowLabel(current, tz);
        const hold = current.workOrder.status === "IN_PROGRESS";

        await this.prisma.$transaction(async (tx) => {
            await this.claim(tx, current, { status: "NO_ACCESS", outcomeNote: dto.reason, closedAt: new Date() });
            await this.event(tx, current.companyId, current.id, "NO_ACCESS", by, { startsAt: current.startsAt, endsAt: current.endsAt, note: dto.reason });

            // A new visit to book — same contact while they still live there, else the best current resident
            const stays = await this.unitStays(tx, current.unitId);
            const stillHere = stays.find((s) => s.residentId === current.contactResidentId && (s.residentStatus === "ACTIVE" || s.residentStatus === "PENDING"));
            const contact = stillHere ? { residentId: stillHere.residentId!, name: stillHere.residentName } : pickContact(stays);
            if (contact) {
                const next = await tx.appointment.create({
                    data: { companyId: current.companyId, workOrderId: current.workOrder.id, buildingId: current.buildingId, unitId: current.unitId, contactResidentId: contact.residentId, contactName: contact.name, notes: current.notes },
                    select: { id: true },
                });
                await this.event(tx, current.companyId, next.id, "CREATED", by, { note: `New booking after no access on ${label}` });
            }

            // The work order: on hold when work had started (normal flow move), else a timeline note
            if (hold) {
                await tx.workOrder.update({ where: { id: current.workOrder.id }, data: { status: "ON_HOLD" } });
                await this.timeline(tx, current.workOrder.id, by, `${STATUS_LABEL.IN_PROGRESS} → ${STATUS_LABEL.ON_HOLD}: No access — ${dto.reason}`, "STATUS_CHANGED");
            } else {
                await this.timeline(tx, current.workOrder.id, by, `No access — ${dto.reason}`);
            }
            if (!contact) await this.timeline(tx, current.workOrder.id, SYSTEM, `Nobody lives in ${current.unit.number} now — no new visit needed`);

            await this.auditRow(tx, current.workOrder, current, `${current.workOrder.woNumber}: no access on ${label} — ${dto.reason}${hold ? "; work order on hold" : ""}${contact ? "; new visit to book" : ""}`, {
                appointment: { from: current.status, to: "NO_ACCESS" },
                ...(hold ? { status: { from: "IN_PROGRESS", to: "ON_HOLD" } } : {}),
            });
        });
        return { ok: true };
    }

    // POST /appointments/:id/cancel → no visit any more (reason required)
    async cancel(companyCode: string, userId: string, id: string, dto: ReasonDto) {
        const actor = await this.scopes.actor(userId);
        const current = await this.findVisible(companyCode, actor, id);
        this.assertMove(current, "CANCELLED");
        const tz = await this.timeZone(companyCode);
        const by = office(actor);
        const label = windowLabel(current, tz);

        await this.prisma.$transaction(async (tx) => {
            await this.claim(tx, current, { status: "CANCELLED", outcomeNote: dto.reason, closedAt: new Date() });
            await this.event(tx, current.companyId, current.id, "CANCELLED", by, { startsAt: current.startsAt, endsAt: current.endsAt, note: dto.reason });
            await this.timeline(tx, current.workOrder.id, by, `Tenant visit cancelled (${label}) — ${dto.reason}`);
            await this.auditRow(tx, current.workOrder, current, `${current.workOrder.woNumber}: visit cancelled (${label}) — ${dto.reason}`, { appointment: { from: current.status, to: "CANCELLED" } });
        });
        return { ok: true };
    }

    // PATCH /appointments/:id → contact person / office notes of an open visit
    async update(companyCode: string, userId: string, id: string, dto: UpdateAppointmentDto) {
        const actor = await this.scopes.actor(userId);
        const current = await this.findVisible(companyCode, actor, id);
        if (FINAL_APPOINTMENT_STATUSES.includes(current.status)) throw new ConflictException(appointmentMoveError(current.status, current.status));

        const changes: AuditChanges = {};
        const data: Prisma.AppointmentUncheckedUpdateManyInput = {};
        let contact: { residentId: string; name: string } | null = null;
        if (dto.contactResidentId !== undefined && dto.contactResidentId !== current.contactResidentId) {
            contact = await this.chooseContact(current.unitId, current.unit.number, dto.contactResidentId);
            if (contact.residentId !== current.contactResidentId) {
                data.contactResidentId = contact.residentId;
                data.contactName = contact.name;
                changes.contact = { from: current.contactName, to: contact.name };
            } else contact = null;
        }
        if (dto.notes !== undefined && (dto.notes || null) !== current.notes) {
            data.notes = dto.notes || null;
            changes.notes = { from: current.notes, to: dto.notes || null };
        }
        if (Object.keys(changes).length === 0) return { ok: true };

        const by = office(actor);
        await this.prisma.$transaction(async (tx) => {
            await this.claim(tx, current, data);
            if (contact) {
                await this.event(tx, current.companyId, current.id, "CONTACT_CHANGED", by, { note: `${current.contactName ?? "—"} → ${contact.name}` });
                await this.timeline(tx, current.workOrder.id, by, `Visit contact changed to ${contact.name}`);
            }
            await this.auditRow(tx, current.workOrder, current, `${current.workOrder.woNumber}: visit details edited`, changes);
        });
        return { ok: true };
    }

    // ---------- Resident (appointments.view / .edit) ----------

    // GET /my-appointments: visits of my CURRENT unit — upcoming, waiting for a new time, and the last 30 days.
    // Not a resident login (e.g. an Auditor with appointments.view) → an empty list, not an error.
    async mine(companyCode: string, userId: string) {
        const me = await this.residentOf(companyCode, userId);
        if (!me?.unitId) return { resident: !!me, unitNumber: null, appointments: [] };
        const since = new Date(Date.now() - RESIDENT_PAST_DAYS * 86_400_000);
        const now = new Date();
        const rows = await this.prisma.appointment.findMany({
            where: {
                companyId: me.companyId,
                unitId: me.unitId,
                OR: [
                    { status: { in: SCHEDULED_STATUSES } },
                    { status: "TO_BOOK", changeRequested: true }, // "waiting for a new time"
                    { status: { in: FINAL_APPOINTMENT_STATUSES }, startsAt: { not: null }, closedAt: { gte: since } },
                ],
            },
            orderBy: [{ startsAt: { sort: "asc", nulls: "first" } }, { createdAt: "asc" }],
            select: RESIDENT_SELECT,
        });
        const unit = await this.prisma.unit.findUnique({ where: { id: me.unitId }, select: { number: true } });
        return {
            resident: true,
            unitNumber: unit?.number ?? null,
            appointments: rows.map(({ workOrder, unit: u, building, ...a }) => {
                const upcoming = !!a.startsAt && a.startsAt > now;
                return {
                    ...a,
                    unitNumber: u.number,
                    buildingName: building.name,
                    title: workOrder.title,
                    kind: workOrder.ppmPlanId ? ("preventive" as const) : ("repair" as const),
                    // Technician names only; a vendor's work → the vendor company
                    who: workOrder.assignees.map((s) => s.name).join(", ") || workOrder.vendor?.name || null,
                    canConfirm: a.status === "PROPOSED" && upcoming,
                    canRequestChange: SCHEDULED_STATUSES.includes(a.status) && upcoming,
                };
            }),
        };
    }

    // POST /my-appointments/:id/confirm → the resident agrees to the proposed time
    async residentConfirm(companyCode: string, userId: string, id: string) {
        const { me, current } = await this.findMine(companyCode, userId, id);
        if (current.status !== "PROPOSED") throw new ConflictException(current.status === "CONFIRMED" ? "This visit is already confirmed" : "This visit can't be confirmed any more");
        if (!current.startsAt || current.startsAt <= new Date()) throw new ConflictException("This visit has already started");
        const tz = await this.timeZone(companyCode);
        const by: EventActor = { type: "RESIDENT", id: userId, name: me.name };
        const label = windowLabel(current, tz);

        await this.prisma.$transaction(async (tx) => {
            await this.claim(tx, current, { status: "CONFIRMED", confirmedById: userId, confirmedByName: me.name, confirmedAt: new Date(), confirmedVia: "RESIDENT" });
            await this.event(tx, current.companyId, current.id, "CONFIRMED", by, { startsAt: current.startsAt, endsAt: current.endsAt });
            await this.timeline(tx, current.workOrder.id, by, `Tenant visit confirmed by ${me.name} (resident): ${label}`);
            await this.auditRow(tx, current.workOrder, current, `${current.workOrder.woNumber}: visit ${label} confirmed by the resident`, { appointment: { from: "PROPOSED", to: "CONFIRMED" } });
        });
        return { ok: true };
    }

    // POST /my-appointments/:id/request-change → back to TO_BOOK with the resident's note (the office books again)
    async requestChange(companyCode: string, userId: string, id: string, dto: RequestChangeDto) {
        const { me, current } = await this.findMine(companyCode, userId, id);
        if (!SCHEDULED_STATUSES.includes(current.status)) throw new ConflictException("This visit can't be changed any more");
        if (!current.startsAt || current.startsAt <= new Date()) throw new ConflictException("This visit has already started — please call the office");
        const tz = await this.timeZone(companyCode);
        const by: EventActor = { type: "RESIDENT", id: userId, name: me.name };
        const label = windowLabel(current, tz);

        await this.prisma.$transaction(async (tx) => {
            await this.claim(tx, current, {
                status: "TO_BOOK",
                startsAt: null,
                endsAt: null,
                changeRequested: true,
                residentNote: dto.note,
                confirmedById: null,
                confirmedByName: null,
                confirmedAt: null,
                confirmedVia: null,
            });
            await this.event(tx, current.companyId, current.id, "CHANGE_REQUESTED", by, { fromStartsAt: current.startsAt, fromEndsAt: current.endsAt, note: dto.note });
            await this.timeline(tx, current.workOrder.id, by, `${me.name} (resident) asked for another time instead of ${label}: ${dto.note}`);
            await this.auditRow(tx, current.workOrder, current, `${current.workOrder.woNumber}: the resident asked for another time instead of ${label}`, {
                appointment: { from: current.status, to: "TO_BOOK" },
                visit: { from: label, to: null },
            });
        });
        return { ok: true };
    }

    // ---------- Hooks (same module, inside the caller's transaction) ----------

    // PPM generator: a TO_BOOK visit for a new work order of a "needs a tenant appointment" plan.
    // Returns the timeline / audit note; an empty unit (or a unit that became a common area) → no appointment.
    // Safe to run twice: the work order itself is unique (ppmKey) and only one open appointment per work order can exist.
    async openForPlan(tx: Db, input: { companyId: string; workOrderId: string; buildingId: string; unitId: string | null }): Promise<{ created: boolean; note: string }> {
        if (!input.unitId) return { created: false, note: "The plan has no unit — no tenant appointment" };
        const unit = await tx.unit.findUnique({ where: { id: input.unitId }, select: { number: true, category: true } });
        if (!unit || unit.category !== "UNIT") return { created: false, note: "Not a unit any more — no tenant appointment" };
        const contact = pickContact(await this.unitStays(tx, input.unitId));
        if (!contact) return { created: false, note: `No current resident in ${unit.number} — no tenant appointment needed` };

        const created = await tx.appointment.create({
            data: { companyId: input.companyId, workOrderId: input.workOrderId, buildingId: input.buildingId, unitId: input.unitId, contactResidentId: contact.residentId, contactName: contact.name },
            select: { id: true },
        });
        await this.event(tx, input.companyId, created.id, "CREATED", SYSTEM, { note: `From the PPM plan — contact: ${contact.name}` });
        return { created: true, note: `Tenant appointment to book with ${contact.name}` };
    }

    // Work order COMPLETED / CANCELLED: its open visit ends too (by System). Completed + a visit on or before today →
    // DONE; anything else (no time yet, a future time, or a cancelled work order) → CANCELLED.
    // Returns the change for the work order's own audit row (null = no open visit).
    async closeWithWorkOrder(tx: Db, input: { workOrderId: string; companyId: string; to: "COMPLETED" | "CANCELLED"; tz: string; todayIso: string }) {
        const open = await tx.appointment.findFirst({ where: { workOrderId: input.workOrderId, closedAt: null }, select: { id: true, status: true, startsAt: true, endsAt: true } });
        if (!open) return null;
        const done = input.to === "COMPLETED" && !!open.startsAt && localDay(open.startsAt, input.tz) <= input.todayIso;
        const to: AppointmentStatus = done ? "DONE" : "CANCELLED";
        const note = input.to === "COMPLETED" ? "Work order completed" : "Work order cancelled";

        await tx.appointment.update({ where: { id: open.id }, data: { status: to, closedAt: new Date(), outcomeNote: note } });
        await this.event(tx, input.companyId, open.id, to, SYSTEM, { startsAt: open.startsAt, endsAt: open.endsAt, note });
        await this.timeline(tx, input.workOrderId, SYSTEM, `Tenant visit ${APPOINTMENT_STATUS_LABEL[to].toLowerCase()} (${windowLabel(open, input.tz)}) — ${note.toLowerCase()}`);
        return { from: open.status, to };
    }

    // ---------- Dashboard (same numbers as the list's quick views) ----------

    // "Visits to book" (top 5 by the work's due date) and "Today's visits" in the actor's scope
    async dashboardLists(companyCode: string, scope: DataScope, take: number, wants: { toBook: boolean; today: boolean }) {
        const clock = await this.clock(companyCode);
        const base: Prisma.AppointmentWhereInput[] = [{ company: { code: companyCode } }, appointmentScopeFilter(scope)];
        const list = async (view: "to-book" | "today") => {
            const where = { AND: [...base, ...appointmentListWhere({ view }, clock)] };
            const [total, rows] = await Promise.all([this.prisma.appointment.count({ where }), this.prisma.appointment.findMany({ where, orderBy: orderFor(view), take, select: LIST_SELECT })]);
            return { total, rows: rows.map((r) => toAppointment(r, false)) };
        };
        const [toBook, today] = await Promise.all([wants.toBook ? list("to-book") : undefined, wants.today ? list("today") : undefined]);
        return { toBook, today };
    }

    // The quick views' clock (company time zone)
    async clock(companyCode: string): Promise<AppointmentClock> {
        const tz = await this.timeZone(companyCode);
        const todayIso = localDay(new Date(), tz);
        return {
            tz,
            todayIso,
            todayStart: zonedMidnight(todayIso, tz),
            tomorrowStart: zonedMidnight(addDays(todayIso, 1), tz),
            weekEnd: zonedMidnight(addDays(todayIso, 7), tz),
            noAccessSince: zonedMidnight(addDays(todayIso, -NO_ACCESS_DAYS), tz),
        };
    }

    // ---------- Private helpers ----------

    private async timeZone(companyCode: string) {
        return (await this.settings.getSetting(companyCode, "general")).timezone;
    }

    // Work order of this company inside the scope → 404
    private async findWorkOrder(companyCode: string, actor: Actor, id: string) {
        const wo = await this.prisma.workOrder.findFirst({
            where: { AND: [{ id, company: { code: companyCode } }, workOrderScopeFilter(actor.scope)] },
            select: { id: true, companyId: true, woNumber: true, status: true, buildingId: true, unitId: true, unit: { select: { number: true, category: true } }, assignees: { select: { id: true } } },
        });
        if (!wo) throw new NotFoundException("Work order not found");
        return wo;
    }

    // Visits only for work inside a unit (not the building, not a common area)
    private unitProblem(wo: { unitId: string | null; unit: { category: string } | null }): string | null {
        if (!wo.unitId || !wo.unit) return "Visits can only be booked for work inside a unit";
        if (wo.unit.category !== "UNIT") return "Common areas don't need a tenant appointment";
        return null;
    }

    // Appointment of this company inside the work-order scope → 404
    private async findVisible(companyCode: string, actor: Actor, id: string): Promise<Current> {
        const row = await this.prisma.appointment.findFirst({ where: { AND: [{ id, company: { code: companyCode } }, appointmentScopeFilter(actor.scope)] }, select: CURRENT_SELECT });
        if (!row) throw new NotFoundException("Visit not found");
        return row;
    }

    // The resident behind a login (ACTIVE / PENDING) and the unit of their open stay; null = not a resident login
    private async residentOf(companyCode: string, userId: string): Promise<Me | null> {
        const r = await this.prisma.resident.findFirst({
            where: { userId, company: { code: companyCode }, status: { in: ["ACTIVE", "PENDING"] } },
            select: { id: true, name: true, companyId: true, stays: { where: { movedOutOn: null }, select: { unitId: true } } },
        });
        return r ? { residentId: r.id, name: r.name, companyId: r.companyId, unitId: r.stays[0]?.unitId ?? null } : null;
    }

    // A visit of MY current unit → 404 otherwise (another unit, an old unit, another company); not a resident → 403
    private async findMine(companyCode: string, userId: string, id: string) {
        const me = await this.residentOf(companyCode, userId);
        if (!me) throw new ForbiddenException("My appointments are for residents with a portal login");
        const current = me.unitId ? await this.prisma.appointment.findFirst({ where: { id, companyId: me.companyId, unitId: me.unitId }, select: CURRENT_SELECT }) : null;
        if (!current) throw new NotFoundException("Visit not found");
        return { me, current };
    }

    // Open stays in the unit with the resident's status and phone (one relation → safe inside a transaction)
    private async unitStays(db: Db | PrismaService, unitId: string): Promise<(StayCandidate & { phone: string | null })[]> {
        const stays = await db.residentStay.findMany({
            where: { unitId, movedOutOn: null },
            select: { residentId: true, residentName: true, type: true, movedInOn: true, resident: { select: { status: true, phone: true } } },
        });
        return stays.map(({ resident, ...s }) => ({ ...s, residentStatus: resident?.status ?? null, phone: resident?.phone ?? null }));
    }

    // The contact: the one chosen (must live in the unit now) or the default → 400 when nobody fits
    private async chooseContact(unitId: string, unitNumber: string, chosenId: string | null | undefined) {
        const stays = await this.unitStays(this.prisma, unitId);
        if (chosenId) {
            const s = stays.find((x) => x.residentId === chosenId && (x.residentStatus === "ACTIVE" || x.residentStatus === "PENDING"));
            if (!s) throw new BadRequestException(`Choose a resident who lives in ${unitNumber} now`);
            return { residentId: s.residentId!, name: s.residentName };
        }
        const picked = pickContact(stays);
        if (!picked) throw new BadRequestException(`Nobody lives in ${unitNumber} now — no appointment is needed`);
        return picked;
    }

    // Body → window (400 with the rule's message)
    private window(input: { date: string; start: string; end: string }, tz: string): VisitWindow {
        const w = visitWindow(input, tz, new Date());
        if ("error" in w) throw new BadRequestException(w.error);
        return w;
    }

    // Another PROPOSED / CONFIRMED visit of one of these technicians overlapping the window → readable text (or null)
    private async clashWith(companyId: string, staffIds: string[], window: VisitWindow, exceptId: string | null, tz: string): Promise<string | null> {
        if (staffIds.length === 0) return null; // vendor work: no technician calendar
        const other = await this.prisma.appointment.findFirst({
            where: {
                companyId,
                ...(exceptId ? { id: { not: exceptId } } : {}),
                status: { in: SCHEDULED_STATUSES },
                startsAt: { lt: window.endsAt },
                endsAt: { gt: window.startsAt },
                workOrder: { is: { assignees: { some: { id: { in: staffIds } } } } },
            },
            orderBy: { startsAt: "asc" },
            select: { startsAt: true, endsAt: true, unit: { select: { number: true } }, workOrder: { select: { woNumber: true, assignees: { select: { id: true, name: true } } } } },
        });
        if (!other?.startsAt || !other.endsAt || !overlaps(window, { startsAt: other.startsAt, endsAt: other.endsAt })) return null;
        const names = other.workOrder.assignees.filter((s) => staffIds.includes(s.id)).map((s) => s.name);
        return `${names.join(", ")} already ${names.length === 1 ? "has" : "have"} a visit ${windowLabel(other, tz)} (${other.workOrder.woNumber}, ${other.unit.number})`;
    }

    // Allowed status move → else 409 (the state no longer allows it)
    private assertMove(current: Current, to: AppointmentStatus) {
        if (!canMoveAppointment(current.status, to)) throw new ConflictException(appointmentMoveError(current.status, to));
    }

    // Booking / no access only while the work order is open (completing / cancelling closes its visit)
    private assertWorkOrderOpen(current: Current) {
        if (!OPEN_STATUSES.includes(current.workOrder.status)) {
            throw new ConflictException(`The work order is ${STATUS_LABEL[current.workOrder.status].toLowerCase()} — visits can't change any more`);
        }
    }

    // DONE / NO_ACCESS only from the visit's day on (company today) → 400
    private async assertOutcomeDay(companyCode: string, current: Current) {
        const tz = await this.timeZone(companyCode);
        const problem = outcomeProblem(current.startsAt, tz, localDay(new Date(), tz));
        if (problem) throw new BadRequestException(problem);
    }

    // Conditional update: only if nobody changed the visit meanwhile (status + updatedAt) → 409 otherwise
    private async claim(tx: Db, current: Current, data: Prisma.AppointmentUncheckedUpdateManyInput) {
        const done = await tx.appointment.updateMany({ where: { id: current.id, status: current.status, updatedAt: current.updatedAt }, data });
        if (done.count === 0) throw new ConflictException("This visit was changed meanwhile — reload the page");
    }

    // One step in the appointment's history
    private event(
        tx: Db,
        companyId: string,
        appointmentId: string,
        type: AppointmentEventType,
        by: EventActor,
        extra: { startsAt?: Date | null; endsAt?: Date | null; fromStartsAt?: Date | null; fromEndsAt?: Date | null; note?: string | null } = {},
    ) {
        return tx.appointmentEvent.create({ data: { companyId, appointmentId, type, actorType: by.type, actorId: by.id, actorName: by.name, ...extra } });
    }

    // One work-order timeline line (the technician sees visits there)
    private timeline(tx: Db, workOrderId: string, by: EventActor, message: string, type: "UPDATED" | "STATUS_CHANGED" = "UPDATED") {
        return tx.workOrderActivity.create({ data: { workOrderId, type, message, userId: by.id, actorName: by.type === "RESIDENT" ? `${by.name} (resident)` : by.name } });
    }

    // THE audit row of an appointment change: UPDATE on the work order, place = the unit (same transaction)
    private auditRow(tx: Db, wo: { id: string; woNumber: string }, place: { buildingId: string; unitId: string }, summary: string, changes: AuditChanges) {
        return this.audit.log(tx, { action: "UPDATE", entityType: AUDIT_ENTITY.workOrder, entityId: wo.id, entityCode: wo.woNumber, summary, changes, places: [{ buildingId: place.buildingId, unitId: place.unitId }] });
    }
}

// Flat office shape (phone only for users who book visits: work-orders.edit)
function toAppointment({ contact, building, unit, workOrder, ...a }: ListRow, withPhone: boolean) {
    return {
        ...a,
        contactPhone: withPhone ? (contact?.phone ?? null) : null,
        buildingId: building.id,
        buildingCode: building.code,
        buildingName: building.name,
        unitId: unit.id,
        unitNumber: unit.number,
        workOrderId: workOrder.id,
        woNumber: workOrder.woNumber,
        workOrderTitle: workOrder.title,
        workOrderStatus: workOrder.status,
        dueDate: workOrder.dueDate ? workOrder.dueDate.toISOString().slice(0, 10) : null, // plain date
        fromPpm: !!workOrder.ppmPlanId,
        assignees: workOrder.assignees,
        vendorName: workOrder.vendor?.name ?? null,
    };
}
