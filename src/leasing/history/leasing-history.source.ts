/**
 * File: src/leasing/history/leasing-history.source.ts
 * Purpose: History source "leasing" (MODULE "leasing", Step 38c): registered in the core HistoryRegistry (core never imports
 *          this file); runs only when the company has the module. The steps of the contracts covering the place (drafted,
 *          signed, activated, notice, renewed, terminated, expired, cancelled — history-events.ts), in the period, newest
 *          first: a unit shows its leases and the agreements naming it; a building shows every contract of the building
 *          (whole-building agreements too). Needs leasing.view + the contract scope (assigned = my buildings, own = mine).
 *          Status filter: contract statuses (the contract's current status). No summary cards of its own — move-in / out
 *          are the core resident stays.
 */
import { Injectable, type OnModuleInit } from "@nestjs/common";
import type { ContractStatus, LeasingEventType } from "../../generated/prisma/client.js";
import { actorCan } from "../../auth/data-scope.js";
import { HistoryRegistry } from "../../history/history-registry.js";
import { wantsType, type HistoryContext, type HistorySource, type HistorySourceResult } from "../../history/history.types.js";
import { PrismaService } from "../../prisma/prisma.service.js";
import { contractScopeFilter } from "../leasing-scope.js";
import { CONTRACT_STATUS_LABEL } from "../leasing-status.js";
import { contractEvent, HISTORY_EVENT_TYPES } from "./history-events.js";

const STATUSES = Object.keys(CONTRACT_STATUS_LABEL) as ContractStatus[];

@Injectable()
export class LeasingHistorySource implements HistorySource, OnModuleInit {
    readonly key = "leasing";
    readonly module = "leasing";
    readonly types = ["lease"] as const;

    constructor(
        private readonly prisma: PrismaService,
        private readonly registry: HistoryRegistry, // core: this source registers itself
    ) { }

    onModuleInit() {
        this.registry.register(this);
    }

    async collect(ctx: HistoryContext): Promise<HistorySourceResult> {
        if (!actorCan(ctx.actor, "leasing.view") || !wantsType(ctx, "lease")) return { events: [] };
        const statuses = ctx.status ? STATUSES.filter((s) => ctx.status!.includes(s)) : null;
        if (statuses?.length === 0) return { events: [] };

        const rows = await this.prisma.leasingEvent.findMany({
            where: {
                companyId: ctx.place.companyId,
                at: ctx.range,
                type: { in: [...HISTORY_EVENT_TYPES] as LeasingEventType[] },
                contract: {
                    is: {
                        AND: [
                            ctx.place.unitId ? { units: { some: { unitId: ctx.place.unitId } } } : { buildingId: ctx.place.buildingId },
                            contractScopeFilter(ctx.actor.scope),
                            statuses ? { status: { in: statuses } } : {},
                        ],
                    },
                },
            },
            select: {
                id: true,
                type: true,
                message: true,
                actorName: true,
                at: true,
                contract: { select: { id: true, code: true, kind: true, status: true, units: { select: { unit: { select: { id: true, number: true } } } } } },
            },
            orderBy: [{ at: "desc" }, { id: "desc" }],
            take: ctx.limit + 1,
        });
        // Every row has a contract (the filter above); the timeline's other targets (enquiries / offers) are not history
        const events = rows.filter((r) => r.contract).map((r) => contractEvent({ ...r, contract: r.contract! }, ctx.place));
        return { events: events.slice(0, ctx.limit + 1), more: rows.length > ctx.limit };
    }
}
