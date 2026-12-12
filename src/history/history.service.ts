/**
 * File: src/history/history.service.ts
 * Purpose: History of one unit or building (CORE, Step 31): the place (company checked → 404), the period
 *          (resolvePeriod: default last 12 months, at most 5 years → 400), then every registered source of the
 *          company's active modules (HistoryRegistry), merged newest first and cut at MAX_HISTORY_EVENTS.
 *          Each source applies its own permission and data scope; this service only adds the company and the place.
 *          export() = the same events as .xlsx + one EXPORT audit row (needs reports.export, 403 otherwise).
 */
import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from "@nestjs/common";
import ExcelJS from "exceljs";
import { actorCan, DataScopeService } from "../auth/data-scope.js";
import { AuditService } from "../audit/audit.service.js";
import { AUDIT_ENTITY } from "../audit/audit.types.js";
import { zonedDayRange } from "../common/time-zone.js";
import { PrismaService } from "../prisma/prisma.service.js";
import { SettingsService } from "../settings/settings.service.js";
import { SubscriptionsService } from "../subscriptions/subscriptions.service.js";
import { mergeHistory, resolvePeriod } from "./history-merge.js";
import { HistoryRegistry } from "./history-registry.js";
import type { HistoryFilterDto } from "./history.schema.js";
import { HISTORY_TYPE_LABEL, MAX_HISTORY_EVENTS, type HistoryContext, type HistoryPlace } from "./history.types.js";

@Injectable()
export class HistoryService {
    constructor(
        private readonly prisma: PrismaService,
        private readonly registry: HistoryRegistry,
        private readonly scopes: DataScopeService, // core: scope + permissions of the user
        private readonly settings: SettingsService, // core: company time zone / today
        private readonly subscriptions: SubscriptionsService, // core: which module sources run
        private readonly audit: AuditService, // core: EXPORT rows
    ) { }

    // ---------- Routes ----------

    // GET /units/:id/history
    async unit(companyCode: string, userId: string, unitId: string, filter: HistoryFilterDto) {
        return this.run(companyCode, userId, await this.unitPlace(companyCode, unitId), filter);
    }

    // GET /buildings/:id/history
    async building(companyCode: string, userId: string, buildingId: string, filter: HistoryFilterDto) {
        return this.run(companyCode, userId, await this.buildingPlace(companyCode, buildingId), filter);
    }

    // GET /units/:id/history/export · /buildings/:id/history/export → .xlsx (same filters) + an EXPORT audit row
    async export(companyCode: string, userId: string, kind: "unit" | "building", id: string, filter: HistoryFilterDto) {
        const actor = await this.scopes.actor(userId);
        if (!actorCan(actor, "reports.export")) throw new ForbiddenException("You don't have permission to export the history");
        const place = kind === "unit" ? await this.unitPlace(companyCode, id) : await this.buildingPlace(companyCode, id);
        const history = await this.run(companyCode, userId, place, filter);
        const { timezone } = await this.settings.getSetting(companyCode, "general");

        // ---------- Workbook: Events + Summary ("History" is a name Excel reserves) ----------
        const workbook = new ExcelJS.Workbook();
        const sheet = workbook.addWorksheet("Events");
        sheet.columns = [
            { header: `Date (${timezone})`, key: "at", width: 18 },
            { header: "Type", key: "type", width: 14 },
            { header: "Event", key: "title", width: 60 },
            { header: "Code", key: "code", width: 14 },
            ...(kind === "building" ? [{ header: "Place", key: "place", width: 18 }] : []),
            { header: "Status", key: "status", width: 14 },
            { header: "Completed / ended", key: "endAt", width: 18 },
            { header: "Who", key: "who", width: 28 },
            { header: "Cost (QAR)", key: "cost", width: 12 },
        ];
        sheet.getRow(1).font = { bold: true };
        const dateTime = new Intl.DateTimeFormat("en-CA", { timeZone: timezone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
        const dateOnly = new Intl.DateTimeFormat("en-CA", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit" });
        const when = (iso: string, allDay?: boolean) => (allDay ? dateOnly : dateTime).format(new Date(iso)).replace(",", "");
        for (const e of history.events) {
            sheet.addRow({
                at: when(e.at, e.allDay),
                type: HISTORY_TYPE_LABEL[e.type],
                title: e.title,
                code: e.code ?? "",
                place: e.place?.label ?? "",
                status: e.status ? statusLabel(e.status) : "",
                endAt: e.endAt ? when(e.endAt) : "",
                who: e.who ?? "",
                cost: e.cost ?? "",
            });
        }
        if (history.truncated) sheet.addRow({ title: `Only the newest ${MAX_HISTORY_EVENTS} events — choose a shorter period for the rest` });

        const summary = workbook.addWorksheet("Summary");
        summary.columns = [{ header: "Item", key: "label", width: 32 }, { header: "Value", key: "value", width: 40 }];
        summary.getRow(1).font = { bold: true };
        const s = history.summary;
        const rows: [string, string | number | null][] = [
            [kind === "unit" ? "Unit" : "Building", place.name],
            ["Period", `${history.filters.from} to ${history.filters.to}`],
            ["Work orders in the period", s.workOrders],
            ["Open work orders (now)", s.openWorkOrders],
            ["Last service", s.lastService ? dateOnly.format(new Date(s.lastService)) : s.workOrders === null ? null : "—"],
            ["Maintenance cost in the period (QAR)", s.maintenanceCost],
            ["Residents moved in", s.movedIn],
            ["Residents moved out", s.movedOut],
        ];
        for (const [label, value] of rows) if (value !== null) summary.addRow({ label, value });
        const buffer = Buffer.from(await workbook.xlsx.writeBuffer());

        // The export itself is audited (on the place's history too)
        await this.audit.log(this.prisma, {
            companyId: place.companyId,
            action: "EXPORT",
            entityType: AUDIT_ENTITY.history,
            entityCode: place.code,
            summary: `Exported the history of ${kind} ${place.code} (${history.filters.from} to ${history.filters.to}, ${history.events.length} event(s)) to Excel`,
            places: [{ buildingId: place.buildingId, unitId: place.unitId }],
        });
        return { buffer, fileName: `history-${place.code}-${history.filters.from}-${history.filters.to}.xlsx`.replace(/[^\w.-]+/g, "-") };
    }

    // ---------- Shared ----------

    // Period + context → every source of the company's modules → one merged answer
    private async run(companyCode: string, userId: string, place: HistoryPlace, filter: HistoryFilterDto) {
        const [actor, general, today, modules] = await Promise.all([
            this.scopes.actor(userId),
            this.settings.getSetting(companyCode, "general"),
            this.settings.companyToday(companyCode),
            this.subscriptions.allActive(companyCode),
        ]);
        const period = resolvePeriod(filter.from, filter.to, today.toISOString().slice(0, 10));
        if ("problem" in period) throw new BadRequestException(period.problem);
        const tz = general.timezone;
        const range = zonedDayRange(period.from, period.to, tz) as { gte: Date; lt: Date };

        const ctx: HistoryContext = {
            place,
            actor,
            tz,
            from: period.from,
            to: period.to,
            range,
            types: filter.types ?? null,
            status: filter.status ?? null,
            limit: MAX_HISTORY_EVENTS,
        };
        const results = await Promise.all(this.registry.forModules(modules).map((source) => source.collect(ctx)));
        const merged = mergeHistory(results, MAX_HISTORY_EVENTS);
        return {
            place: { kind: place.kind, code: place.code, name: place.name },
            filters: { from: period.from, to: period.to, types: ctx.types, status: ctx.status },
            limit: MAX_HISTORY_EVENTS,
            ...merged,
        };
    }

    // A unit of this company → 404 otherwise
    private async unitPlace(companyCode: string, id: string): Promise<HistoryPlace> {
        const unit = await this.prisma.unit.findFirst({
            where: { id, company: { code: companyCode } },
            select: { id: true, number: true, companyId: true, buildingId: true, level: { select: { name: true } }, building: { select: { name: true } } },
        });
        if (!unit) throw new NotFoundException("Unit not found");
        return { kind: "unit", companyId: unit.companyId, buildingId: unit.buildingId, unitId: unit.id, code: unit.number, name: `${unit.number}, ${unit.level.name} — ${unit.building.name}` };
    }

    // A building of this company → 404 otherwise
    private async buildingPlace(companyCode: string, id: string): Promise<HistoryPlace> {
        const building = await this.prisma.building.findFirst({ where: { id, company: { code: companyCode } }, select: { id: true, code: true, name: true, companyId: true } });
        if (!building) throw new NotFoundException("Building not found");
        return { kind: "building", companyId: building.companyId, buildingId: building.id, unitId: null, code: building.code, name: building.name };
    }
}

// "IN_PROGRESS" → "In progress" (Excel only; the front end has its own badges)
export const statusLabel = (status: string) => status.charAt(0) + status.slice(1).toLowerCase().replace(/_/g, " ");
