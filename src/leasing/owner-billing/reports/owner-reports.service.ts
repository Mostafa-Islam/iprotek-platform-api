/**
 * File: src/leasing/owner-billing/reports/owner-reports.service.ts
 * Purpose: The 3 owner billing reports (Step 40, module "leasing") in the CORE ReportResult shape. No new formulas: the figures
 *          are those of the statements (owner-statement-math.ts) and of the commissions list:
 *          - owner-statement-summary: per owner and period — rent collected, what is taken off, net, paid to the owner, still to pay
 *          - management-fee-income: the fee (with its corrections) and extra works billed, per month and per agreement
 *          - commissions: commissions of the leases activated in the period, by status and payer
 *          Only issued invoices count (no drafts, cancelled, void). Scope through the agreement / the lease. Permissions:
 *          reports.view / .export on the routes AND owner-billing.view / .export here (403). An export writes ONE audit row.
 */
import { ForbiddenException, Injectable } from "@nestjs/common";
import { AuditService } from "../../../audit/audit.service.js";
import { AUDIT_ENTITY } from "../../../audit/audit.types.js";
import { actorCan, DataScopeService, type Actor } from "../../../auth/data-scope.js";
import { PrismaService } from "../../../prisma/prisma.service.js";
import type { ReportResult } from "../../../reports/report.types.js";
import { buildReportWorkbook } from "../../../reports/reports-xlsx.js";
import { SettingsService } from "../../../settings/settings.service.js";
import { COMMISSION_STATUS_LABEL, COMMISSION_STATUSES } from "../../commissions/commission-status.js";
import { commissionListWhere, commissionScope, PAYER_LABEL } from "../../commissions/commissions.service.js";
import { plain, toDateCol, toNum } from "../../leasing-scope.js";
import { fromCents, sumMoney, toCents } from "../../rent/money.js";
import { INVOICE_INCLUDE, invoiceScope, ownerInvoiceListWhere, toInvoiceRow } from "../owner-invoices.service.js";
import { ISSUED_STATUSES } from "../owner-invoice-status.js";
import { ownerStatement } from "../owner-statement-math.js";
import type { OwnerReportFilterDto, OwnerReportKey } from "./owner-reports.schema.js";

const TITLE: Record<OwnerReportKey, string> = { "owner-statement-summary": "Owner Statement Summary", "management-fee-income": "Management Fee Income", commissions: "Commissions" };

// Rows of a table (more → "first 1,000 of N")
const MAX_TABLE_ROWS = 1_000;

type Parts = Pick<ReportResult, "kpis" | "bars" | "tables">;

@Injectable()
export class OwnerReportsService {
    constructor(
        private readonly prisma: PrismaService,
        private readonly scopes: DataScopeService, // core: data scope
        private readonly settings: SettingsService, // core: time zone
        private readonly audit: AuditService, // core: EXPORT rows
    ) { }

    async formOptions(companyCode: string, userId: string) {
        const actor = await this.actor(userId, "owner-billing.view");
        const buildings = await this.prisma.building.findMany({
            where: { company: { code: companyCode }, ...(actor.scope.kind === "assigned" ? { id: { in: actor.scope.buildingIds } } : {}) },
            select: { id: true, code: true, name: true },
            orderBy: { code: "asc" },
        });
        return { buildings, statuses: COMMISSION_STATUSES.map((value) => ({ value, label: COMMISSION_STATUS_LABEL[value] })) };
    }

    async run(companyCode: string, userId: string, key: OwnerReportKey, filter: OwnerReportFilterDto): Promise<ReportResult> {
        return this.build(companyCode, await this.actor(userId, "owner-billing.view"), key, filter);
    }

    // The same report as an .xlsx; the export itself is audited
    async export(companyCode: string, userId: string, key: OwnerReportKey, filter: OwnerReportFilterDto) {
        const result = await this.build(companyCode, await this.actor(userId, "owner-billing.export"), key, filter);
        const buffer = await buildReportWorkbook(result);
        await this.audit.log(this.prisma, { action: "EXPORT", entityType: AUDIT_ENTITY.report, entityCode: key, summary: `Exported the ${TITLE[key]} report (${filter.from} to ${filter.to}) to Excel` });
        return { buffer, fileName: `${key}-report-${filter.from}-to-${filter.to}.xlsx` };
    }

    // ---------- Builders ----------

    private async build(companyCode: string, actor: Actor, key: OwnerReportKey, filter: OwnerReportFilterDto): Promise<ReportResult> {
        const timeZone = (await this.settings.getSetting(companyCode, "general")).timezone;
        const base = { key, title: TITLE[key], generatedAt: new Date().toISOString(), timeZone, filters: await this.filterLabels(companyCode, key, filter) };
        const builders: Record<OwnerReportKey, () => Promise<Parts>> = {
            "owner-statement-summary": () => this.summary(companyCode, actor, filter),
            "management-fee-income": () => this.income(companyCode, actor, filter),
            commissions: () => this.commissions(companyCode, actor, filter),
        };
        return { ...base, ...(await builders[key]()) };
    }

    // Issued invoices whose period ends in the dates, with their statement
    private async statements(companyCode: string, actor: Actor, filter: OwnerReportFilterDto) {
        const rows = await this.prisma.ownerInvoice.findMany({
            where: {
                AND: [
                    { company: { code: companyCode }, periodEnd: { gte: toDateCol(filter.from)!, lte: toDateCol(filter.to)! } },
                    invoiceScope(actor.scope),
                    ...ownerInvoiceListWhere({ status: ISSUED_STATUSES, buildingId: filter.buildingId }),
                ],
            },
            include: INVOICE_INCLUDE,
            orderBy: [{ ownerName: "asc" }, { periodEnd: "asc" }],
        });
        return rows.map((i) => {
            const row = toInvoiceRow(i);
            const s = ownerStatement({ rentCollected: i.rentCollected, rentCorrection: i.rentCorrection, lines: i.lines, payments: i.payments });
            return { ...row, ...s, remitted: row.remittance?.amount ?? 0, toRemit: row.remittance ? 0 : s.net };
        });
    }

    private async summary(companyCode: string, actor: Actor, filter: OwnerReportFilterDto): Promise<Parts> {
        const rows = await this.statements(companyCode, actor, filter);
        const sum = (pick: (r: (typeof rows)[number]) => number) => sumMoney(rows.map(pick));
        const perOwner = groupSum(rows, (r) => r.ownerName, (r) => r.net);
        return {
            kpis: [
                { label: "Rent collected", value: sum((r) => r.collected), type: "money", hint: "With the corrections of earlier periods", tone: "success" },
                { label: "Taken off", value: sum((r) => r.toDeduct), type: "money", hint: "Fee, extra works and commissions not paid apart" },
                { label: "Net to owners", value: sum((r) => r.net), type: "money", tone: "indigo" },
                { label: "Paid to owners", value: sum((r) => r.remitted), type: "money", hint: `${rows.filter((r) => r.remittance).length} of ${rows.length} period(s)`, tone: "success" },
                { label: "Still to pay", value: sum((r) => r.toRemit), type: "money", tone: sum((r) => r.toRemit) > 0 ? "warning" : "success" },
            ],
            bars: [{ title: "Net per owner", type: "money", items: perOwner }],
            tables: [
                {
                    title: "Statements",
                    columns: [
                        { key: "owner", label: "Owner" },
                        { key: "agreement", label: "Agreement" },
                        { key: "building", label: "Building" },
                        { key: "period", label: "Period" },
                        { key: "invoice", label: "Invoice", hrefKey: "href" },
                        { key: "collected", label: "Collected", type: "money" },
                        { key: "fee", label: "Fee", type: "money" },
                        { key: "extraWorks", label: "Extra works", type: "money" },
                        { key: "commissions", label: "Commissions", type: "money" },
                        { key: "paidByOwner", label: "Paid by owner", type: "money" },
                        { key: "net", label: "Net to owner", type: "money" },
                        { key: "remitted", label: "Paid to owner", type: "money" },
                    ],
                    rows: rows.slice(0, MAX_TABLE_ROWS).map((r) => ({
                        owner: r.ownerName,
                        agreement: r.agreementCode,
                        building: r.buildingName,
                        period: `${r.periodStart} to ${r.periodEnd}`,
                        invoice: r.code,
                        href: `/owner-statements/${r.id}`,
                        collected: r.collected,
                        fee: r.fee,
                        extraWorks: r.extraWorks,
                        commissions: r.commissions,
                        paidByOwner: r.paidByOwner,
                        net: r.net,
                        remitted: r.remittance ? r.remitted : null,
                    })),
                    totalRows: rows.length > MAX_TABLE_ROWS ? rows.length : undefined,
                },
            ],
        };
    }

    private async income(companyCode: string, actor: Actor, filter: OwnerReportFilterDto): Promise<Parts> {
        const rows = await this.statements(companyCode, actor, filter);
        const sum = (list: typeof rows, pick: (r: (typeof rows)[number]) => number) => sumMoney(list.map(pick));
        const perMonth = groupSum(rows, (r) => r.periodEnd.slice(0, 7), (r) => r.fee);
        // One line per agreement
        const agreements = new Map<string, typeof rows>();
        for (const r of rows) agreements.set(r.agreementCode, [...(agreements.get(r.agreementCode) ?? []), r]);
        return {
            kpis: [
                { label: "Management fees", value: sum(rows, (r) => r.fee), type: "money", hint: `${rows.length} issued invoice(s)`, tone: "success" },
                { label: "Extra works", value: sum(rows, (r) => r.extraWorks), type: "money" },
                { label: "Commissions billed", value: sum(rows, (r) => r.commissions), type: "money", hint: "Owner-paid — passed on to the agents", tone: "purple" },
                { label: "Invoiced", value: sum(rows, (r) => r.invoiceTotal), type: "money", tone: "indigo" },
                { label: "Not paid yet", value: sum(rows, (r) => r.balance), type: "money", tone: sum(rows, (r) => r.balance) > 0 ? "warning" : "success" },
            ],
            bars: [{ title: "Management fee per month", type: "money", items: perMonth }],
            tables: [
                {
                    title: "Per agreement",
                    columns: [
                        { key: "agreement", label: "Agreement", hrefKey: "href" },
                        { key: "owner", label: "Owner" },
                        { key: "building", label: "Building" },
                        { key: "invoices", label: "Invoices", type: "number" },
                        { key: "collected", label: "Rent collected", type: "money" },
                        { key: "fee", label: "Fee", type: "money" },
                        { key: "extraWorks", label: "Extra works", type: "money" },
                        { key: "total", label: "Invoiced", type: "money" },
                        { key: "balance", label: "Not paid yet", type: "money" },
                    ],
                    rows: [...agreements.entries()].map(([agreement, list]) => ({
                        agreement,
                        href: `/contracts/${list[0].agreementId}`,
                        owner: list[0].ownerName,
                        building: list[0].buildingName,
                        invoices: list.length,
                        collected: sum(list, (r) => r.collected),
                        fee: sum(list, (r) => r.fee),
                        extraWorks: sum(list, (r) => r.extraWorks),
                        total: sum(list, (r) => r.invoiceTotal),
                        balance: sum(list, (r) => r.balance),
                    })),
                },
            ],
        };
    }

    private async commissions(companyCode: string, actor: Actor, filter: OwnerReportFilterDto): Promise<Parts> {
        const rows = await this.prisma.commission.findMany({
            where: {
                AND: [
                    { company: { code: companyCode }, contract: { is: { activatedOn: { gte: toDateCol(filter.from)!, lte: toDateCol(filter.to)! } } } },
                    commissionScope(actor.scope),
                    ...commissionListWhere({ buildingId: filter.buildingId, status: filter.status ? [filter.status] : undefined }),
                ],
            },
            orderBy: { code: "asc" },
            include: { agentParty: { select: { name: true } }, invoice: { select: { code: true } }, contract: { select: { id: true, code: true, activatedOn: true, tenantParty: { select: { name: true } }, building: { select: { name: true } }, units: { select: { unit: { select: { number: true } } } } } } },
        });
        const of = (...statuses: string[]) => rows.filter((c) => statuses.includes(c.status));
        const amount = (list: typeof rows) => sumMoney(list.map((c) => c.amount));
        const valid = rows.filter((c) => c.status !== "CANCELLED");
        return {
            kpis: [
                { label: "Commissions", value: amount(valid), type: "money", hint: `${valid.length} lease(s) activated in the period` },
                { label: "Still to pay", value: amount(of("DUE", "APPROVED")), type: "money", hint: `${of("DUE").length} waiting for approval`, tone: "warning" },
                { label: "Paid to agents", value: amount(of("PAID")), type: "money", hint: `${of("PAID").length} commission(s)`, tone: "success" },
                { label: "Paid by owners", value: amount(valid.filter((c) => c.payer === "OWNER")), type: "money", hint: "Billed on their invoices", tone: "purple" },
            ],
            bars: [{ title: "Commission per agent", type: "money", items: groupSum(valid, (c) => c.agentParty.name, (c) => toNum(c.amount)!) }],
            tables: [
                {
                    title: "Commissions",
                    columns: [
                        { key: "code", label: "Commission" },
                        { key: "agent", label: "Agent" },
                        { key: "contract", label: "Lease", hrefKey: "href" },
                        { key: "tenant", label: "Tenant" },
                        { key: "unit", label: "Unit" },
                        { key: "building", label: "Building" },
                        { key: "activated", label: "Activated on" },
                        { key: "payer", label: "Paid by" },
                        { key: "amount", label: "Amount", type: "money" },
                        { key: "status", label: "Status" },
                        { key: "paidOn", label: "Paid on" },
                        { key: "invoice", label: "Owner invoice" },
                    ],
                    rows: rows.slice(0, MAX_TABLE_ROWS).map((c) => ({
                        code: c.code,
                        agent: c.agentParty.name,
                        contract: c.contract.code,
                        href: `/contracts/${c.contract.id}`,
                        tenant: c.contract.tenantParty?.name ?? null,
                        unit: c.contract.units.map((u) => u.unit.number).join(", "),
                        building: c.contract.building.name,
                        activated: plain(c.contract.activatedOn),
                        payer: PAYER_LABEL[c.payer],
                        amount: toNum(c.amount),
                        status: COMMISSION_STATUS_LABEL[c.status],
                        paidOn: plain(c.paidOn),
                        invoice: c.invoice?.code ?? null,
                    })),
                    totalRows: rows.length > MAX_TABLE_ROWS ? rows.length : undefined,
                },
            ],
        };
    }

    // ---------- Helpers ----------

    // The report needs the owner billing permission too
    private async actor(userId: string, permission: "owner-billing.view" | "owner-billing.export") {
        const actor = await this.scopes.actor(userId);
        if (!actorCan(actor, permission)) throw new ForbiddenException(permission === "owner-billing.export" ? "You can't export owner billing data" : "You can't see owner billing data");
        return actor;
    }

    // The filters as readable lines (print header, Excel)
    private async filterLabels(companyCode: string, key: OwnerReportKey, filter: OwnerReportFilterDto) {
        const lines = [{ label: key === "commissions" ? "Lease activated" : "Period ends", value: `${filter.from} to ${filter.to}` }];
        if (filter.buildingId) {
            const b = await this.prisma.building.findFirst({ where: { id: filter.buildingId, company: { code: companyCode } }, select: { code: true, name: true } });
            if (b) lines.push({ label: "Building", value: `${b.code} · ${b.name}` });
        }
        if (key === "commissions" && filter.status) lines.push({ label: "Status", value: COMMISSION_STATUS_LABEL[filter.status] });
        return lines;
    }
}

// Sums per label, in label order (whole dirhams)
function groupSum<T>(rows: T[], label: (r: T) => string, value: (r: T) => number) {
    const cents = new Map<string, number>();
    for (const r of rows) cents.set(label(r), (cents.get(label(r)) ?? 0) + toCents(value(r)));
    return [...cents.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([name, c]) => ({ label: name, value: fromCents(c) }));
}
