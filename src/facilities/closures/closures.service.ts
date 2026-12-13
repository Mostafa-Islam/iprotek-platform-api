/**
 * File: src/facilities/closures/closures.service.ts
 * Purpose: Closures / blackout periods (Step 37): maintenance, Ramadan hours, private events — for ONE facility or for
 *          every facility of a building. Rules:
 *          - new bookings in the window are refused (booking-rules.ts closureProblem, checked under the facility lock)
 *          - open bookings already in the window get closureFlag (+ a timeline line): the office decides — cancel them
 *            (reason) or keep them (note) through resolve(); both are audited per booking
 *          - the facilities are locked while a closure is added, so a booking saved at the same moment is either refused
 *            or flagged — never missed
 *          - delete: bookings that no other closure covers lose their flag
 *          - data scope: assigned = my buildings (outside → 404); building closures need the building in scope (400)
 *          - audit: CREATE / DELETE on the closure (place = the building), one row per booking cancelled / kept
 */
import { BadRequestException, Injectable, NotFoundException } from "@nestjs/common";
import type { Prisma } from "../../generated/prisma/client.js";
import { AuditService } from "../../audit/audit.service.js";
import { AUDIT_ENTITY } from "../../audit/audit.types.js";
import { allowsBuilding, DataScopeService, type Actor } from "../../auth/data-scope.js";
import { UnitsService } from "../../locations/units/units.service.js";
import { PrismaService } from "../../prisma/prisma.service.js";
import { closureWindow, windowLabel } from "../bookings/booking-rules.js";
import { OPEN_BOOKING_STATUSES } from "../bookings/booking-status.js";
import { FacilitiesService } from "../facilities/facilities.service.js";
import { closureScopeFilter, facilityClock } from "../facility-scope.js";
import { SettingsService } from "../../settings/settings.service.js";
import type { ClosureDto, ClosureFilterDto, ResolveDto } from "./closure.schema.js";


const CLOSURE_SELECT = {
    id: true,
    companyId: true,
    facilityId: true,
    buildingId: true,
    startsAt: true,
    endsAt: true,
    reason: true,
    createdByName: true,
    createdAt: true,
    facility: { select: { id: true, code: true, name: true, buildingId: true, unitId: true, building: { select: { code: true, name: true } } } },
    building: { select: { id: true, code: true, name: true } },
} satisfies Prisma.FacilityClosureSelect;
type ClosureRow = Prisma.FacilityClosureGetPayload<{ select: typeof CLOSURE_SELECT }>;

@Injectable()
export class ClosuresService {
    constructor(
        private readonly prisma: PrismaService,
        private readonly facilities: FacilitiesService, // same module
        private readonly units: UnitsService, // core: building of the company
        private readonly scopes: DataScopeService, // core: data scope
        private readonly settings: SettingsService, // core: time zone
        private readonly audit: AuditService, // core audit log
    ) { }

    // Closures in scope (default: not ended yet) + how many open bookings each still has flagged
    async findAll(companyCode: string, userId: string, filter: ClosureFilterDto) {
        const actor = await this.scopes.actor(userId);
        const rows = await this.prisma.facilityClosure.findMany({
            where: {
                AND: [
                    { company: { code: companyCode } },
                    closureScopeFilter(actor.scope),
                    filter.facilityId ? { facilityId: filter.facilityId } : {},
                    filter.buildingId ? { OR: [{ buildingId: filter.buildingId }, { facility: { is: { buildingId: filter.buildingId } } }] } : {},
                    filter.past ? {} : { endsAt: { gt: new Date() } },
                ],
            },
            orderBy: { startsAt: "asc" },
            take: 500,
            select: CLOSURE_SELECT,
        });
        const flagged = await Promise.all(rows.map((c) => this.flaggedCount(c)));
        return rows.map((c, i) => toClosure(c, flagged[i]));
    }

    // POST /facility-closures → the closure + its flagged bookings (one transaction, facilities locked)
    async create(companyCode: string, userId: string, dto: ClosureDto) {
        const actor = await this.scopes.actor(userId);
        const { tz } = await facilityClock(this.settings, companyCode);
        const window = closureWindow({ startDate: dto.startDate, startTime: dto.startTime, endDate: dto.endDate, endTime: dto.endTime }, tz, new Date());
        if ("error" in window) throw new BadRequestException(window.error);

        // Target: one facility, or every facility of the building
        let target: { companyId: string; buildingId: string; facilityId: string | null; code: string | null; unitId: string | null; label: string };
        if (dto.facilityId) {
            const f = await this.facilities.findVisible(companyCode, actor, dto.facilityId);
            target = { companyId: f.companyId, buildingId: f.buildingId, facilityId: f.id, code: f.code, unitId: f.unitId, label: `${f.code} ${f.name}` };
        } else {
            const b = await this.units.findBuilding(companyCode, dto.buildingId!);
            if (!allowsBuilding(actor.scope, b.id)) throw new BadRequestException("You can only use your own buildings");
            target = { companyId: b.companyId, buildingId: b.id, facilityId: null, code: b.code, unitId: null, label: `every facility of ${b.code}` };
        }
        const facilityIds = target.facilityId
            ? [target.facilityId]
            : (await this.prisma.facility.findMany({ where: { buildingId: target.buildingId }, select: { id: true }, orderBy: { id: "asc" } })).map((f) => f.id);
        const label = windowLabel(window, tz);

        return this.prisma.$transaction(async (tx) => {
            // Same lock as a new booking, in a fixed order (no deadlock between two closures)
            for (const id of [...facilityIds].sort()) await tx.$queryRaw`SELECT id FROM "Facility" WHERE id = ${id} FOR UPDATE`;

            const closure = await tx.facilityClosure.create({
                data: {
                    companyId: target.companyId,
                    facilityId: target.facilityId,
                    buildingId: target.facilityId ? null : target.buildingId,
                    startsAt: window.startsAt,
                    endsAt: window.endsAt,
                    reason: dto.reason,
                    createdById: actor.userId,
                    createdByName: actor.name,
                },
                select: { id: true },
            });

            // Open bookings already in the window → flagged for the office
            const hit = await tx.facilityBooking.findMany({
                where: { facilityId: { in: facilityIds }, status: { in: OPEN_BOOKING_STATUSES }, startsAt: { lt: window.endsAt }, endsAt: { gt: window.startsAt } },
                select: { id: true },
            });
            if (hit.length) {
                await tx.facilityBooking.updateMany({ where: { id: { in: hit.map((b) => b.id) } }, data: { closureFlag: true, closureNote: dto.reason } });
                await tx.facilityBookingEvent.createMany({
                    data: hit.map((b) => ({ companyId: target.companyId, bookingId: b.id, type: "CLOSURE_FLAGGED" as const, note: `Closure ${label}: ${dto.reason}`, actorType: "OFFICE" as const, actorId: actor.userId, actorName: actor.name })),
                });
            }

            await this.audit.log(tx, {
                action: "CREATE",
                entityType: AUDIT_ENTITY.facilityClosure,
                entityId: closure.id,
                entityCode: target.code,
                summary: `Closed ${target.label} ${label}: ${dto.reason}${hit.length ? ` — ${hit.length} booking(s) to decide` : ""}`,
                changes: { closure: { from: null, to: label }, reason: { from: null, to: dto.reason } },
                places: [{ buildingId: target.buildingId, unitId: target.unitId }],
            });
            return { ok: true, id: closure.id, flagged: hit.length };
        });
    }

    // DELETE /facility-closures/:id → the closure goes; bookings no other closure covers lose their flag
    async remove(companyCode: string, userId: string, id: string) {
        const actor = await this.scopes.actor(userId);
        const closure = await this.findVisible(companyCode, actor, id);
        const { tz } = await facilityClock(this.settings, companyCode);
        const facilityIds = await this.facilityIdsOf(closure);

        await this.prisma.$transaction(async (tx) => {
            await tx.facilityClosure.delete({ where: { id } });
            const flagged = await tx.facilityBooking.findMany({
                where: { facilityId: { in: facilityIds }, closureFlag: true, closedAt: null },
                select: { id: true, startsAt: true, endsAt: true, facility: { select: { id: true, buildingId: true } } },
            });
            for (const b of flagged) {
                const other = await tx.facilityClosure.findFirst({
                    where: { OR: [{ facilityId: b.facility.id }, { buildingId: b.facility.buildingId }], startsAt: { lt: b.endsAt }, endsAt: { gt: b.startsAt } },
                    select: { id: true },
                });
                if (!other) await tx.facilityBooking.update({ where: { id: b.id }, data: { closureFlag: false, closureNote: null } });
            }
            await this.audit.log(tx, {
                action: "DELETE",
                entityType: AUDIT_ENTITY.facilityClosure,
                entityId: id,
                entityCode: closure.facility?.code ?? closure.building?.code ?? null,
                summary: `Removed the closure of ${targetText(closure)} ${windowLabel(closure, tz)} (${closure.reason})`,
                places: [{ buildingId: placeOf(closure).buildingId, unitId: placeOf(closure).unitId }],
            });
        });
        return { ok: true };
    }

    // POST /facility-closures/:id/resolve → the flagged open bookings in its window: cancel (reason) or keep (note)
    async resolve(companyCode: string, userId: string, id: string, dto: ResolveDto) {
        const actor = await this.scopes.actor(userId);
        const closure = await this.findVisible(companyCode, actor, id);
        const { tz } = await facilityClock(this.settings, companyCode);
        const facilityIds = await this.facilityIdsOf(closure);
        const bookings = await this.prisma.facilityBooking.findMany({
            where: {
                facilityId: { in: facilityIds },
                closureFlag: true,
                status: { in: OPEN_BOOKING_STATUSES },
                startsAt: { lt: closure.endsAt },
                endsAt: { gt: closure.startsAt },
                ...(dto.bookingIds?.length ? { id: { in: dto.bookingIds } } : {}),
            },
            select: { id: true, code: true, status: true, startsAt: true, endsAt: true, updatedAt: true, residentName: true, facility: { select: { name: true, buildingId: true, unitId: true } } },
        });
        if (!bookings.length) throw new BadRequestException("No booking of this closure is waiting for a decision");
        const now = new Date();

        await this.prisma.$transaction(async (tx) => {
            for (const b of bookings) {
                const data: Prisma.FacilityBookingUncheckedUpdateManyInput =
                    dto.action === "cancel"
                        ? { status: "CANCELLED", closedAt: now, closureFlag: false, reason: dto.note, decidedById: actor.userId, decidedByName: actor.name, decidedAt: now }
                        : { closureFlag: false, closureNote: `Kept: ${dto.note}` };
                const done = await tx.facilityBooking.updateMany({ where: { id: b.id, status: b.status, updatedAt: b.updatedAt }, data });
                if (done.count === 0) throw new BadRequestException(`${b.code} was changed meanwhile — reload the page`);
                await tx.facilityBookingEvent.create({
                    data: { companyId: closure.companyId, bookingId: b.id, type: dto.action === "cancel" ? "CANCELLED" : "CLOSURE_KEPT", note: dto.note, actorType: "OFFICE", actorId: actor.userId, actorName: actor.name },
                });
                await this.audit.log(tx, {
                    action: dto.action === "cancel" ? "STATUS_CHANGE" : "UPDATE",
                    entityType: AUDIT_ENTITY.facilityBooking,
                    entityId: b.id,
                    entityCode: b.code,
                    summary:
                        dto.action === "cancel"
                            ? `${b.code}: cancelled ${b.facility.name} ${windowLabel(b, tz)} of ${b.residentName} because of a closure — ${dto.note}`
                            : `${b.code}: kept ${b.facility.name} ${windowLabel(b, tz)} of ${b.residentName} despite a closure — ${dto.note}`,
                    changes: dto.action === "cancel" ? { status: { from: b.status, to: "CANCELLED" } } : { closure: { from: closure.reason, to: `Kept: ${dto.note}` } },
                    places: [{ buildingId: b.facility.buildingId, unitId: b.facility.unitId }],
                });
            }
        });
        return { ok: true, count: bookings.length };
    }

    // ---------- Private helpers ----------

    private async findVisible(companyCode: string, actor: Actor, id: string): Promise<ClosureRow> {
        const row = await this.prisma.facilityClosure.findFirst({ where: { AND: [{ id, company: { code: companyCode } }, closureScopeFilter(actor.scope)] }, select: CLOSURE_SELECT });
        if (!row) throw new NotFoundException("Closure not found");
        return row;
    }

    // The facilities a closure covers
    private async facilityIdsOf(c: ClosureRow): Promise<string[]> {
        if (c.facilityId) return [c.facilityId];
        return (await this.prisma.facility.findMany({ where: { buildingId: c.buildingId! }, select: { id: true } })).map((f) => f.id);
    }

    // Open bookings in its window still flagged (the "to decide" count)
    private async flaggedCount(c: ClosureRow) {
        const facilityIds = await this.facilityIdsOf(c);
        return this.prisma.facilityBooking.count({ where: { facilityId: { in: facilityIds }, closureFlag: true, closedAt: null, startsAt: { lt: c.endsAt }, endsAt: { gt: c.startsAt } } });
    }
}

// Where a closure is (audit places)
const placeOf = (c: ClosureRow) => (c.facility ? { buildingId: c.facility.buildingId, unitId: c.facility.unitId } : { buildingId: c.buildingId, unitId: null });

// "FAC-0001 Gym" or "every facility of PRL"
const targetText = (c: ClosureRow) => (c.facility ? `${c.facility.code} ${c.facility.name}` : `every facility of ${c.building?.code ?? "the building"}`);

// Flat API shape
function toClosure(c: ClosureRow, flagged: number) {
    const building = c.facility?.building ?? c.building;
    return {
        id: c.id,
        facilityId: c.facilityId,
        facilityCode: c.facility?.code ?? null,
        facilityName: c.facility?.name ?? null,
        wholeBuilding: !c.facilityId,
        buildingId: c.facility?.buildingId ?? c.buildingId,
        buildingCode: building?.code ?? null,
        buildingName: building?.name ?? null,
        startsAt: c.startsAt,
        endsAt: c.endsAt,
        reason: c.reason,
        createdByName: c.createdByName,
        createdAt: c.createdAt,
        flagged,
    };
}
