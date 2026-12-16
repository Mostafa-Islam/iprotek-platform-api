/**
 * File: src/email/email-sender.service.ts
 * Purpose: Sends what is waiting in the outbox (CORE, Step 41). run() is called by the job every minute (and by the e2e tests):
 *          - takes an email with a conditional update (claim), so two runs never send the same one
 *          - not needed any more (the module's check), or the module is off → CANCELLED
 *          - sent → SENT; refused → FAILED with the next try (email-rules.ts retryAt), after the last one it is given up
 *          Audit (System): one row when an email is cancelled or given up; sent emails and retries are in the outbox itself.
 *          Known limit: when the API stops between "the server took it" and "SENT is saved", the email goes out twice.
 */
import { Injectable, Logger } from "@nestjs/common";
import { AuditService } from "../audit/audit.service.js";
import { AUDIT_ENTITY, SYSTEM_ACTOR } from "../audit/audit.types.js";
import { StorageService } from "../common/storage/storage.service.js";
import type { EmailMessage, Prisma } from "../generated/prisma/client.js";
import { SmtpTransport } from "../integrations/smtp/smtp.transport.js";
import { PrismaService } from "../prisma/prisma.service.js";
import { SettingsService } from "../settings/settings.service.js";
import { SubscriptionsService } from "../subscriptions/subscriptions.service.js";
import { EmailRegistry } from "./email-registry.js";
import { addMinutes, CLAIM_MINUTES, MAX_ATTEMPTS, retryAt, senderAddress, type EmailStatus } from "./email-rules.js";
import { emailModule, type EmailAttachment } from "./email-types.js";

// Emails per run; the rest waits one minute
const BATCH = 50;
const WAITING: EmailStatus[] = ["QUEUED", "FAILED"];

export type SendResult = { sent: number; failed: number; cancelled: number };

@Injectable()
export class EmailSenderService {
    private readonly logger = new Logger("Email");

    constructor(
        private readonly prisma: PrismaService,
        private readonly audit: AuditService,
        private readonly settings: SettingsService, // sender name, reply-to
        private readonly subscriptions: SubscriptionsService,
        private readonly storage: StorageService, // attachments
        private readonly transport: SmtpTransport,
        private readonly registry: EmailRegistry,
    ) { }

    // "only" narrows the run (the e2e tests send just their own emails)
    async run(only: Prisma.EmailMessageWhereInput = {}): Promise<SendResult> {
        const total: SendResult = { sent: 0, failed: 0, cancelled: 0 };
        if (!this.transport.enabled) return total;
        // A suspended company's emails wait until it is active again
        const due = await this.prisma.emailMessage.findMany({
            where: { AND: [{ status: { in: WAITING }, nextAttemptAt: { lte: new Date() }, company: { status: "ACTIVE" } }, only] },
            orderBy: { nextAttemptAt: "asc" },
            take: BATCH,
            select: { id: true, nextAttemptAt: true },
        });
        for (const row of due) {
            try {
                const result = await this.sendOne(row);
                if (result) total[result]++;
            } catch (e) {
                // The claim runs out by itself → tried again
                this.logger.error(`${row.id}: ${e instanceof Error ? e.message : String(e)}`);
            }
        }
        return total;
    }

    // ---------- Private ----------

    private async sendOne(row: { id: string; nextAttemptAt: Date | null }): Promise<keyof SendResult | null> {
        // Claim: only one run wins; a run that dies leaves it for later
        const claimed = await this.prisma.emailMessage.updateMany({
            where: { id: row.id, nextAttemptAt: row.nextAttemptAt, status: { in: WAITING } },
            data: { nextAttemptAt: addMinutes(new Date(), CLAIM_MINUTES), attempts: { increment: 1 } },
        });
        if (claimed.count === 0) return null;
        const email = await this.prisma.emailMessage.findUniqueOrThrow({ where: { id: row.id }, include: { company: { select: { code: true, name: true } } } });

        // Runs that died used up the tries
        if (email.attempts > MAX_ATTEMPTS) return this.close(email, "FAILED", email.lastError ?? "The server stopped while sending");

        const reason = await this.cancelReason(email, email.company.code);
        if (reason) return this.close(email, "CANCELLED", reason);

        const error = await this.deliver(email, email.company);
        if (error === null) {
            await this.prisma.emailMessage.update({ where: { id: email.id }, data: { status: "SENT", sentAt: new Date(), nextAttemptAt: null, lastError: null } });
            return "sent";
        }
        const next = retryAt(email.attempts, new Date());
        if (!next) return this.close(email, "FAILED", error);
        await this.prisma.emailMessage.update({ where: { id: email.id }, data: { status: "FAILED", lastError: error, nextAttemptAt: next } });
        return "failed";
    }

    private async cancelReason(email: EmailMessage, companyCode: string): Promise<string | null> {
        const module = emailModule(email.type);
        if (module && !(await this.subscriptions.hasModule(companyCode, module))) return "the module is not part of the subscription any more";
        return this.registry.notNeededReason(email);
    }

    // Company name on the sender, the platform's address, attachments from the storage. null = sent, else the error
    private async deliver(email: EmailMessage, company: { code: string; name: string }): Promise<string | null> {
        const { senderName, replyTo } = await this.settings.getSetting(company.code, "email");
        const { companyDisplayName } = await this.settings.getSetting(company.code, "general");
        const attachments = [];
        for (const a of email.attachments as EmailAttachment[]) {
            try {
                attachments.push({ filename: a.fileName, content: await this.storage.read(a.storedName), contentType: a.contentType });
            } catch {
                return `The attachment "${a.fileName}" is missing`;
            }
        }
        const from = senderAddress(this.transport.from, senderName || companyDisplayName || company.name);
        const result = await this.transport.send({
            messageId: `<${email.id}@${from.address.split("@")[1] ?? "iprotek"}>`,
            from,
            replyTo: replyTo || undefined,
            to: email.to,
            cc: email.cc,
            subject: email.subject,
            html: email.html,
            attachments,
        });
        return result.ok ? null : result.error;
    }

    // The end of an email that wasn't sent (not needed, or given up) + ONE audit row
    private async close(email: EmailMessage, status: "CANCELLED" | "FAILED", reason: string): Promise<"cancelled" | "failed"> {
        await this.prisma.$transaction(async (tx) => {
            await tx.emailMessage.update({ where: { id: email.id }, data: { status, lastError: reason, nextAttemptAt: null } });
            await this.audit.log(tx, {
                companyId: email.companyId,
                actor: SYSTEM_ACTOR,
                action: "STATUS_CHANGE",
                entityType: AUDIT_ENTITY.email,
                entityId: email.id,
                // The server's error may name the address → only in the Email log
                summary: status === "CANCELLED" ? `Cancelled email "${email.subject}": ${reason}` : `Email "${email.subject}" could not be sent`,
                places: [{ buildingId: email.buildingId }],
            });
        });
        return status === "CANCELLED" ? "cancelled" : "failed";
    }
}
