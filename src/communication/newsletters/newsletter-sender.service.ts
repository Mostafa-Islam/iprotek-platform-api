/**
 * File: src/communication/newsletters/newsletter-sender.service.ts
 * Purpose: Sends a newsletter (Step 42), now or by the job. ONE transaction: lock the newsletter → resolve its audience (who lives
 *          there now) → store the recipient list (= the residents' Messages inbox) → queue one email per resident with an
 *          address → SENT + ONE audit row. So a double click or a job next to a click sends once (409 / nothing), and
 *          dedupeKey "newsletter:<id>:<residentId>" keeps an email from being queued twice whatever happens.
 *          - emails only when sending is on for the server AND the company (settings "communication-emails"); otherwise the
 *            recipients are marked EMAIL_OFF — the inbox always gets it, and nothing is emailed later
 *          - runDue(): the scheduled ones. More than a day late, or nobody in the audience → back to draft with a note
 */
import { ConflictException, Injectable, Logger } from "@nestjs/common";
import { randomUUID } from "node:crypto";
import { AuditService } from "../../audit/audit.service.js";
import { AUDIT_ENTITY, SYSTEM_ACTOR } from "../../audit/audit.types.js";
import { EmailService, type NewEmail } from "../../email/email.service.js";
import { newsletterEmail } from "../../email/templates/newsletter.js";
import type { NewsletterEmailResult, Prisma } from "../../generated/prisma/client.js";
import { PrismaService } from "../../prisma/prisma.service.js";
import { SettingsService } from "../../settings/settings.service.js";
import { SubscriptionsService } from "../../subscriptions/subscriptions.service.js";
import { inAudience } from "../audience/audience-rules.js";
import { audiencePlaces, AudienceService } from "../audience/audience.service.js";
import { CommunicationContext } from "../communication-context.js";
import { dueAction } from "../publish-window.js";
import { richTextToHtml } from "../rich-text.js";

export const RECIPIENT_RELATED = "NewsletterRecipient"; // EmailMessage.relatedType
export const newsletterKey = (newsletterId: string, residentId = "") => `newsletter:${newsletterId}:${residentId}`;

// Thousands of rows in one go (the default is 5 seconds)
const TIMEOUT = { timeout: 60_000, maxWait: 10_000 };
const CHUNK = 500;

class NobodyError extends ConflictException {
    constructor() {
        super("Nobody lives in the chosen places now — change the audience");
    }
}

type SendInput = { id: string; companyCode: string; updatedAt: Date; by: { id: string; name: string }; byJob?: boolean };

@Injectable()
export class NewsletterSenderService {
    private readonly logger = new Logger("Newsletters");

    constructor(
        private readonly prisma: PrismaService,
        private readonly audit: AuditService,
        private readonly settings: SettingsService,
        private readonly subscriptions: SubscriptionsService,
        private readonly emails: EmailService,
        private readonly audiences: AudienceService,
        private readonly context: CommunicationContext,
    ) { }

    async emailsOn(companyCode: string): Promise<boolean> {
        return this.emails.enabled && (await this.settings.getSetting(companyCode, "communication-emails")).newsletters;
    }

    // updatedAt = the newsletter as the caller saw (and checked) it
    async send({ id, companyCode, updatedAt, by, byJob }: SendInput) {
        const company = await this.context.company(companyCode);
        const emailsOn = await this.emailsOn(companyCode);
        const people = await this.audiences.homes(company.id);

        return this.prisma.$transaction(async (tx) => {
            await tx.$queryRaw`SELECT id FROM "Newsletter" WHERE id = ${id} FOR UPDATE`;
            const n = await tx.newsletter.findUniqueOrThrow({ where: { id } });
            if (n.status === "SENT") throw new ConflictException("This newsletter was already sent");
            if (n.updatedAt.getTime() !== updatedAt.getTime()) throw new ConflictException("Someone changed this newsletter — reload the page and try again");
            const audience = await tx.audience.findUniqueOrThrow({ where: { id: n.audienceId }, select: { wholeCompany: true, residentTypes: true, targets: { select: { buildingId: true, levelId: true, unitId: true } } } });
            const files = await tx.newsletterFile.findMany({ where: { newsletterId: id }, orderBy: { createdAt: "asc" } });

            const meant = people.filter((p) => inAudience(audience, p));
            if (meant.length === 0) throw new NobodyError();

            // The stored list
            const emailResult = (email: string | null): NewsletterEmailResult => (!email ? "NO_EMAIL" : emailsOn ? "QUEUED" : "EMAIL_OFF");
            const recipients = meant.map((p) => ({ ...p, recipientId: randomUUID(), result: emailResult(p.email) }));
            const rows: Prisma.NewsletterRecipientCreateManyInput[] = recipients.map((p) => ({
                id: p.recipientId,
                companyId: company.id,
                newsletterId: id,
                residentId: p.residentId,
                residentName: p.name,
                residentType: p.type,
                buildingName: p.buildingName,
                unitNumber: p.unitNumber,
                emailResult: p.result,
            }));
            for (let i = 0; i < rows.length; i += CHUNK) await tx.newsletterRecipient.createMany({ data: rows.slice(i, i + CHUNK) });

            // One email per resident with an address
            const bodyHtml = richTextToHtml(n.body);
            const attachments = files.map((f) => ({ storedName: f.storedName, fileName: f.fileName, contentType: f.mimeType }));
            const emails: NewEmail[] = recipients
                .filter((p) => p.result === "QUEUED")
                .map((p) => ({
                    companyId: company.id,
                    buildingId: p.buildingId,
                    type: "newsletter",
                    to: p.email!,
                    ...newsletterEmail({ company: company.name, phone: company.phone, title: n.title, residentName: p.name, bodyHtml }),
                    attachments,
                    related: { type: RECIPIENT_RELATED, id: p.recipientId },
                    dedupeKey: newsletterKey(id, p.residentId),
                    createdBy: by,
                }));
            if (emails.length) await this.emails.queueMany(tx, emails);

            await tx.newsletter.update({ where: { id }, data: { status: "SENT", sentAt: new Date(), sentById: by.id, sentByName: by.name, scheduleNote: null } });
            await this.audit.log(tx, {
                companyId: company.id,
                action: "STATUS_CHANGE",
                entityType: AUDIT_ENTITY.newsletter,
                entityId: id,
                summary: `Sent ${n.kind.toLowerCase()} "${n.title}" to ${meant.length} resident(s), ${emails.length} by email`,
                changes: { status: { from: n.status, to: "SENT" } },
                places: audiencePlaces(audience),
                ...(byJob ? { actor: SYSTEM_ACTOR } : {}),
            });
            return { ok: true as const, residents: meant.length, emails: emails.length };
        }, TIMEOUT);
    }

    // ---------- The job ----------

    // "only" narrows the run (the e2e tests run just their own)
    async runDue(now = new Date(), only: Prisma.NewsletterWhereInput = {}): Promise<number> {
        const due = await this.prisma.newsletter.findMany({
            where: { AND: [{ status: "SCHEDULED", scheduledFor: { lte: now }, company: { status: "ACTIVE" } }, only] },
            orderBy: { scheduledFor: "asc" },
            select: { id: true, title: true, companyId: true, updatedAt: true, scheduledFor: true, scheduledById: true, scheduledByName: true, company: { select: { code: true } } },
        });
        let sent = 0;
        for (const n of due) {
            try {
                if (!(await this.subscriptions.hasModule(n.company.code, "communication"))) continue; // waits; too late → back to draft
                if (dueAction(n.scheduledFor!, now) === "MISSED") {
                    await this.backToDraft(n, "It could not be sent at the planned time. Check it and send it again.");
                    continue;
                }
                await this.send({ id: n.id, companyCode: n.company.code, updatedAt: n.updatedAt, by: { id: n.scheduledById!, name: n.scheduledByName! }, byJob: true });
                sent++;
            } catch (e) {
                if (e instanceof NobodyError) await this.backToDraft(n, "Nobody lived in the chosen places at the planned time.");
                else this.logger.error(`${n.id}: ${e instanceof Error ? e.message : String(e)}`); // tried again in a minute
            }
        }
        return sent;
    }

    private async backToDraft(n: { id: string; title: string; companyId: string; updatedAt: Date }, note: string) {
        await this.prisma.$transaction(async (tx) => {
            const done = await tx.newsletter.updateMany({ where: { id: n.id, status: "SCHEDULED", updatedAt: n.updatedAt }, data: { status: "DRAFT", scheduledFor: null, scheduledById: null, scheduledByName: null, scheduleNote: note } });
            if (done.count === 0) return; // changed meanwhile
            await this.audit.log(tx, {
                companyId: n.companyId,
                actor: SYSTEM_ACTOR,
                action: "STATUS_CHANGE",
                entityType: AUDIT_ENTITY.newsletter,
                entityId: n.id,
                summary: `Scheduled newsletter "${n.title}" was not sent: ${note}`,
                changes: { status: { from: "SCHEDULED", to: "DRAFT" } },
            });
        });
    }
}
