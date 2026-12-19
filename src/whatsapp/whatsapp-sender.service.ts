/**
 * File: src/whatsapp/whatsapp-sender.service.ts
 * Purpose: The outgoing side (Step 44): every message is a WhatsAppMessage row first, then sent.
 *          - the 24-hour window: free text and buttons only within 24 hours of the contact's last message; after that only an approved template
 *          - sendDue(): claims a message with a conditional update; tries again after 5 / 30 / 120 minutes like emails
 *          - the WHATSAPP channel of the core notifications: status changes of a request → free text inside the window, else the template
 *            of the settings, else "skipped" (the core then sends the general email when the company allows it)
 */
import { Injectable, Logger, type OnModuleInit } from "@nestjs/common";
import { addMinutes, CLAIM_MINUTES, MAX_ATTEMPTS, retryAt } from "../email/email-rules.js";
import type { Notification, Prisma } from "../generated/prisma/client.js";
import type { OutMessage, SendResult } from "../integrations/whatsapp/whatsapp-provider.js";
import { NotificationRegistry, type ChannelResult, type WhatsAppChannel } from "../notifications/notification-registry.js";
import type { NotificationType } from "../notifications/notification-types.js";
import { PrismaService } from "../prisma/prisma.service.js";
import { normalPhone } from "./rules/phone-match.js";
import { WhatsAppAccountsService, type Account } from "./whatsapp-accounts.service.js";

export const WINDOW_MS = 24 * 60 * 60 * 1000;
export const windowOpen = (lastInboundAt: Date | null, now = new Date()) => !!lastInboundAt && now.getTime() - lastInboundAt.getTime() < WINDOW_MS;

const BATCH = 100;
const bodyOf = (m: OutMessage) => (m.kind === "template" ? `[${m.name}] ${m.values.join(" · ")}` : m.text);

type Extra = { sentById?: string; sentByName?: string; workRequestId?: string; workRequestCode?: string };

@Injectable()
export class WhatsAppSenderService implements WhatsAppChannel, OnModuleInit {
    private readonly logger = new Logger("WhatsApp");

    constructor(
        private readonly prisma: PrismaService,
        private readonly accounts: WhatsAppAccountsService,
        private readonly notifications: NotificationRegistry, // core
    ) { }

    onModuleInit() {
        this.notifications.registerWhatsApp(this);
    }

    queue(db: PrismaService | Prisma.TransactionClient, contact: { id: string; companyId: string }, message: OutMessage, extra: Extra = {}) {
        return db.whatsAppMessage.create({ data: { companyId: contact.companyId, contactId: contact.id, direction: "OUT", kind: message.kind, body: bodyOf(message), payload: message as Prisma.InputJsonValue, status: "QUEUED", nextAttemptAt: new Date(), ...extra }, select: { id: true } });
    }

    // "only" narrows the run (one contact, or the e2e tests' own)
    async sendDue(only: Prisma.WhatsAppMessageWhereInput = {}): Promise<number> {
        const due = await this.prisma.whatsAppMessage.findMany({ where: { AND: [{ direction: "OUT", status: "QUEUED", nextAttemptAt: { lte: new Date() } }, only] }, orderBy: [{ createdAt: "asc" }, { id: "asc" }], take: BATCH, select: { id: true } });
        for (const { id } of due) {
            try {
                await this.sendOne(id);
            } catch (e) {
                this.logger.error(`${id}: ${e instanceof Error ? e.message : String(e)}`); // the claim runs out → tried again
            }
        }
        return due.length;
    }

    async sendOne(id: string): Promise<SendResult | null> {
        const now = new Date();
        const claimed = await this.prisma.whatsAppMessage.updateMany({ where: { id, status: "QUEUED", nextAttemptAt: { lte: now } }, data: { nextAttemptAt: addMinutes(now, CLAIM_MINUTES), attempts: { increment: 1 } } });
        if (claimed.count === 0) return null;
        const m = await this.prisma.whatsAppMessage.findUniqueOrThrow({ where: { id }, include: { contact: { select: { phone: true, lastInboundAt: true } }, company: { select: { code: true } } } });
        const message = m.payload as unknown as OutMessage;
        const account = await this.accounts.open(m.company.code);
        let result: SendResult;
        if (!account) result = { status: "error", error: "WhatsApp is switched off or not set up", permanent: true };
        else if (m.attempts > MAX_ATTEMPTS) result = { status: "error", error: "The server stopped while sending", permanent: true };
        else if (message.kind !== "template" && !windowOpen(m.contact.lastInboundAt, now)) result = { status: "error", error: "More than 24 hours since their last message", permanent: true };
        else result = await account.provider.send(account.account, m.contact.phone, message);

        if (result.status === "sent") {
            // A delivery state may already be there (the webhook was faster): only QUEUED becomes SENT
            await this.prisma.whatsAppMessage.updateMany({ where: { id, status: "QUEUED" }, data: { status: "SENT", metaId: result.metaId, nextAttemptAt: null, error: null } });
        } else {
            const next = result.permanent ? null : retryAt(m.attempts, new Date());
            await this.prisma.whatsAppMessage.update({ where: { id }, data: { status: next ? "QUEUED" : "FAILED", error: result.error, nextAttemptAt: next } });
        }
        return result;
    }

    // ---------- The WHATSAPP channel of the core notifications ----------

    async ready(company: { code: string }, type: NotificationType): Promise<boolean> {
        if (type !== "request-status") return false;
        const account = await this.accounts.open(company.code);
        return !!account && account.settings.notifications;
    }

    async send(n: Notification, companyCode: string): Promise<ChannelResult> {
        const account = await this.accounts.open(companyCode);
        if (!account?.settings.notifications) return { status: "skipped", reason: "WhatsApp is off" };
        const resident = n.residentId ? await this.prisma.resident.findFirst({ where: { id: n.residentId, companyId: n.companyId, status: "ACTIVE" }, select: { id: true, phone: true, user: { select: { locale: true } } } }) : null;
        const phone = resident && normalPhone(resident.phone);
        if (!phone) return { status: "skipped", reason: "No usable phone number" };
        const contact = await this.prisma.whatsAppContact.upsert({ where: { companyId_phone: { companyId: n.companyId, phone } }, create: { companyId: n.companyId, phone, residentId: resident.id }, update: {} });
        const arabic = resident.user?.locale === "ar" || (contact.stateData as { locale?: string }).locale === "ar";
        const message = windowOpen(contact.lastInboundAt) ? ({ kind: "text", text: arabic ? `${n.titleAr}\n${n.bodyAr}` : `${n.title}\n${n.body}` } as const) : await this.template(account, n);
        if (!message) return { status: "skipped", reason: "No approved template for this message" };
        const { id } = await this.queue(this.prisma, contact, message, n.relatedType === "WorkRequest" && n.relatedId ? { workRequestId: n.relatedId } : {});
        const result = await this.sendOne(id);
        if (!result || result.status === "sent") return { status: "sent" };
        // Our own outbox tries again when that can help; the core only hears about the end
        return result.permanent ? { status: "skipped", reason: result.error } : { status: "sent" };
    }

    // The notification's key ends with the new state ("request:<id>:approved") → the template of that state: {{1}} = code, {{2}} = title
    private async template(account: Account, n: Notification): Promise<OutMessage | null> {
        const state = n.dedupeKey?.split(":").at(-1) ?? "";
        const name = (account.settings.templates as Record<string, string>)[state];
        const request = n.relatedId ? await this.prisma.workRequest.findFirst({ where: { id: n.relatedId, companyId: n.companyId }, select: { requestNumber: true, title: true } }) : null;
        // A template value can't have line breaks
        return name && request ? { kind: "template", name, language: account.settings.templateLanguage, values: [request.requestNumber, request.title.replace(/\s+/g, " ").slice(0, 200)] } : null;
    }
}
