/**
 * File: src/leasing/monthly-reports/monthly-reports.service.ts
 * Purpose: The monthly owner report (Step 41, #18; permissions owner-billing.*, scope through the management agreement → 404). The
 *          rules are report-month.ts, the figures come from OwnerFiguresService and ownerStatement() — no new maths here.
 *          - list: every agreement that ran in the month with its state (held, ready, sent…) and its last email
 *          - pdf: the stored PDF once the report was sent, a fresh one before. Every open = ONE DOWNLOAD audit row
 *          - send: makes the report (one per agreement + month: lock + database unique), keeps the PDF and queues the email
 *          - resend: the same PDF again, to the owner's current address
 *          - runAll: the job — the last finished month, from the company's chosen day on, 08:00–20:00. Held reports go out by
 *            themselves when the invoice is issued in time (before the month ends). Safe to run twice
 */
import { ConflictException, Injectable, Logger, NotFoundException } from "@nestjs/common";
import { AuditService } from "../../audit/audit.service.js";
import { AUDIT_ENTITY } from "../../audit/audit.types.js";
import { DataScopeService } from "../../auth/data-scope.js";
import { monthText } from "../../common/date-text.js";
import { isPrintable, printableName } from "../../common/pdf/pdf.js";
import { StorageService } from "../../common/storage/storage.service.js";
import { inSendingHours } from "../../email/email-rules.js";
import { EmailService } from "../../email/email.service.js";
import { ownerReportEmail } from "../../email/templates/owner-report.js";
import type { OwnerReport, Prisma } from "../../generated/prisma/client.js";
import { PrismaService } from "../../prisma/prisma.service.js";
import { CompanyLogoService } from "../../settings/company-logo.service.js";
import { SettingsService } from "../../settings/settings.service.js";
import { SubscriptionsService } from "../../subscriptions/subscriptions.service.js";
import { CHEQUE_STATUS_LABEL } from "../cheques/cheque-status.js";
import { contractScopeFilter, plain, toDateCol, toNum } from "../leasing-scope.js";
import type { Period } from "../owner-billing/billing-period.js";
import { AGREEMENT_SELECT, BILLABLE_AGREEMENT_STATUSES, datesOf, OwnerFiguresService, placesOfAgreement, type AgreementRow } from "../owner-billing/owner-figures.service.js";
import { INVOICE_INCLUDE, periodOf, type InvoiceRow } from "../owner-billing/owner-invoices.service.js";
import { ownerStatement } from "../owner-billing/owner-statement-math.js";
import { lockContract } from "../rent/rent-scope.js";
import { METHOD_LABEL, RentService } from "../rent/rent.service.js";
import { renderOwnerReport, type OwnerReportData } from "./owner-report-pdf.js";
import { arrearsByUnit, invoicePeriod, isMonthOver, isReportDay, monthPeriod, nextMonth, previousMonth, reportPeriod, reportState, type ReportState } from "./report-month.js";

const RELATED = "OwnerReport"; // EmailMessage.relatedType

type CompanyRef = { id: string; code: string };
// One agreement in one month
type Target = { agreement: AgreementRow; month: string; period: Period; invoice: InvoiceRow | null; state: ReportState; today: string };

const HELD_TEXT = "Held – invoice not issued";
// A company's contact person may have the address
const ownerEmail = (a: AgreementRow) => a.ownerParty.email ?? a.ownerParty.contactEmail ?? null;
const fileNameOf = (t: Target) => `Owner-report-${t.agreement.code}-${t.month}.pdf`;

@Injectable()
export class MonthlyReportsService {
    private readonly logger = new Logger("OwnerReports");

    constructor(
        private readonly prisma: PrismaService,
        private readonly audit: AuditService,
        private readonly scopes: DataScopeService,
        private readonly settings: SettingsService,
        private readonly subscriptions: SubscriptionsService,
        private readonly storage: StorageService,
        private readonly emails: EmailService,
        private readonly logos: CompanyLogoService,
        private readonly figures: OwnerFiguresService,
        private readonly rent: RentService, // company header
    ) { }

    // ---------- Reads ----------

    async list(companyCode: string, userId: string, askedMonth?: string) {
        const actor = await this.scopes.actor(userId);
        const today = await this.today(companyCode);
        const month = askedMonth ?? previousMonth(today);
        const agreements = await this.agreements({ AND: [{ company: { code: companyCode } }, contractScopeFilter(actor.scope)] });
        const targets = await this.targets(agreements, month, today);
        const reports = await this.prisma.ownerReport.findMany({ where: { agreementId: { in: targets.map((t) => t.agreement.id) }, month: toDateCol(`${month}-01`)! } });
        const emails = await this.emails.emailsOf(RELATED, reports.map((r) => r.id));
        const { ownerReport, ownerReportDay } = await this.settings.getSetting(companyCode, "leasing-emails");
        return {
            month,
            lastMonth: previousMonth(today), // the newest month that can be chosen
            automatic: ownerReport && this.emails.enabled ? ownerReportDay : null, // day of the month, or null = only by hand
            rows: targets.map((t) => {
                const report = reports.find((r) => r.agreementId === t.agreement.id);
                const email = report && emails.get(report.id)?.[0]; // the newest
                return {
                    agreementId: t.agreement.id,
                    agreementCode: t.agreement.code,
                    ownerId: t.agreement.ownerParty.id,
                    ownerName: t.agreement.ownerParty.name,
                    ownerEmail: ownerEmail(t.agreement),
                    buildingName: t.agreement.building.name,
                    periodStart: t.period.start,
                    periodEnd: t.period.end,
                    invoice: t.invoice ? { id: t.invoice.id, code: t.invoice.code, status: t.invoice.status } : null,
                    state: t.state,
                    sent: report ? { email: email ? { status: email.status, to: email.to, sentAt: email.sentAt, lastError: email.lastError, canResend: email.canResend } : null, createdAt: report.createdAt, byName: report.createdByName } : null,
                };
            }),
        };
    }

    // The PDF + ONE DOWNLOAD audit row (names and rents of tenants)
    async pdf(companyCode: string, userId: string, agreementId: string, month: string, download: boolean) {
        const target = await this.find(companyCode, userId, agreementId, month);
        const report = await this.reportOf(target);
        if (!report) this.assertReady(target);
        const bytes = report ? await this.storage.read(report.storedName) : await this.render(companyCode, target);
        const fileName = report?.fileName ?? fileNameOf(target);
        await this.audit.log(this.prisma, {
            action: "DOWNLOAD",
            entityType: AUDIT_ENTITY.ownerReport,
            entityId: agreementId,
            entityCode: target.agreement.code,
            summary: `${download ? "Downloaded" : "Opened"} the owner report ${monthText(month)} of ${target.agreement.code}`,
            places: placesOfAgreement(target.agreement),
        });
        return { bytes, mimeType: "application/pdf", fileName };
    }

    // ---------- Send ----------

    async send(companyCode: string, userId: string, agreementId: string, month: string) {
        this.emails.assertEnabled();
        const actor = await this.scopes.actor(userId);
        const target = await this.find(companyCode, userId, agreementId, month);
        if (await this.reportOf(target)) throw new ConflictException("This report was already sent — use Resend");
        this.assertReady(target);
        if (!ownerEmail(target.agreement)) throw new ConflictException(`${target.agreement.ownerParty.name} has no email address — add one to the party first`);
        await this.create(companyCode, target, { id: actor.userId, name: actor.name });
        return { ok: true };
    }

    async resend(companyCode: string, userId: string, agreementId: string, month: string) {
        const target = await this.find(companyCode, userId, agreementId, month);
        const report = await this.reportOf(target);
        const email = report && (await this.emails.emailsOf(RELATED, [report.id])).get(report.id)?.[0];
        if (!email) throw new ConflictException("This report was not sent yet — use Send now");
        await this.emails.resend(companyCode, userId, email.id, { to: ownerEmail(target.agreement) });
        return { ok: true };
    }

    // ---------- The job ----------

    async runAll(now = new Date()): Promise<number> {
        if (!this.emails.enabled) return 0;
        let queued = 0;
        for (const company of await this.prisma.company.findMany({ where: { status: "ACTIVE" }, select: { id: true, code: true } })) {
            try {
                queued += await this.runCompany(company, now);
            } catch (e) {
                this.logger.error(`${company.code}: ${e instanceof Error ? e.message : String(e)}`);
            }
        }
        return queued;
    }

    async runCompany(company: CompanyRef, now = new Date()): Promise<number> {
        const { ownerReport, ownerReportDay } = await this.settings.getSetting(company.code, "leasing-emails");
        const { timezone } = await this.settings.getSetting(company.code, "general");
        if (!ownerReport || !inSendingHours(timezone, now) || !(await this.subscriptions.hasModule(company.code, "leasing"))) return 0;
        if (!isReportDay(await this.today(company.code, now), ownerReportDay)) return 0;
        return this.runAgreements(company, now);
    }

    // Last month's reports that are ready and not sent; "only" narrows it (the e2e tests run just their own agreement)
    async runAgreements(company: CompanyRef, now = new Date(), only: Prisma.ContractWhereInput = {}): Promise<number> {
        const today = await this.today(company.code, now);
        const month = previousMonth(today);
        const agreements = await this.agreements({ AND: [{ companyId: company.id, ownerReports: { none: { month: toDateCol(`${month}-01`)! } } }, only] });
        let queued = 0;
        for (const target of await this.targets(agreements, month, today)) {
            if (target.state !== "READY" || !ownerEmail(target.agreement)) continue;
            try {
                await this.create(company.code, target, null);
                queued++;
            } catch (e) {
                // e.g. sent by hand at the same moment; one that fails doesn't stop the others
                this.logger.warn(`${company.code} ${target.agreement.code}: ${e instanceof Error ? e.message : String(e)}`);
            }
        }
        return queued;
    }

    // ---------- Private ----------

    private async today(companyCode: string, now?: Date): Promise<string> {
        return plain(await this.settings.companyToday(companyCode, now))!;
    }

    private agreements(where: Prisma.ContractWhereInput): Promise<AgreementRow[]> {
        return this.prisma.contract.findMany({ where: { AND: [{ kind: "MANAGEMENT", status: { in: BILLABLE_AGREEMENT_STATUSES } }, where] }, select: AGREEMENT_SELECT, orderBy: { code: "asc" } });
    }

    // The agreements that ran in the month, each with its live invoice (if a billing period ends in it)
    private async targets(agreements: AgreementRow[], month: string, today: string): Promise<Target[]> {
        const { start, end } = monthPeriod(month);
        const invoices = await this.prisma.ownerInvoice.findMany({ where: { agreementId: { in: agreements.map((a) => a.id) }, closedAt: null, periodEnd: { gte: toDateCol(start)!, lte: toDateCol(end)! } }, include: INVOICE_INCLUDE });
        return agreements.flatMap((agreement) => {
            const period = reportPeriod(datesOf(agreement), month);
            if (!period) return [];
            const billed = invoicePeriod(datesOf(agreement), month);
            const invoice = (billed && invoices.find((i) => i.agreementId === agreement.id && plain(i.periodStart) === billed.start)) || null;
            return [{ agreement, month, period, invoice, today, state: reportState({ monthOver: isMonthOver(month, today), needsInvoice: !!billed, invoiceStatus: invoice?.status ?? null }) }];
        });
    }

    // One agreement in the user's scope and one month, or 404
    private async find(companyCode: string, userId: string, agreementId: string, month: string): Promise<Target> {
        const actor = await this.scopes.actor(userId);
        const agreements = await this.agreements({ AND: [{ id: agreementId, company: { code: companyCode } }, contractScopeFilter(actor.scope)] });
        const [target] = await this.targets(agreements, month, await this.today(companyCode));
        if (!target) throw new NotFoundException("No owner report for this agreement and month");
        return target;
    }

    private reportOf(t: Target): Promise<OwnerReport | null> {
        return this.prisma.ownerReport.findUnique({ where: { agreementId_month: { agreementId: t.agreement.id, month: toDateCol(`${t.month}-01`)! } } });
    }

    private assertReady(t: Target) {
        if (t.state === "RUNNING") throw new ConflictException(`${monthText(t.month)} isn't over yet`);
        if (t.state === "HELD") throw new ConflictException(`${HELD_TEXT}${t.invoice ? `: issue ${t.invoice.code} first` : ": generate and issue the owner invoice first"}`);
    }

    // PDF → storage, then in ONE transaction: the report row + its email. The file is removed when that fails
    private async create(companyCode: string, t: Target, createdBy: { id: string; name: string } | null): Promise<void> {
        const a = t.agreement;
        const month = toDateCol(`${t.month}-01`)!;
        const storedName = await this.storage.save(`owner-reports/${a.companyId}`, await this.render(companyCode, t), "pdf");
        const fileName = fileNameOf(t);
        const company = await this.rent.companyHeader(companyCode);
        try {
            await this.prisma.$transaction(async (tx) => {
                // A second click or the job waits here, then finds the report
                await lockContract(tx, a.id);
                const before = await tx.ownerReport.findUnique({ where: { agreementId_month: { agreementId: a.id, month } }, select: { id: true } });
                if (before) throw new ConflictException("This report was already sent — use Resend");
                if (t.invoice) {
                    // Voided or paid while the PDF was made → the PDF is out of date
                    const now = await tx.ownerInvoice.findUniqueOrThrow({ where: { id: t.invoice.id }, select: { updatedAt: true } });
                    if (now.updatedAt.getTime() !== t.invoice.updatedAt.getTime()) throw new ConflictException("The invoice was just changed by someone else — try again");
                }
                const report = await tx.ownerReport.create({
                    data: { companyId: a.companyId, agreementId: a.id, buildingId: a.buildingId, month, invoiceId: t.invoice?.id ?? null, storedName, fileName, createdById: createdBy?.id ?? null, createdByName: createdBy?.name ?? "System" },
                    select: { id: true },
                });
                await this.emails.queue(tx, {
                    companyId: a.companyId,
                    buildingId: a.buildingId, // an agreement covers one building
                    type: "owner-report",
                    to: ownerEmail(a)!,
                    ...ownerReportEmail({ company: company.name, phone: company.phone, ownerName: a.ownerParty.name, monthText: monthText(t.month), buildingName: a.building.name, agreementCode: a.code }),
                    attachments: [{ storedName, fileName, contentType: "application/pdf" }],
                    related: { type: RELATED, id: report.id },
                    dedupeKey: `owner-report:${a.id}:${t.month}`,
                    places: placesOfAgreement(a),
                    createdBy,
                });
            });
        } catch (e) {
            await this.storage.removeQuietly([storedName]);
            throw e;
        }
    }

    // Reads the figures and prints them. A logo that can't be read never stops the report
    private async render(companyCode: string, t: Target): Promise<Buffer> {
        const data = await this.data(companyCode, t);
        const logo = await this.logos.dataUrl(companyCode);
        if (!logo) return renderOwnerReport(data);
        try {
            return await renderOwnerReport({ ...data, logo });
        } catch (e) {
            this.logger.warn(`${companyCode}: report printed without the logo (${e instanceof Error ? e.message : String(e)})`);
            return renderOwnerReport(data);
        }
    }

    private async data(companyCode: string, t: Target): Promise<OwnerReportData> {
        const a = t.agreement;
        const { graceDays } = await this.settings.getSetting(companyCode, "rent");
        const company = await this.rent.companyHeader(companyCode);
        const payments = await this.figures.payments(this.prisma, a, t.period);
        const collected = await this.figures.collected(this.prisma, a, t.period);
        const late = await this.figures.arrears(a, this.prisma, t.today, graceDays);
        const cheques = await this.figures.chequesDue(a, this.prisma, monthPeriod(nextMonth(t.month)));
        // The display name may be Arabic while the registered name is English
        const { name: registeredName } = await this.prisma.company.findUniqueOrThrow({ where: { code: companyCode }, select: { name: true } });
        // A tenant with an Arabic name only → the unit; owner and building → the agreement (printableName adds "(Arabic name)")
        const lease = (c: { units: { unit: { number: string } }[]; tenantParty: { name: string; nameAr: string | null } | null }) => {
            const unitNumber = c.units.map((u) => u.unit.number).join(", ");
            return { unitNumber, tenantName: c.tenantParty ? printableName([c.tenantParty.name, c.tenantParty.nameAr], unitNumber) : "" };
        };
        return {
            logo: null,
            company: { name: printableName([company.name, registeredName, company.nameAr], a.code), crNumber: company.crNumber, phone: company.phone, address: company.address && isPrintable(company.address) ? company.address : null },
            owner: printableName([a.ownerParty.name, a.ownerParty.nameAr], a.code),
            agreementCode: a.code,
            buildingName: printableName([a.building.name, a.building.nameAr], a.code),
            units: a.units.length ? a.units.map((u) => u.unit.number).join(", ") : "Whole building",
            month: t.month,
            period: t.period,
            today: t.today,
            collected,
            payments: payments.map((p) => ({
                date: plain(p.receivedOn)!,
                ...lease(p.contract),
                method: METHOD_LABEL[p.method],
                receipt: p.receipt?.code ?? null,
                amount: toNum(p.amount)!,
            })),
            invoice: t.invoice && invoiceData(t.invoice, t.period),
            arrears: arrearsByUnit(late.map((i) => ({ contractCode: i.contract.code, ...lease(i.contract), status: i.status, dueDate: plain(i.dueDate)!, amount: i.amount, paidAmount: i.paidAmount, waivedAmount: i.waivedAmount })), t.today),
            cheques: cheques.map((c) => ({ date: plain(c.chequeDate)!, ...lease(c.contract), number: c.chequeNumber, bank: printableName([c.bankName], ""), status: CHEQUE_STATUS_LABEL[c.status], amount: toNum(c.amount)! })),
        };
    }
}

// The frozen figures of the issued invoice (the same maths as the owner statement)
function invoiceData(i: InvoiceRow, month: Period): NonNullable<OwnerReportData["invoice"]> {
    const s = ownerStatement({ rentCollected: i.rentCollected, rentCorrection: i.rentCorrection, lines: i.lines, payments: i.payments });
    const period = periodOf(i);
    const [remittance] = i.remittances; // the live one
    return {
        code: i.code,
        period,
        correction: s.rentCorrection,
        fee: s.fee,
        extraWorks: s.extraWorks,
        commissions: s.commissions,
        total: s.invoiceTotal,
        paidByOwner: s.paidByOwner,
        net: s.net,
        ownerOwes: s.ownerOwes,
        remittance: remittance ? { amount: toNum(remittance.amount)!, paidOn: plain(remittance.paidOn)! } : null,
        // A quarter: the fees are on the rent of the whole quarter
        ...(period.start !== month.start || period.end !== month.end ? { collected: s.rentCollected } : {}),
    };
}
