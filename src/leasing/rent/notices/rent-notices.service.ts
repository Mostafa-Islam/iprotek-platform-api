/**
 * File: src/leasing/rent/notices/rent-notices.service.ts
 * Purpose: Overdue rent notices by email (Step 41, #16). The rule (which stage, when) is notice-stage.ts.
 *          - runAll(): called by the hourly arrears job. Only with email sending on, the module, the company's switch (settings
 *            "leasing-emails") and between 08:00 and 20:00 company time. Each notice in its own transaction: lock the lease →
 *            read the installment again → RentNotice row (unique: installment + stage) + the email. Safe to run twice
 *          - to: the Master Tenant (the resident of the lease), else the tenant party's contact person, else the party.
 *            Without an address nothing is written: the next run sends it when an address was added in time
 *          - just before sending, the outbox asks notNeededReason(): paid, waived or cancelled meanwhile → not sent
 *          - ofLease(): the "Notices" tab of the contract page (rent.view + the lease's scope)
 */
import { Injectable, Logger, NotFoundException, type OnModuleInit } from "@nestjs/common";
import { DataScopeService } from "../../../auth/data-scope.js";
import { dateText } from "../../../common/date-text.js";
import { EmailRegistry } from "../../../email/email-registry.js";
import { inSendingHours } from "../../../email/email-rules.js";
import { EmailService, type NewEmail } from "../../../email/email.service.js";
import { rentNoticeEmail } from "../../../email/templates/rent-notice.js";
import type { Prisma } from "../../../generated/prisma/client.js";
import { NotificationService } from "../../../notifications/notification.service.js";
import { PrismaService } from "../../../prisma/prisma.service.js";
import { SettingsService } from "../../../settings/settings.service.js";
import { SubscriptionsService } from "../../../subscriptions/subscriptions.service.js";
import { contractScopeFilter, plain, toDateCol, toNum } from "../../leasing-scope.js";
import { balanceOf, OPEN_INSTALLMENT_STATUSES } from "../arrears-rules.js";
import { qar } from "../money.js";
import { lockContract } from "../rent-scope.js";
import { RentService } from "../rent.service.js";
import { candidateDueDates, stageToSend, type NoticeSetting } from "./notice-stage.js";

const RELATED = "RentNotice"; // EmailMessage.relatedType

// A renewed lease keeps its old debt: the same tenant still lives there. Ended leases are followed up by the office.
const NOTICE_CONTRACTS: Prisma.ContractWhereInput = { kind: "TENANT_LEASE", status: { in: ["ACTIVE", "RENEWED"] } };

const LEASE_SELECT = {
    id: true,
    companyId: true,
    code: true,
    residentId: true,
    buildingId: true,
    building: { select: { name: true } },
    resident: { select: { name: true, email: true } },
    tenantParty: { select: { name: true, email: true, contactName: true, contactEmail: true } },
    units: { select: { unit: { select: { id: true, number: true } } } },
} satisfies Prisma.ContractSelect;
type LeaseRow = Prisma.ContractGetPayload<{ select: typeof LEASE_SELECT }>;

// Who gets the notice (null = no address anywhere)
export function noticeRecipient(lease: Pick<LeaseRow, "resident" | "tenantParty">): { name: string; email: string } | null {
    const { resident, tenantParty: party } = lease;
    if (resident?.email) return { name: resident.name, email: resident.email };
    if (party?.contactEmail) return { name: party.contactName ?? party.name, email: party.contactEmail };
    return party?.email ? { name: party.name, email: party.email } : null;
}

type CompanyRef = { id: string; code: string };

@Injectable()
export class RentNoticesService implements OnModuleInit {
    private readonly logger = new Logger("RentNotices");

    constructor(
        private readonly prisma: PrismaService,
        private readonly scopes: DataScopeService,
        private readonly settings: SettingsService,
        private readonly subscriptions: SubscriptionsService,
        private readonly emails: EmailService,
        private readonly registry: EmailRegistry,
        private readonly rent: RentService, // company name and phone
        private readonly notifications: NotificationService, // core (Step 44)
    ) { }

    onModuleInit() {
        this.registry.register(RELATED, (id) => this.notNeededReason(id));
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
        const { rentNotices } = await this.settings.getSetting(company.code, "leasing-emails");
        const { timezone } = await this.settings.getSetting(company.code, "general");
        if (!rentNotices || !inSendingHours(timezone, now) || !(await this.subscriptions.hasModule(company.code, "leasing"))) return 0;
        return this.runInstallments(company, now);
    }

    // The notices of today; "only" narrows it (the e2e tests run just their own lease)
    async runInstallments(company: CompanyRef, now = new Date(), only: Prisma.RentInstallmentWhereInput = {}): Promise<number> {
        const { reminder1Days, reminder2Days } = await this.settings.getSetting(company.code, "leasing-emails");
        const { graceDays } = await this.settings.getSetting(company.code, "rent");
        const rule: NoticeSetting = { graceDays, reminder1Days, reminder2Days };
        const today = plain(await this.settings.companyToday(company.code, now))!;
        const { from, to } = candidateDueDates(today, rule);
        const rows = await this.prisma.rentInstallment.findMany({
            where: { AND: [{ companyId: company.id, status: { in: OPEN_INSTALLMENT_STATUSES }, dueDate: { gte: toDateCol(from)!, lte: toDateCol(to)! }, contract: { is: NOTICE_CONTRACTS } }, only] },
            orderBy: { dueDate: "asc" },
            select: { id: true, contractId: true },
        });
        const header = rows.length ? await this.rent.companyHeader(company.code) : null;
        let queued = 0;
        for (const row of rows) {
            try {
                if (await this.notify(row, today, rule, header!)) queued++;
            } catch (e) {
                this.logger.error(`${company.code} installment ${row.id}: ${e instanceof Error ? e.message : String(e)}`);
            }
        }
        return queued;
    }

    // ---------- The contract page ----------

    async ofLease(companyCode: string, userId: string, contractId: string) {
        const actor = await this.scopes.actor(userId);
        const lease = await this.prisma.contract.findFirst({ where: { AND: [{ id: contractId, kind: "TENANT_LEASE", company: { code: companyCode } }, contractScopeFilter(actor.scope)] }, select: LEASE_SELECT });
        if (!lease) throw new NotFoundException("Contract not found");
        const { rentNotices } = await this.settings.getSetting(companyCode, "leasing-emails");
        const notices = await this.prisma.rentNotice.findMany({
            where: { contractId },
            orderBy: [{ createdAt: "desc" }, { id: "desc" }],
            include: { installment: { select: { number: true, periodStart: true, periodEnd: true, dueDate: true } } },
        });
        const emails = await this.emails.emailsOf(RELATED, notices.map((n) => n.id));
        return {
            automatic: rentNotices && this.emails.enabled, // are notices sent by themselves?
            recipientEmail: noticeRecipient(lease)?.email ?? null, // null → the page warns
            rows: notices.map((n) => {
                const email = emails.get(n.id)?.[0]; // the newest (a resend makes another one)
                return {
                    id: n.id,
                    stage: n.stage,
                    installmentNumber: n.installment.number,
                    periodStart: plain(n.installment.periodStart)!,
                    periodEnd: plain(n.installment.periodEnd)!,
                    dueDate: plain(n.installment.dueDate)!,
                    balance: toNum(n.balance)!,
                    toEmail: email?.to ?? n.toEmail,
                    emailStatus: email?.status ?? null,
                    sentAt: email?.sentAt ?? null,
                    note: email?.status === "SENT" ? null : (email?.lastError ?? null),
                    createdAt: n.createdAt,
                };
            }),
        };
    }

    // ---------- Private ----------

    // One installment: true = a notice was queued
    private notify(row: { id: string; contractId: string }, today: string, rule: NoticeSetting, company: { name: string; phone: string | null }): Promise<boolean> {
        return this.prisma.$transaction(async (tx) => {
            // A payment at the same moment waits, or is already in the numbers below
            await lockContract(tx, row.contractId);
            const i = await tx.rentInstallment.findUniqueOrThrow({ where: { id: row.id } });
            const sent = await tx.rentNotice.findMany({ where: { installmentId: row.id }, select: { stage: true } });
            const stage = stageToSend({ status: i.status, dueDate: plain(i.dueDate)! }, sent.map((n) => n.stage), today, rule);
            if (!stage) return false;
            const lease = await this.leaseOf(tx, row.contractId);
            const to = noticeRecipient(lease);
            if (!to) return false;

            const notice = await tx.rentNotice.create({ data: { companyId: i.companyId, contractId: i.contractId, installmentId: i.id, stage, balance: balanceOf(i), toEmail: to.email }, select: { id: true } });
            const email: NewEmail = {
                companyId: i.companyId,
                buildingId: lease.buildingId,
                type: "rent-notice",
                to: to.email,
                ...rentNoticeEmail({
                    company: company.name,
                    phone: company.phone,
                    tenantName: to.name,
                    stage,
                    contractCode: lease.code,
                    unitNumber: lease.units.map((u) => u.unit.number).join(", "),
                    buildingName: lease.building.name,
                    period: `${dateText(plain(i.periodStart)!)} – ${dateText(plain(i.periodEnd)!)}`,
                    dueDate: dateText(plain(i.dueDate)!),
                    balance: qar(balanceOf(i)),
                }),
                related: { type: RELATED, id: notice.id },
                dedupeKey: `rent-notice:${i.id}:${stage}`,
                places: lease.units.map((u) => ({ buildingId: lease.buildingId, unitId: u.unit.id })),
                createdBy: null,
            };
            // Bell and push for the Master Tenant too (Step 44). No amount: a locked phone shows it to everybody
            await this.notifications.notify(tx, {
                companyId: i.companyId,
                type: "rent-overdue",
                to: lease.residentId ? { residentId: lease.residentId } : null,
                text: { title: "Rent is overdue", body: `The rent due on ${dateText(plain(i.dueDate)!)} isn't paid yet. The email has the details.`, titleAr: "الإيجار متأخر", bodyAr: `لم يُسدد الإيجار المستحق في ${dateText(plain(i.dueDate)!)} بعد. التفاصيل في البريد الإلكتروني.` },
                related: { type: RELATED, id: notice.id },
                dedupeKey: `rent-notice:${i.id}:${stage}`,
                email,
            });
            return true;
        });
    }

    // One relation after the other: a transaction has one connection (docs: no read with 2+ relations)
    private async leaseOf(tx: Prisma.TransactionClient, id: string): Promise<LeaseRow> {
        const c = await tx.contract.findUniqueOrThrow({ where: { id }, select: { id: true, companyId: true, code: true, buildingId: true, residentId: true, tenantPartyId: true } });
        const building = await tx.building.findUniqueOrThrow({ where: { id: c.buildingId }, select: LEASE_SELECT.building.select });
        const resident = c.residentId ? await tx.resident.findUnique({ where: { id: c.residentId }, select: LEASE_SELECT.resident.select }) : null;
        const tenantParty = c.tenantPartyId ? await tx.leaseParty.findUnique({ where: { id: c.tenantPartyId }, select: LEASE_SELECT.tenantParty.select }) : null;
        const units = await tx.contractUnit.findMany({ where: { contractId: id }, select: LEASE_SELECT.units.select });
        return { id: c.id, companyId: c.companyId, code: c.code, buildingId: c.buildingId, residentId: c.residentId, building, resident, tenantParty, units };
    }

    // Asked by the outbox just before sending
    private async notNeededReason(noticeId: string): Promise<string | null> {
        const notice = await this.prisma.rentNotice.findUnique({ where: { id: noticeId }, select: { installment: { select: { status: true } } } });
        if (!notice) return "the notice was deleted";
        return OPEN_INSTALLMENT_STATUSES.includes(notice.installment.status) ? null : "the rent was paid, waived or cancelled";
    }
}
