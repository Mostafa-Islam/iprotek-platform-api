/**
 * File: src/leasing/reports/leasing-reports.service.ts
 * Purpose: The 3 Leasing reports (Step 38c, module "leasing") in the CORE ReportResult shape (src/reports/report.types.ts) —
 *          the page, print and the Excel export (core reports-xlsx.ts) draw the same data. All numbers: leasing-report-math.ts
 *          (and THE expiry rule, lease-rules.ts expiryInfo):
 *          - occupancy: the units' leasing state TODAY (the units list's own rule) — vacancy = leasable units only, which is
 *            not the core occupancy; vacant units with their days vacant
 *          - lease-expiry: ACTIVE contracts whose (planned) end falls in the period, plus "ended — not renewed"
 *          - pipeline: enquiries created in the period — stages, sources, officers, lost reasons, conversion, rent vs asking
 *          Scope: the contract / enquiry / unit scope of the user (assigned = my buildings, own = mine).
 *          Permissions: the routes need reports.view / reports.export (like every report); this service also needs
 *          leasing.view / leasing.export (403) — the reports show tenants and rents.
 *          An export writes ONE EXPORT audit row (entityType "report", entityCode = the report key).
 */
import { ForbiddenException, Injectable } from "@nestjs/common";
import type { Prisma } from "../../generated/prisma/client.js";
import { AuditService } from "../../audit/audit.service.js";
import { AUDIT_ENTITY } from "../../audit/audit.types.js";
import { actorCan, DataScopeService, type Actor } from "../../auth/data-scope.js";
import { zonedDayRange } from "../../common/time-zone.js";
import { PrismaService } from "../../prisma/prisma.service.js";
import type { ReportCell, ReportResult } from "../../reports/report.types.js";
import { buildReportWorkbook } from "../../reports/reports-xlsx.js";
import { SettingsService } from "../../settings/settings.service.js";
import { expiryInfo, holdingEnd } from "../contracts/lease-rules.js";
import { contractScopeFilter, effectiveEndIn, enquiryScopeFilter, plain, toNum } from "../leasing-scope.js";
import { CONTRACT_STATUS_LABEL, ENQUIRY_STATUS_LABEL } from "../leasing-status.js";
import { LeasableUnitsService } from "../units/leasable-units.service.js";
import { countBy, daysVacant, occupancyFigures, occupancyPerBuilding, perMonth, pipelineBy, pipelineFigures, rentVsAsking, type EnquiryReportRow } from "./leasing-report-math.js";
import type { LeasingReportFilterDto, LeasingReportKey } from "./leasing-reports.schema.js";

const TITLE: Record<LeasingReportKey, string> = { occupancy: "Occupancy & Vacancy", "lease-expiry": "Leases Expiring", pipeline: "Leasing Pipeline" };
const SOURCE_LABEL: Record<string, string> = { WALK_IN: "Walk-in", PHONE: "Phone", WEBSITE: "Website", AGENT: "Agent / broker", REFERRAL: "Referral", OTHER: "Other" };
const STATE_LABEL: Record<string, string> = { LEASED: "Leased", UNDER_OFFER: "Under offer", VACANT: "Vacant", OFF_MARKET: "Off market" };
const EXPIRY_LABEL: Record<string, string> = { expiring: "Ending", ended: "Ended — not renewed", "renewal-signed": "Renewal signed", active: "Active" };
const KIND_LABEL: Record<string, string> = { TENANT_LEASE: "Lease", MANAGEMENT: "Management agreement" };

// Rows of a table (more → "first 1,000 of N")
const MAX_TABLE_ROWS = 1_000;

@Injectable()
export class LeasingReportsService {
    constructor(
        private readonly prisma: PrismaService,
        private readonly scopes: DataScopeService, // core: data scope
        private readonly settings: SettingsService, // core: time zone, today
        private readonly audit: AuditService, // core: EXPORT rows
        private readonly units: LeasableUnitsService, // same module: the units' leasing state (one rule)
    ) { }

    // The filter bar's lists: buildings in scope, leasing officers, sources
    async formOptions(companyCode: string, userId: string) {
        const actor = await this.actor(userId, "leasing.view");
        const buildings = await this.prisma.building.findMany({
            where: { company: { code: companyCode }, ...(actor.scope.kind === "assigned" ? { id: { in: actor.scope.buildingIds } } : {}) },
            select: { id: true, code: true, name: true },
            orderBy: { code: "asc" },
        });
        const officers = await this.prisma.user.findMany({
            where: { company: { code: companyCode }, role: { is: { permissions: { hasSome: ["*", "leasing.view"] } } } },
            select: { id: true, name: true },
            orderBy: { name: "asc" },
        });
        return { buildings, officers, sources: Object.entries(SOURCE_LABEL).map(([value, label]) => ({ value, label })) };
    }

    async run(companyCode: string, userId: string, key: LeasingReportKey, filter: LeasingReportFilterDto): Promise<ReportResult> {
        return this.build(companyCode, await this.actor(userId, "leasing.view"), key, filter);
    }

    // The same report as an .xlsx; the export itself is audited
    async export(companyCode: string, userId: string, key: LeasingReportKey, filter: LeasingReportFilterDto) {
        const result = await this.build(companyCode, await this.actor(userId, "leasing.export"), key, filter);
        const buffer = await buildReportWorkbook(result);
        await this.audit.log(this.prisma, {
            action: "EXPORT",
            entityType: AUDIT_ENTITY.report,
            entityCode: key,
            summary: `Exported the ${TITLE[key]} report${key === "occupancy" ? "" : ` (${filter.from} to ${filter.to})`} to Excel`,
        });
        const fileName = key === "occupancy" ? `${key}-report-${result.generatedAt.slice(0, 10)}.xlsx` : `${key}-report-${filter.from}-to-${filter.to}.xlsx`;
        return { buffer, fileName };
    }

    // ---------- Builders ----------

    private async build(companyCode: string, actor: Actor, key: LeasingReportKey, filter: LeasingReportFilterDto): Promise<ReportResult> {
        const tz = (await this.settings.getSetting(companyCode, "general")).timezone;
        const today = plain(await this.settings.companyToday(companyCode))!;
        const base = { key, title: TITLE[key], generatedAt: new Date().toISOString(), timeZone: tz, filters: await this.filterLabels(companyCode, key, filter) };
        if (key === "occupancy") return { ...base, ...(await this.occupancy(companyCode, actor, filter, today)) };
        if (key === "lease-expiry") return { ...base, ...(await this.leaseExpiry(companyCode, actor, filter, today)) };
        return { ...base, ...(await this.pipeline(companyCode, actor, filter, tz)) };
    }

    // Occupancy & vacancy today (the dates are not used)
    private async occupancy(companyCode: string, actor: Actor, filter: LeasingReportFilterDto, today: string): Promise<Pick<ReportResult, "kpis" | "bars" | "tables">> {
        const units = await this.units.findAll(companyCode, actor.userId, { buildingId: filter.buildingId });
        const math = units.map((u) => ({ state: u.state, buildingName: u.buildingName, askingRent: u.askingRent }));
        const total = occupancyFigures(math);
        const perBuilding = occupancyPerBuilding(math);

        // The last lease end of each vacant unit (days vacant)
        const vacant = units.filter((u) => u.state === "VACANT");
        const ended = vacant.length
            ? await this.prisma.contractUnit.findMany({
                  where: { unitId: { in: vacant.map((u) => u.id) }, contract: { is: { kind: "TENANT_LEASE", status: { in: ["TERMINATED", "EXPIRED", "RENEWED"] } } } },
                  select: { unitId: true, contract: { select: { endDate: true, endedOn: true } } },
              })
            : [];
        const lastEnd = new Map<string, string>();
        for (const e of ended) {
            const end = plain(e.contract.endedOn ?? e.contract.endDate)!;
            if (!lastEnd.has(e.unitId) || lastEnd.get(e.unitId)! < end) lastEnd.set(e.unitId, end);
        }
        // Longest vacant first; never leased (no days) at the end
        const vacantRows = vacant
            .map((u) => ({ u, days: daysVacant(lastEnd.get(u.id) ?? null, today) }))
            .sort((a, b) => (b.days ?? -1) - (a.days ?? -1));

        return {
            kpis: [
                { label: "Leasable units", value: total.leasable, type: "number", hint: `${total.offMarket} off the market (not counted)` },
                { label: "Leased", value: total.leased, type: "number", tone: "success" },
                { label: "Under offer", value: total.underOffer, type: "number", hint: "Submitted offers / leases being prepared", tone: "warning" },
                { label: "Vacant", value: total.vacant, type: "number", tone: total.vacant ? "danger" : "success" },
                { label: "Vacancy rate", value: total.vacancyRate, type: "percent", hint: "Vacant ÷ leasable units — not the residents' occupancy", tone: "indigo" },
                { label: "Average asking rent (vacant)", value: total.avgAskingVacant, type: "money", hint: "Per month", tone: "purple" },
            ],
            bars: [
                { title: "Vacancy rate per building", type: "percent", items: perBuilding.filter((b) => b.vacancyRate !== null).map((b) => ({ label: b.building, value: b.vacancyRate! })) },
                {
                    title: "Units by leasing state",
                    items: Object.entries({ LEASED: total.leased, UNDER_OFFER: total.underOffer, VACANT: total.vacant, OFF_MARKET: total.offMarket }).map(([s, value]) => ({ label: STATE_LABEL[s], value })),
                },
            ],
            tables: [
                {
                    title: "Per building",
                    columns: [
                        { key: "building", label: "Building" },
                        { key: "leasable", label: "Leasable", type: "number" },
                        { key: "leased", label: "Leased", type: "number" },
                        { key: "underOffer", label: "Under offer", type: "number" },
                        { key: "vacant", label: "Vacant", type: "number" },
                        { key: "offMarket", label: "Off market", type: "number" },
                        { key: "vacancyRate", label: "Vacancy rate", type: "percent" },
                    ],
                    rows: perBuilding.map((b) => ({ building: b.building, leasable: b.leasable, leased: b.leased, underOffer: b.underOffer, vacant: b.vacant, offMarket: b.offMarket, vacancyRate: b.vacancyRate })),
                },
                {
                    title: "Vacant units",
                    description: "Longest vacant first — days since the last lease ended (empty = never leased in the system)",
                    columns: [
                        { key: "unit", label: "Unit", hrefKey: "href" },
                        { key: "building", label: "Building" },
                        { key: "type", label: "Type" },
                        { key: "area", label: "Area (m²)", type: "number" },
                        { key: "askingRent", label: "Asking rent", type: "money" },
                        { key: "lastEnd", label: "Last lease ended" },
                        { key: "daysVacant", label: "Days vacant", type: "number" },
                    ],
                    rows: vacantRows.slice(0, MAX_TABLE_ROWS).map(({ u, days }) => ({
                        unit: u.number,
                        href: `/locations/units/${u.id}`,
                        building: u.buildingName,
                        type: u.type,
                        area: u.areaSqm,
                        askingRent: u.askingRent,
                        lastEnd: lastEnd.get(u.id) ?? null,
                        daysVacant: days,
                    })),
                    totalRows: vacantRows.length > MAX_TABLE_ROWS ? vacantRows.length : undefined,
                },
            ],
        };
    }

    // Leases (and agreements) whose (planned) end is in the period, plus the ended ones not renewed
    private async leaseExpiry(companyCode: string, actor: Actor, filter: LeasingReportFilterDto, today: string): Promise<Pick<ReportResult, "kpis" | "bars" | "tables">> {
        const day = (iso: string) => new Date(`${iso}T00:00:00.000Z`);
        const where: Prisma.ContractWhereInput = {
            AND: [
                { company: { code: companyCode }, status: "ACTIVE" },
                contractScopeFilter(actor.scope),
                filter.buildingId ? { buildingId: filter.buildingId } : {},
                filter.kind ? { kind: filter.kind } : {},
                { OR: [effectiveEndIn({ gte: day(filter.from), lte: day(filter.to) }), effectiveEndIn({ lt: day(today) })] },
            ],
        };
        const rows = await this.prisma.contract.findMany({
            where,
            orderBy: [{ endDate: "asc" }, { code: "asc" }],
            select: {
                id: true,
                code: true,
                kind: true,
                status: true,
                startDate: true,
                endDate: true,
                plannedEndDate: true,
                monthlyRent: true,
                feeType: true,
                feeValue: true,
                tenantParty: { select: { name: true } },
                ownerParty: { select: { name: true } },
                building: { select: { name: true } },
                units: { select: { unit: { select: { number: true } } } },
                renewal: { select: { code: true, status: true } },
            },
        });
        const items = rows.map((c) => {
            const end = holdingEnd({ endDate: plain(c.endDate)!, plannedEndDate: plain(c.plannedEndDate) });
            const expiry = expiryInfo({ status: c.status, startDate: plain(c.startDate)!, endDate: plain(c.endDate)!, plannedEndDate: plain(c.plannedEndDate), renewalStatus: c.renewal?.status ?? null }, today);
            return { c, end, expiry };
        });
        const ending = items.filter((i) => i.expiry.state !== "ended");
        const ended = items.filter((i) => i.expiry.state === "ended");
        const renewed = items.filter((i) => i.expiry.state === "renewal-signed");
        const rentAtStake = items.filter((i) => i.c.kind === "TENANT_LEASE" && i.expiry.state !== "renewal-signed").reduce((a, i) => a + (toNum(i.c.monthlyRent) ?? 0), 0);

        return {
            kpis: [
                { label: "Ending in the period", value: ending.length, type: "number" },
                { label: "Within 30 days", value: items.filter((i) => i.expiry.band === 30).length, type: "number", tone: "danger" },
                { label: "Ended — not renewed", value: ended.length, type: "number", hint: "Still active after the end date", tone: ended.length ? "danger" : "success" },
                { label: "Renewals signed", value: renewed.length, type: "number", tone: "success" },
                { label: "Monthly rent at stake", value: Math.round(rentAtStake * 100) / 100, type: "money", hint: "Leases without a signed renewal", tone: "warning" },
            ],
            bars: [
                { title: "Ending per month", items: perMonth(ending.map((i) => i.end)) },
                { title: "By state", items: countBy(items, (i) => EXPIRY_LABEL[i.expiry.state] ?? i.expiry.state) },
            ],
            tables: [
                {
                    title: "Contracts",
                    description: "Ended ones first, then by end date",
                    columns: [
                        { key: "code", label: "Contract", hrefKey: "href" },
                        { key: "kind", label: "Kind" },
                        { key: "place", label: "Unit(s)" },
                        { key: "building", label: "Building" },
                        { key: "party", label: "Tenant / owner" },
                        { key: "end", label: "Ends" },
                        { key: "daysLeft", label: "Days left", type: "number" },
                        { key: "amount", label: "Rent / fee" },
                        { key: "renewal", label: "Renewal" },
                    ],
                    rows: [...ended, ...ending].slice(0, MAX_TABLE_ROWS).map(({ c, end, expiry }) => ({
                        code: c.code,
                        href: `/contracts/${c.id}`,
                        kind: KIND_LABEL[c.kind],
                        place: c.units.length ? c.units.map((u) => u.unit.number).join(", ") : "Whole building",
                        building: c.building.name,
                        party: c.tenantParty?.name ?? c.ownerParty.name,
                        end,
                        daysLeft: expiry.daysLeft,
                        amount: amountText(c),
                        renewal: c.renewal ? `${c.renewal.code} · ${CONTRACT_STATUS_LABEL[c.renewal.status]}` : null,
                    })),
                    totalRows: items.length > MAX_TABLE_ROWS ? items.length : undefined,
                },
            ],
        };
    }

    // Enquiries created in the period (company time zone)
    private async pipeline(companyCode: string, actor: Actor, filter: LeasingReportFilterDto, tz: string): Promise<Pick<ReportResult, "kpis" | "bars" | "tables">> {
        const where: Prisma.LeaseEnquiryWhereInput = {
            AND: [
                { company: { code: companyCode }, createdAt: zonedDayRange(filter.from, filter.to, tz) },
                enquiryScopeFilter(actor.scope),
                filter.buildingId ? { buildingId: filter.buildingId } : {},
                filter.source ? { source: filter.source } : {},
                filter.officerId ? { assignedToId: filter.officerId } : {},
            ],
        };
        const enquiries = await this.prisma.leaseEnquiry.findMany({
            where,
            select: { id: true, status: true, source: true, createdAt: true, closedAt: true, assignedToName: true, lostReason: true, _count: { select: { viewings: true, offers: true } } },
        });
        const offers = enquiries.length
            ? await this.prisma.leaseOffer.findMany({ where: { enquiryId: { in: enquiries.map((e) => e.id) } }, select: { status: true, monthlyRent: true, askingRent: true } })
            : [];
        const math: EnquiryReportRow[] = enquiries.map((e) => ({
            status: e.status,
            source: SOURCE_LABEL[e.source] ?? e.source,
            createdAt: e.createdAt,
            closedAt: e.closedAt,
            officer: e.assignedToName,
            lostReason: e.lostReason,
            viewings: e._count.viewings,
            offers: e._count.offers,
        }));
        const total = pipelineFigures(math);
        const decided = (statuses: string[]) => offers.filter((o) => statuses.includes(o.status)).length;
        const accepted = offers.filter((o) => o.status === "ACCEPTED" || o.status === "CONTRACTED");
        const vsAsking = rentVsAsking(accepted.map((o) => ({ monthlyRent: toNum(o.monthlyRent)!, askingRent: toNum(o.askingRent) })));
        const columns = (first: string) => [
            { key: "label", label: first },
            { key: "enquiries", label: "Enquiries", type: "number" as const },
            { key: "viewings", label: "Viewings", type: "number" as const },
            { key: "offers", label: "Offers", type: "number" as const },
            { key: "won", label: "Won", type: "number" as const },
            { key: "lost", label: "Lost", type: "number" as const },
            { key: "conversion", label: "Conversion", type: "percent" as const },
        ];
        const tableRows = (rows: ReturnType<typeof pipelineBy>): Record<string, ReportCell>[] => rows.map((r) => ({ ...r }));

        return {
            kpis: [
                { label: "Enquiries", value: total.total, type: "number", hint: `${total.open} still open` },
                { label: "Won", value: total.won, type: "number", tone: "success" },
                { label: "Lost", value: total.lost, type: "number", tone: total.lost ? "danger" : "success" },
                { label: "Conversion", value: total.conversion, type: "percent", hint: "Won ÷ (won + lost)", tone: "indigo" },
                { label: "Days to a contract", value: total.avgDaysToWin, type: "number", hint: "Average, enquiry → won", tone: "teal" },
                { label: "Offers approved", value: decided(["APPROVED", "ACCEPTED", "CONTRACTED"]), type: "number", hint: `${decided(["REJECTED"])} rejected` },
                { label: "Rent vs asking", value: vsAsking, type: "percent", hint: "Accepted offers (negative = below asking)", tone: "purple" },
            ],
            bars: [
                { title: "By stage", items: countBy(math, (r) => ENQUIRY_STATUS_LABEL[r.status as keyof typeof ENQUIRY_STATUS_LABEL] ?? r.status) },
                { title: "By source", items: countBy(math, (r) => r.source) },
                { title: "Why enquiries were lost", items: countBy(math.filter((r) => r.status === "LOST"), (r) => r.lostReason ?? "No reason").slice(0, 5) },
            ],
            tables: [
                { title: "Per source", columns: columns("Source"), rows: tableRows(pipelineBy(math, (r) => r.source)) },
                { title: "Per leasing officer", columns: columns("Officer"), rows: tableRows(pipelineBy(math, (r) => r.officer ?? "Not assigned")) },
            ],
        };
    }

    // ---------- Helpers ----------

    // The report needs the module's own permission too (tenants, rents)
    private async actor(userId: string, permission: "leasing.view" | "leasing.export") {
        const actor = await this.scopes.actor(userId);
        if (!actorCan(actor, permission)) throw new ForbiddenException(permission === "leasing.export" ? "You can't export leasing data" : "You can't see leasing data");
        return actor;
    }

    // The filters as readable lines (print header, Excel)
    private async filterLabels(companyCode: string, key: LeasingReportKey, filter: LeasingReportFilterDto) {
        const lines: { label: string; value: string }[] = [];
        if (key === "occupancy") lines.push({ label: "As of", value: "Today" });
        else lines.push({ label: key === "pipeline" ? "Enquiries created" : "Ending", value: `${filter.from} to ${filter.to}` });
        if (filter.buildingId) {
            const b = await this.prisma.building.findFirst({ where: { id: filter.buildingId, company: { code: companyCode } }, select: { code: true, name: true } });
            if (b) lines.push({ label: "Building", value: `${b.code} · ${b.name}` });
        }
        if (key === "lease-expiry" && filter.kind) lines.push({ label: "Kind", value: KIND_LABEL[filter.kind] });
        if (key === "pipeline" && filter.source) lines.push({ label: "Source", value: SOURCE_LABEL[filter.source] });
        if (key === "pipeline" && filter.officerId) {
            const u = await this.prisma.user.findFirst({ where: { id: filter.officerId, company: { code: companyCode } }, select: { name: true } });
            if (u) lines.push({ label: "Officer", value: u.name });
        }
        return lines;
    }
}

// "QAR 9,000.00 / month" (lease) or "8% of rent" / "QAR 2,000.00 / period" (agreement) — as text for the table
function amountText(c: { kind: string; monthlyRent: { toString(): string } | null; feeType: string | null; feeValue: { toString(): string } | null }): string {
    const money = (v: { toString(): string }) => `QAR ${Number(v.toString()).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    if (c.kind === "TENANT_LEASE") return c.monthlyRent === null ? "—" : `${money(c.monthlyRent)} / month`;
    if (c.feeValue === null) return "—";
    return c.feeType === "PERCENT" ? `${Number(c.feeValue.toString())}% of rent` : `${money(c.feeValue)} / period`;
}
