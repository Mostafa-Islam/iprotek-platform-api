/**
 * File: src/maintenance/history/maintenance-history.source.ts
 * Purpose: History source "maintenance" (MODULE "maintenance", Step 31): registered in the core HistoryRegistry
 *          (core never imports this file). Runs only when the company has the module. For the place (unit / building):
 *          - work orders (PPM ones as "ppm")   → work-orders.view + workOrderScopeFilter (technician = own work orders)
 *          - work requests                    → work-requests.view + workRequestScopeFilter (requester = own requests)
 *          - assets (installed here, moved, status, deleted — audit rows found by the place columns)
 *                                             → assets.view + allowsBuilding (same rule as the asset files / QR)
 *          - parts issued / returned on the place's work orders → work-orders.view + the work-order scope
 *          - tenant visits (Step 35: AppointmentEvent rows of the place) → work-orders.view + the work-order scope
 *          - DLP defects (Step 36: recorded in the period, current status) → defects.view + defectScopeFilter
 *          Summary (ignores the type / status filters): work orders created in the period, open now, last service,
 *          maintenance cost of the period (maintenanceCost — only for scope all / assigned with work-orders.view).
 */
import { Injectable, type OnModuleInit } from "@nestjs/common";
import type { DefectStatus, Prisma, WorkOrderStatus, WorkRequestStatus } from "../../generated/prisma/client.js";
import { actorCan, allowsBuilding } from "../../auth/data-scope.js";
import { displayActorName } from "../../audit/audit-logs.service.js";
import { AUDIT_ENTITY } from "../../audit/audit.types.js";
import { HistoryRegistry } from "../../history/history-registry.js";
import { wantsType, type HistoryContext, type HistoryEvent, type HistorySource, type HistorySourceResult, type HistorySummary } from "../../history/history.types.js";
import { PrismaService } from "../../prisma/prisma.service.js";
import { defectScopeFilter } from "../defects/defect-scope.js";
import { DEFECT_STATUS_LABEL } from "../defects/defect-status.js";
import { maintenanceCost } from "../reports/report-math.js";
import { workOrderScopeFilter } from "../work-orders/work-order-scope.js";
import { OPEN_STATUSES, STATUS_LABEL } from "../work-orders/work-order-status.js";
import { REQUEST_STATUS_LABEL } from "../work-requests/work-request-status.js";
import { workRequestScopeFilter } from "../work-requests/work-requests.service.js";
import { appointmentEvent, assetAuditEvent, assetInstalledEvent, defectEvent, partEvent, workOrderEvent, workRequestEvent } from "./history-events.js";

const WO_STATUSES = Object.keys(STATUS_LABEL) as WorkOrderStatus[];
const WR_STATUSES = Object.keys(REQUEST_STATUS_LABEL) as WorkRequestStatus[];
const DEFECT_STATUSES = Object.keys(DEFECT_STATUS_LABEL) as DefectStatus[];

// Level code + unit number of a record (place label on the building history)
const PLACE_SELECT = { unitId: true, level: { select: { code: true } }, unit: { select: { number: true } } } as const;

@Injectable()
export class MaintenanceHistorySource implements HistorySource, OnModuleInit {
    readonly key = "maintenance";
    readonly module = "maintenance";
    readonly types = ["work-order", "ppm", "work-request", "appointment", "defect", "asset", "parts"] as const;

    constructor(
        private readonly prisma: PrismaService,
        private readonly registry: HistoryRegistry, // core: this source registers itself
    ) { }

    onModuleInit() {
        this.registry.register(this);
    }

    async collect(ctx: HistoryContext): Promise<HistorySourceResult> {
        const parts = await Promise.all([this.workOrders(ctx), this.workRequests(ctx), this.assets(ctx), this.partMoves(ctx), this.appointments(ctx), this.defects(ctx)]);
        return {
            events: parts.flatMap((p) => p.events),
            summary: parts[0].summary,
            more: parts.some((p) => p.more),
        };
    }

    // ---------- Work orders (+ PPM) and the summary ----------

    private async workOrders(ctx: HistoryContext): Promise<HistorySourceResult> {
        if (!actorCan(ctx.actor, "work-orders.view")) return { events: [] };
        const withCost = ctx.actor.scope.kind !== "own";
        const base: Prisma.WorkOrderWhereInput = { AND: [{ companyId: ctx.place.companyId }, placeWhere(ctx), workOrderScopeFilter(ctx.actor.scope)] };
        const inPeriod: Prisma.WorkOrderWhereInput = { AND: [base, { createdAt: ctx.range }] };

        // ---------- Summary (no type / status filter) ----------
        const [count, open, last, costRows] = await Promise.all([
            this.prisma.workOrder.count({ where: inPeriod }),
            this.prisma.workOrder.count({ where: { AND: [base, { status: { in: OPEN_STATUSES } }] } }),
            this.prisma.workOrder.findFirst({ where: { AND: [base, { completedAt: { not: null } }] }, orderBy: { completedAt: "desc" }, select: { completedAt: true } }),
            withCost ? this.prisma.workOrder.findMany({ where: inPeriod, select: { status: true, laborCost: true, parts: { select: { quantity: true, returnedQuantity: true, unitCost: true } } } }) : null,
        ]);
        const summary: Partial<HistorySummary> = {
            workOrders: count,
            openWorkOrders: open,
            lastService: last?.completedAt?.toISOString() ?? null,
            maintenanceCost: costRows ? maintenanceCost(costRows).total : null,
        };

        // ---------- Events (type + status filters) ----------
        const wantWo = wantsType(ctx, "work-order");
        const wantPpm = wantsType(ctx, "ppm");
        const statuses = ctx.status ? WO_STATUSES.filter((s) => ctx.status!.includes(s)) : null;
        if ((!wantWo && !wantPpm) || statuses?.length === 0) return { events: [], summary };

        const rows = await this.prisma.workOrder.findMany({
            where: {
                AND: [
                    inPeriod,
                    statuses ? { status: { in: statuses } } : {},
                    wantWo && !wantPpm ? { ppmPlanId: null } : !wantWo && wantPpm ? { ppmPlanId: { not: null } } : {},
                ],
            },
            select: {
                id: true,
                woNumber: true,
                title: true,
                status: true,
                createdAt: true,
                completedAt: true,
                laborCost: true,
                parts: { select: { quantity: true, returnedQuantity: true, unitCost: true } },
                ppmPlan: { select: { planNumber: true } },
                assignees: { select: { name: true }, orderBy: { name: "asc" } },
                vendor: { select: { name: true } },
                ...PLACE_SELECT,
            },
            orderBy: [{ createdAt: "desc" }, { id: "desc" }],
            take: ctx.limit + 1,
        });
        return { events: rows.map((w) => workOrderEvent(w, ctx.place, withCost)), summary, more: rows.length > ctx.limit };
    }

    // ---------- Work requests ----------

    private async workRequests(ctx: HistoryContext): Promise<HistorySourceResult> {
        if (!actorCan(ctx.actor, "work-requests.view") || !wantsType(ctx, "work-request")) return { events: [] };
        const statuses = ctx.status ? WR_STATUSES.filter((s) => ctx.status!.includes(s)) : null;
        if (statuses?.length === 0) return { events: [] };

        const rows = await this.prisma.workRequest.findMany({
            where: {
                AND: [
                    { companyId: ctx.place.companyId, createdAt: ctx.range },
                    placeWhere(ctx),
                    workRequestScopeFilter(ctx.actor.scope),
                    statuses ? { status: { in: statuses } } : {},
                ],
            },
            select: { id: true, requestNumber: true, title: true, status: true, createdAt: true, requesterName: true, ...PLACE_SELECT },
            orderBy: [{ createdAt: "desc" }, { id: "desc" }],
            take: ctx.limit + 1,
        });
        return { events: rows.map((r) => workRequestEvent(r, ctx.place)), more: rows.length > ctx.limit };
    }

    // ---------- Assets ----------

    private async assets(ctx: HistoryContext): Promise<HistorySourceResult> {
        if (!actorCan(ctx.actor, "assets.view") || !allowsBuilding(ctx.actor.scope, ctx.place.buildingId)) return { events: [] };
        if (!wantsType(ctx, "asset") || ctx.status) return { events: [] };
        const { place } = ctx;
        const take = ctx.limit + 1;
        const days = { gte: plain(ctx.from), lte: plain(ctx.to) };

        const [installed, audits] = await Promise.all([
            // Assets here now, installed (or registered without an install date) in the period
            this.prisma.asset.findMany({
                where: {
                    AND: [
                        { companyId: place.companyId },
                        placeWhere(ctx),
                        { OR: [{ installDate: days }, { installDate: null, createdAt: ctx.range }] },
                    ],
                },
                select: { id: true, assetCode: true, name: true, installDate: true, createdAt: true, ...PLACE_SELECT },
                orderBy: [{ createdAt: "desc" }, { id: "desc" }],
                take,
            }),
            // Moves (old AND new place), status changes, deletes — rows written since Step 31 carry the place
            this.prisma.auditLog.findMany({
                where: {
                    companyId: place.companyId,
                    entityType: AUDIT_ENTITY.asset,
                    action: { in: ["UPDATE", "STATUS_CHANGE", "DELETE"] },
                    createdAt: ctx.range,
                    ...(place.unitId ? { unitIds: { has: place.unitId } } : { buildingIds: { has: place.buildingId } }),
                },
                select: { id: true, action: true, entityId: true, entityCode: true, summary: true, changes: true, actorName: true, actorType: true, createdAt: true },
                orderBy: [{ createdAt: "desc" }, { id: "desc" }],
                take,
            }),
        ]);
        const events: HistoryEvent[] = [
            ...installed.map((a) => assetInstalledEvent(a, place, ctx.tz)),
            ...audits.flatMap((r) => assetAuditEvent(r, displayActorName(r.actorName, r.actorType)) ?? []),
        ];
        return { events, more: installed.length > ctx.limit || audits.length > ctx.limit };
    }

    // ---------- Parts issued / returned on the place's work orders ----------

    private async partMoves(ctx: HistoryContext): Promise<HistorySourceResult> {
        if (!actorCan(ctx.actor, "work-orders.view") || !wantsType(ctx, "parts") || ctx.status) return { events: [] };
        const rows = await this.prisma.partMovement.findMany({
            where: {
                companyId: ctx.place.companyId,
                type: { in: ["ISSUE", "RETURN"] },
                createdAt: ctx.range,
                workOrder: { is: { AND: [placeWhere(ctx), workOrderScopeFilter(ctx.actor.scope)] } },
            },
            select: {
                id: true,
                type: true,
                quantity: true,
                unitCost: true,
                actorName: true,
                createdAt: true,
                part: { select: { id: true, partCode: true, name: true, unit: true } },
                workOrder: { select: { woNumber: true, ...PLACE_SELECT } },
            },
            orderBy: [{ createdAt: "desc" }, { id: "desc" }],
            take: ctx.limit + 1,
        });
        return { events: rows.map((m) => partEvent(m, ctx.place, ctx.actor.scope.kind !== "own")), more: rows.length > ctx.limit };
    }

    // ---------- DLP defects (Step 36) ----------

    // Defects recorded at the place in the period (their status today), inside the defect scope
    private async defects(ctx: HistoryContext): Promise<HistorySourceResult> {
        if (!actorCan(ctx.actor, "defects.view") || !wantsType(ctx, "defect")) return { events: [] };
        const statuses = ctx.status ? DEFECT_STATUSES.filter((s) => ctx.status!.includes(s)) : null;
        if (statuses?.length === 0) return { events: [] };
        const rows = await this.prisma.defect.findMany({
            where: {
                AND: [
                    { companyId: ctx.place.companyId, createdAt: ctx.range },
                    placeWhere(ctx),
                    defectScopeFilter(ctx.actor.scope),
                    statuses ? { status: { in: statuses } } : {},
                ],
            },
            select: { id: true, defectNumber: true, title: true, status: true, createdAt: true, closedAt: true, reporterName: true, backCharge: true, vendor: { select: { name: true } }, ...PLACE_SELECT },
            orderBy: [{ createdAt: "desc" }, { id: "desc" }],
            take: ctx.limit + 1,
        });
        return { events: rows.map((d) => defectEvent(d, ctx.place)), more: rows.length > ctx.limit };
    }

    // ---------- Tenant visits (Step 35) ----------

    // Steps of the place's visits (booked, confirmed, moved, no access…) on the work orders this user may see.
    // Visits have no work-order status → none under a status filter (like assets and parts).
    private async appointments(ctx: HistoryContext): Promise<HistorySourceResult> {
        if (!actorCan(ctx.actor, "work-orders.view") || !wantsType(ctx, "appointment") || ctx.status) return { events: [] };
        const rows = await this.prisma.appointmentEvent.findMany({
            where: {
                companyId: ctx.place.companyId,
                type: { not: "CONTACT_CHANGED" },
                at: ctx.range,
                appointment: { is: { AND: [placeWhere(ctx), { workOrder: { is: workOrderScopeFilter(ctx.actor.scope) } }] } },
            },
            select: {
                id: true,
                type: true,
                startsAt: true,
                endsAt: true,
                fromStartsAt: true,
                fromEndsAt: true,
                note: true,
                actorType: true,
                actorName: true,
                at: true,
                appointment: { select: { contactName: true, workOrder: { select: { id: true, woNumber: true, ...PLACE_SELECT } } } },
            },
            orderBy: [{ at: "desc" }, { id: "desc" }],
            take: ctx.limit + 1,
        });
        return { events: rows.flatMap((e) => appointmentEvent(e, ctx.place, ctx.tz) ?? []), more: rows.length > ctx.limit };
    }
}

// The place filter shared by work orders, requests and assets (same column names)
function placeWhere(ctx: HistoryContext): { unitId: string } | { buildingId: string } {
    return ctx.place.unitId ? { unitId: ctx.place.unitId } : { buildingId: ctx.place.buildingId };
}

// "YYYY-MM-DD" → UTC midnight (Prisma @db.Date)
const plain = (iso: string) => new Date(`${iso}T00:00:00.000Z`);
