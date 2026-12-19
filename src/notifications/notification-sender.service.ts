/**
 * File: src/notifications/notification-sender.service.ts
 * Purpose: Sends the waiting push and WhatsApp deliveries (CORE, Step 44) and runs the reminders. Called by the job and by the e2e tests.
 *          - a delivery is claimed with a conditional update, so two runs never send the same one; retries like emails (email-rules.ts)
 *          - the module of the type is off, or no device is left → SKIPPED
 *          - a device that unsubscribed is deleted
 *          - WhatsApp can't deliver (no window and no template, refused for good) → the general email, when the company allows it
 */
import { Injectable, Logger } from "@nestjs/common";
import { addMinutes, CLAIM_MINUTES, MAX_ATTEMPTS, retryAt } from "../email/email-rules.js";
import { EmailService } from "../email/email.service.js";
import type { Notification, NotificationDeliveryStatus, Prisma } from "../generated/prisma/client.js";
import { WebPushTransport } from "../integrations/web-push/web-push.transport.js";
import { PrismaService } from "../prisma/prisma.service.js";
import { SettingsService } from "../settings/settings.service.js";
import { SubscriptionsService } from "../subscriptions/subscriptions.service.js";
import { NotificationRegistry, type ChannelResult } from "./notification-registry.js";
import { generalEmail } from "./notification.service.js";
import { notificationType } from "./notification-types.js";

const BATCH = 200;
const WAITING: NotificationDeliveryStatus[] = ["QUEUED", "FAILED"];

@Injectable()
export class NotificationSenderService {
    private readonly logger = new Logger("Notifications");

    constructor(
        private readonly prisma: PrismaService,
        private readonly push: WebPushTransport,
        private readonly registry: NotificationRegistry,
        private readonly subscriptions: SubscriptionsService,
        private readonly settings: SettingsService,
        private readonly emails: EmailService,
    ) { }

    // "only" narrows the run (the e2e tests send just their own)
    async run(only: Prisma.NotificationDeliveryWhereInput = {}): Promise<number> {
        const due = await this.prisma.notificationDelivery.findMany({
            where: { AND: [{ status: { in: WAITING }, nextAttemptAt: { lte: new Date() }, company: { status: "ACTIVE" } }, only] },
            orderBy: { nextAttemptAt: "asc" },
            take: BATCH,
            select: { id: true, nextAttemptAt: true },
        });
        for (const row of due) {
            try {
                await this.sendOne(row);
            } catch (e) {
                this.logger.error(`${row.id}: ${e instanceof Error ? e.message : String(e)}`); // the claim runs out → tried again
            }
        }
        return due.length;
    }

    // Every reminder source, for each active company that has its module
    async remind(now = new Date()) {
        const companies = await this.prisma.company.findMany({ where: { status: "ACTIVE" }, select: { id: true, code: true } });
        for (const company of companies) {
            const modules = await this.subscriptions.activeModules(company.code);
            for (const source of this.registry.reminders.filter((s) => modules.includes(s.module))) {
                try {
                    await source.remind(company, now);
                } catch (e) {
                    this.logger.error(`Reminders ${source.module} / ${company.code}: ${e instanceof Error ? e.message : String(e)}`);
                }
            }
        }
    }

    // ---------- Private ----------

    private async sendOne(row: { id: string; nextAttemptAt: Date | null }) {
        const claimed = await this.prisma.notificationDelivery.updateMany({
            where: { id: row.id, nextAttemptAt: row.nextAttemptAt, status: { in: WAITING } },
            data: { nextAttemptAt: addMinutes(new Date(), CLAIM_MINUTES), attempts: { increment: 1 } },
        });
        if (claimed.count === 0) return;
        const d = await this.prisma.notificationDelivery.findUniqueOrThrow({ where: { id: row.id }, include: { notification: true, company: { select: { id: true, code: true, name: true, phone: true } } } });
        const n = d.notification;
        const module = notificationType(n.type)?.module;
        const off = !!module && !(await this.subscriptions.hasModule(d.company.code, module));

        let result: ChannelResult;
        if (off) result = { status: "skipped", reason: "The module is off" };
        else if (d.attempts > MAX_ATTEMPTS) result = { status: "skipped", reason: "The server stopped while sending" };
        else if (d.channel === "PUSH") result = await this.sendPush(n);
        else result = this.registry.whatsapp ? await this.registry.whatsapp.send(n, d.company.code) : { status: "skipped", reason: "WhatsApp is off" };

        if (result.status === "sent") {
            await this.prisma.notificationDelivery.update({ where: { id: d.id }, data: { status: "SENT", sentAt: new Date(), nextAttemptAt: null, lastError: null } });
            return;
        }
        const next = result.status === "error" ? retryAt(d.attempts, new Date()) : null;
        await this.prisma.notificationDelivery.update({
            where: { id: d.id },
            data: { status: result.status === "skipped" ? "SKIPPED" : "FAILED", lastError: result.status === "skipped" ? result.reason : result.error, nextAttemptAt: next },
        });
        if (d.channel === "WHATSAPP" && !next && !off) await this.emailInstead(n, d.company);
    }

    private async sendPush(n: Notification): Promise<ChannelResult> {
        if (!n.userId) return { status: "skipped", reason: "No login" };
        const user = await this.prisma.user.findFirst({ where: { id: n.userId, companyId: n.companyId, status: "ACTIVE" }, select: { locale: true, pushSubscriptions: true } });
        if (!user?.pushSubscriptions.length) return { status: "skipped", reason: "No device" };
        const arabic = user.locale === "ar";
        const message = { title: (arabic && n.titleAr) || n.title, body: (arabic && n.bodyAr) || n.body, href: n.href, tag: n.id };
        let sent = 0;
        let error: string | null = null;
        for (const device of user.pushSubscriptions) {
            const result = await this.push.send(device, message);
            if (result.status === "sent") {
                sent++;
                await this.prisma.pushSubscription.updateMany({ where: { id: device.id }, data: { lastSentAt: new Date() } });
            } else if (result.status === "gone") await this.prisma.pushSubscription.deleteMany({ where: { id: device.id } });
            else error = result.error;
        }
        // One device got it = done: a retry would show it twice there
        if (sent) return { status: "sent" };
        return error ? { status: "error", error } : { status: "skipped", reason: "No device" };
    }

    private async emailInstead(n: Notification, company: { id: string; code: string; name: string; phone: string | null }) {
        if (!n.residentId || !this.emails.enabled || !(await this.settings.getSetting(company.code, "notifications")).emails) return;
        const person = await this.prisma.resident.findFirst({ where: { id: n.residentId, status: { not: "INACTIVE" }, email: { not: null } }, select: { name: true, email: true, buildingId: true } });
        if (person) await this.prisma.$transaction((tx) => this.emails.queueMany(tx, [generalEmail(company, person, n)]));
    }
}
