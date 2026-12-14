/**
 * File: src/leasing/rent/reports/rent-reports.service.ts
 * Purpose: The 4 rent reports (Step 39, module "leasing") in the CORE ReportResult shape — the page, print and the Excel
 *          export draw the same data. Numbers: rent-report-math.ts + THE rules (arrears-rules.ts, deposit-rules.ts):
 *          - rent-collection: billed (installments due in the period) / collected (payments received in it) / outstanding,
 *            per month and per building
 *          - arrears-aging: overdue balances TODAY per lease and bucket (= /rent?view=overdue)
 *          - cheque-register: cheques dated in the period, by status
 *          - deposits-held: deposits held TODAY, agreed vs held, to refund
 *          Scope through the lease / offer. Permissions: reports.view / .export on the routes AND rent.view / .export here (403).
 *          An export writes ONE EXPORT audit row (entityType "report").
 */
import { ForbiddenException, Injectable } from "@nestjs/common";
import type { Prisma } from "../../../generated/prisma/client.js";
import { AuditService } from "../../../audit/audit.service.js";
import { AUDIT_ENTITY } from "../../../audit/audit.types.js";
import { actorCan, DataScopeService, type Actor } from "../../../auth/data-scope.js";
import { PrismaService } from "../../../prisma/prisma.service.js";
import type { ReportResult } from "../../../reports/report.types.js";
import { buildReportWorkbook } from "../../../reports/reports-xlsx.js";
import { SettingsService } from "../../../settings/settings.service.js";
import { CHEQUE_STATUS_LABEL, CHEQUE_STATUSES } from "../../cheques/cheque-status.js";
import { depositState, topUpDue } from "../../deposits/deposit-rules.js";
import { plain, toDateCol, toNum } from "../../leasing-scope.js";
import { AGING_BUCKETS, AGING_LABEL, arrearsInfo, balanceOf } from "../arrears-rules.js";
import { sumMoney } from "../money.js";
import { chequeScope, depositListWhere, depositScope, installmentListWhere, installmentScope, paymentScope } from "../rent-scope.js";
import { agingByLease, collectionBy, collectionTotals, type OverdueRow } from "./rent-report-math.js";
import type { RentReportFilterDto, RentReportKey } from "./rent-reports.schema.js";

const TITLE: Record<RentReportKey, string> = { "rent-collection": "Rent Collection", "arrears-aging": "Arrears Aging", "cheque-register": "Cheque Register", "deposits-held": "Deposits Held" };
// Reports about today: the dates are not used
const AS_OF_TODAY: RentReportKey[] = ["arrears-aging", "deposits-held"];

// Rows of a table (more → "first 1,000 of N")
const MAX_TABLE_ROWS = 1_000;

const LEASE = { id: true, code: true, tenantParty: { select: { name: true } }, units: { select: { unit: { select: { number: true } } } }, building: { select: { name: true } } } satisfies Prisma.ContractSelect;
type Lease = Prisma.ContractGetPayload<{ select: typeof LEASE }>;
const unitText = (c: Lease) => c.units.map((u) => u.unit.number).join(", ");

type Parts = Pick<ReportResult, "kpis" | "bars" | "tables">;

@Injectable()
export class RentReportsService {
    constructor(
        private readonly prisma: PrismaService,
        private readonly scopes: DataScopeService, // core: data scope
        private readonly settings: SettingsService, // core: time zone, today, grace days
        private readonly audit: AuditService, // core: EXPORT rows
    ) { }

    async formOptions(companyCode: string, userId: string) {
        const actor = await this.actor(userId, "rent.view");
        const buildings = await this.prisma.building.findMany({
            where: { company: { code: companyCode }, ...(actor.scope.kind === "assigned" ? { id: { in: actor.scope.buildingIds } } : {}) },
            select: { id: true, code: true, name: true },
            orderBy: { code: "asc" },
        });
        return { buildings, statuses: CHEQUE_STATUSES.map((value) => ({ value, label: CHEQUE_STATUS_LABEL[value] })) };
    }

    async run(companyCode: string, userId: string, key: RentReportKey, filter: RentReportFilterDto): Promise<ReportResult> {
        return this.build(companyCode, await this.actor(userId, "rent.view"), key, filter);
    }

    // The same report as an .xlsx; the export itself is audited
    async export(companyCode: string, userId: string, key: RentReportKey, filter: RentReportFilterDto) {
        const result = await this.build(companyCode, await this.actor(userId, "rent.export"), key, filter);
        const buffer = await buildReportWorkbook(result);
        const today = AS_OF_TODAY.includes(key);
        await this.audit.log(this.prisma, {
            action: "EXPORT",
            entityType: AUDIT_ENTITY.report,
            entityCode: key,
            summary: `Exported the ${TITLE[key]} report${today ? "" : ` (${filter.from} to ${filter.to})`} to Excel`,
        });
        return { buffer, fileName: today ? `${key}-report-${result.generatedAt.slice(0, 10)}.xlsx` : `${key}-report-${filter.from}-to-${filter.to}.xlsx` };
    }

    // ---------- Builders ----------

    private async build(companyCode: string, actor: Actor, key: RentReportKey, filter: RentReportFilterDto): Promise<ReportResult> {
        const timeZone = (await this.settings.getSetting(companyCode, "general")).timezone;
        const base = { key, title: TITLE[key], generatedAt: new Date().toISOString(), timeZone, filters: await this.filterLabels(companyCode, key, filter) };
        const builders: Record<RentReportKey, () => Promise<Parts>> = {
            "rent-collection": () => this.collection(companyCode, actor, filter),
            "arrears-aging": () => this.aging(companyCode, actor, filter),
            "cheque-register": () => this.cheques(companyCode, actor, filter),
            "deposits-held": () => this.deposits(companyCode, actor, filter),
        };
        return { ...base, ...(await builders[key]()) };
    }

    private async collection(companyCode: string, actor: Actor, filter: RentReportFilterDto): Promise<Parts> {
        const range = { gte: toDateCol(filter.from)!, lte: toDateCol(filter.to)! };
        const building = filter.buildingId ? { contract: { is: { buildingId: filter.buildingId } } } : {};
        const contract = { select: { building: { select: { name: true } } } } as const;
        const [installments, payments] = await Promise.all([
            this.prisma.rentInstallment.findMany({
                where: { AND: [{ company: { code: companyCode }, dueDate: range }, installmentScope(actor.scope), building] },
                select: { dueDate: true, amount: true, paidAmount: true, waivedAmount: true, status: true, contract },
            }),
            this.prisma.rentPayment.findMany({
                where: { AND: [{ company: { code: companyCode }, receivedOn: range, status: "ACTIVE" }, paymentScope(actor.scope), building] },
                select: { receivedOn: true, amount: true, method: true, contract },
            }),
        ]);
        const billed = installments.map((i) => ({ ...i, dueDate: plain(i.dueDate)!, building: i.contract.building.name }));
        const collected = payments.map((p) => ({ ...p, receivedOn: plain(p.receivedOn)!, building: p.contract.building.name }));
        const perMonth = collectionBy(billed, collected, (r) => r.date.slice(0, 7));
        const perBuilding = collectionBy(billed, collected, (r) => r.building);
        const total = collectionTotals(perMonth);
        const columns = (first: string) => [
            { key: "label", label: first },
            { key: "billed", label: "Billed", type: "money" as const },
            { key: "collected", label: "Collected", type: "money" as const },
            { key: "fromDeposits", label: "From deposits", type: "money" as const },
            { key: "outstanding", label: "Outstanding", type: "money" as const },
        ];
        return {
            kpis: [
                { label: "Billed", value: total.billed, type: "money", hint: "Installments due in the period" },
                { label: "Collected", value: total.collected, type: "money", hint: "Payments received in the period — for any month", tone: "success" },
                { label: "Outstanding", value: total.outstanding, type: "money", hint: "Still open on what was billed", tone: total.outstanding > 0 ? "danger" : "success" },
                { label: "Paid share", value: total.rate, type: "percent", hint: "Of the rent billed in the period", tone: "indigo" },
                { label: "Taken from deposits", value: total.fromDeposits, type: "money", hint: "Not new money", tone: "purple" },
            ],
            bars: [
                { title: "Billed per month", type: "money", items: perMonth.map((l) => ({ label: l.label, value: l.billed })) },
                { title: "Collected per month", type: "money", items: perMonth.map((l) => ({ label: l.label, value: l.collected })) },
            ],
            tables: [
                { title: "Per month", columns: columns("Month"), rows: perMonth.map((l) => ({ ...l })) },
                { title: "Per building", columns: columns("Building"), rows: perBuilding.map((l) => ({ ...l })) },
            ],
        };
    }

    private async aging(companyCode: string, actor: Actor, filter: RentReportFilterDto): Promise<Parts> {
        const today = await this.today(companyCode);
        const { graceDays } = await this.settings.getSetting(companyCode, "rent");
        const rows = await this.prisma.rentInstallment.findMany({
            where: { AND: [{ company: { code: companyCode } }, installmentScope(actor.scope), ...installmentListWhere({ view: "overdue", buildingId: filter.buildingId }, today, graceDays)] },
            select: { dueDate: true, amount: true, paidAmount: true, waivedAmount: true, status: true, contract: { select: LEASE } },
        });
        const overdue: OverdueRow[] = rows.map((i) => {
            const info = arrearsInfo({ status: i.status, dueDate: plain(i.dueDate)! }, today, graceDays);
            return { contractId: i.contract.id, contract: i.contract.code, tenant: i.contract.tenantParty?.name ?? "", unit: unitText(i.contract), building: i.contract.building.name, balance: balanceOf(i), daysLate: info.daysLate, bucket: info.bucket ?? "0-30" };
        });
        const lines = agingByLease(overdue);
        const perBucket = AGING_BUCKETS.map((b) => ({ label: AGING_LABEL[b], value: sumMoney(lines.map((l) => l[b])) }));
        return {
            kpis: [
                { label: "Overdue rent", value: sumMoney(lines.map((l) => l.total)), type: "money", hint: `After ${graceDays} grace day(s)`, tone: lines.length ? "danger" : "success" },
                { label: "Tenants behind", value: lines.length, type: "number", hint: `${overdue.length} installment(s)` },
                { label: "Over 90 days", value: perBucket[3].value, type: "money", tone: perBucket[3].value > 0 ? "danger" : "success" },
            ],
            bars: [{ title: "Overdue by age", type: "money", items: perBucket }],
            tables: [
                {
                    title: "Per lease",
                    description: "Biggest debt first — days since the due date",
                    columns: [
                        { key: "contract", label: "Lease", hrefKey: "href" },
                        { key: "tenant", label: "Tenant" },
                        { key: "unit", label: "Unit" },
                        { key: "building", label: "Building" },
                        ...AGING_BUCKETS.map((b) => ({ key: b, label: AGING_LABEL[b], type: "money" as const })),
                        { key: "total", label: "Total", type: "money" },
                        { key: "oldestDays", label: "Oldest (days)", type: "number" },
                    ],
                    rows: lines.slice(0, MAX_TABLE_ROWS).map(({ contractId, ...l }) => ({ ...l, href: `/contracts/${contractId}?tab=schedule` })),
                    totalRows: lines.length > MAX_TABLE_ROWS ? lines.length : undefined,
                },
            ],
        };
    }

    private async cheques(companyCode: string, actor: Actor, filter: RentReportFilterDto): Promise<Parts> {
        const rows = await this.prisma.rentCheque.findMany({
            where: {
                AND: [
                    { company: { code: companyCode }, chequeDate: { gte: toDateCol(filter.from)!, lte: toDateCol(filter.to)! } },
                    chequeScope(actor.scope),
                    filter.buildingId ? { contract: { is: { buildingId: filter.buildingId } } } : {},
                    filter.status ? { status: filter.status } : {},
                ],
            },
            orderBy: [{ chequeDate: "asc" }, { chequeNumber: "asc" }],
            select: { chequeNumber: true, bankName: true, drawerName: true, amount: true, chequeDate: true, status: true, installmentNumber: true, bounceReason: true, bankCharge: true, contract: { select: LEASE } },
        });
        const of = (status: (typeof CHEQUE_STATUSES)[number]) => rows.filter((c) => c.status === status);
        const amount = (list: typeof rows) => sumMoney(list.map((c) => c.amount));
        return {
            kpis: [
                { label: "Cheques", value: rows.length, type: "number", hint: "Cheque date in the period" },
                { label: "In hand", value: amount(of("RECEIVED")), type: "money", hint: `${of("RECEIVED").length} cheque(s)` },
                { label: "At the bank", value: amount(of("DEPOSITED")), type: "money", hint: `${of("DEPOSITED").length} cheque(s)`, tone: "indigo" },
                { label: "Cleared", value: amount(of("CLEARED")), type: "money", hint: `${of("CLEARED").length} cheque(s)`, tone: "success" },
                { label: "Bounced", value: amount([...of("BOUNCED"), ...of("REPLACED")]), type: "money", hint: `${of("BOUNCED").length + of("REPLACED").length} cheque(s), ${of("REPLACED").length} replaced`, tone: "danger" },
                { label: "Bank charges", value: sumMoney(rows.map((c) => c.bankCharge)), type: "money", hint: "Recorded only — not billed to tenants" },
            ],
            bars: [{ title: "Cheques by status", items: CHEQUE_STATUSES.map((s) => ({ label: CHEQUE_STATUS_LABEL[s], value: of(s).length })).filter((b) => b.value > 0) }],
            tables: [
                {
                    title: "Cheques",
                    columns: [
                        { key: "chequeDate", label: "Cheque date" },
                        { key: "number", label: "Cheque no." },
                        { key: "bank", label: "Bank" },
                        { key: "drawer", label: "Drawer" },
                        { key: "amount", label: "Amount", type: "money" },
                        { key: "status", label: "Status" },
                        { key: "contract", label: "Lease", hrefKey: "href" },
                        { key: "tenant", label: "Tenant" },
                        { key: "unit", label: "Unit" },
                        { key: "installment", label: "Installment", type: "number" },
                        { key: "bounced", label: "Bounce reason" },
                    ],
                    rows: rows.slice(0, MAX_TABLE_ROWS).map((c) => ({
                        chequeDate: plain(c.chequeDate),
                        number: c.chequeNumber,
                        bank: c.bankName,
                        drawer: c.drawerName,
                        amount: toNum(c.amount),
                        status: CHEQUE_STATUS_LABEL[c.status],
                        contract: c.contract.code,
                        href: `/contracts/${c.contract.id}?tab=cheques`,
                        tenant: c.contract.tenantParty?.name ?? null,
                        unit: unitText(c.contract),
                        installment: c.installmentNumber,
                        bounced: c.bounceReason,
                    })),
                    totalRows: rows.length > MAX_TABLE_ROWS ? rows.length : undefined,
                },
            ],
        };
    }

    private async deposits(companyCode: string, actor: Actor, filter: RentReportFilterDto): Promise<Parts> {
        const rows = await this.prisma.deposit.findMany({
            where: { AND: [{ company: { code: companyCode } }, depositScope(actor.scope), ...depositListWhere({ view: "held", buildingId: filter.buildingId })] },
            orderBy: { createdAt: "asc" },
            include: {
                contract: { select: { ...LEASE, status: true, depositAmount: true, endDate: true } },
                offer: { select: { id: true, code: true, status: true, unit: { select: { number: true } }, building: { select: { name: true } }, enquiry: { select: { prospectName: true } } } },
            },
        });
        const items = rows.map((d) => {
            const held = toNum(d.heldAmount)!;
            const state = depositState({ status: d.status, heldAmount: held, contractStatus: d.contract?.status, offerStatus: d.offer?.status });
            const agreed = toNum(d.contract?.depositAmount);
            return { d, held, state, agreed, topUp: d.contract && state === "held" ? topUpDue(agreed, held) : 0 };
        });
        const total = (list: typeof items) => sumMoney(list.map((i) => i.held));
        const toRefund = items.filter((i) => i.state === "to-refund");
        const perBuilding = new Map<string, number[]>();
        for (const i of items) {
            const name = i.d.contract?.building.name ?? i.d.offer!.building.name;
            perBuilding.set(name, [...(perBuilding.get(name) ?? []), i.held]);
        }
        return {
            kpis: [
                { label: "Held", value: total(items), type: "money", hint: `${items.length} deposit(s)` },
                { label: "Security deposits", value: total(items.filter((i) => i.d.kind === "SECURITY")), type: "money", tone: "indigo" },
                { label: "Booking deposits", value: total(items.filter((i) => i.d.kind === "BOOKING")), type: "money", tone: "purple" },
                { label: "To refund", value: total(toRefund), type: "money", hint: `${toRefund.length} — the lease ended or the offer is off`, tone: toRefund.length ? "warning" : "success" },
                { label: "Top-up due", value: sumMoney(items.map((i) => i.topUp)), type: "money", hint: "Agreed deposit − held", tone: "warning" },
            ],
            bars: [{ title: "Held per building", type: "money", items: [...perBuilding.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([label, v]) => ({ label, value: sumMoney(v) })) }],
            tables: [
                {
                    title: "Deposits",
                    columns: [
                        { key: "code", label: "Lease / offer", hrefKey: "href" },
                        { key: "kind", label: "Kind" },
                        { key: "party", label: "Tenant / prospect" },
                        { key: "unit", label: "Unit" },
                        { key: "building", label: "Building" },
                        { key: "agreed", label: "Agreed", type: "money" },
                        { key: "held", label: "Held", type: "money" },
                        { key: "topUp", label: "Top-up due", type: "money" },
                        { key: "state", label: "State" },
                    ],
                    rows: items.slice(0, MAX_TABLE_ROWS).map(({ d, held, state, agreed, topUp }) => ({
                        code: d.contract?.code ?? d.offer!.code,
                        href: d.contract ? `/contracts/${d.contract.id}` : `/leasing/offers/${d.offer!.id}`,
                        kind: d.kind === "BOOKING" ? "Booking" : "Security",
                        party: d.contract ? (d.contract.tenantParty?.name ?? null) : d.offer!.enquiry.prospectName,
                        unit: d.contract ? unitText(d.contract) : d.offer!.unit.number,
                        building: d.contract?.building.name ?? d.offer!.building.name,
                        agreed,
                        held,
                        topUp: topUp || null,
                        state: state === "to-refund" ? "To refund" : "Held",
                    })),
                    totalRows: items.length > MAX_TABLE_ROWS ? items.length : undefined,
                },
            ],
        };
    }

    // ---------- Helpers ----------

    // The report needs the rent permission too (tenants' money)
    private async actor(userId: string, permission: "rent.view" | "rent.export") {
        const actor = await this.scopes.actor(userId);
        if (!actorCan(actor, permission)) throw new ForbiddenException(permission === "rent.export" ? "You can't export rent data" : "You can't see rent data");
        return actor;
    }

    private async today(companyCode: string) {
        return plain(await this.settings.companyToday(companyCode))!;
    }

    // The filters as readable lines (print header, Excel)
    private async filterLabels(companyCode: string, key: RentReportKey, filter: RentReportFilterDto) {
        const lines: { label: string; value: string }[] = [];
        if (AS_OF_TODAY.includes(key)) lines.push({ label: "As of", value: await this.today(companyCode) });
        else lines.push({ label: key === "rent-collection" ? "Due / received" : "Cheque date", value: `${filter.from} to ${filter.to}` });
        if (filter.buildingId) {
            const b = await this.prisma.building.findFirst({ where: { id: filter.buildingId, company: { code: companyCode } }, select: { code: true, name: true } });
            if (b) lines.push({ label: "Building", value: `${b.code} · ${b.name}` });
        }
        if (key === "cheque-register" && filter.status) lines.push({ label: "Status", value: CHEQUE_STATUS_LABEL[filter.status] });
        return lines;
    }
}
