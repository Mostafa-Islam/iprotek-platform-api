/**
 * File: src/notifications/notification.service.ts
 * Purpose: THE way to tell somebody something (CORE, Step 44): in-app bell + push + WhatsApp + email, per type and choice.
 *          - notify() / notifyMany() run inside the caller's transaction: a rolled-back change tells nobody. They write no audit row of their
 *            own (the caller's change has one). A dedupeKey that exists is skipped
 *          - notice.email = the module's OWN email (rent notice, cancelled event, low rating). The module already checked its switch;
 *            it goes through EmailService exactly as before Step 44
 *          - the general email needs: server switch + company setting "notifications".emails + the person's choice
 *          - to = null: only the module's own email (an office address without a login)
 *          Push and WhatsApp wait as NotificationDelivery rows (notification-sender.service.ts).
 */
import { Injectable } from "@nestjs/common";
import { EmailService, type NewEmail } from "../email/email.service.js";
import { notificationEmail } from "../email/templates/notification.js";
import type { NotificationChannel, Prisma } from "../generated/prisma/client.js";
import { WebPushTransport } from "../integrations/web-push/web-push.transport.js";
import { SettingsService } from "../settings/settings.service.js";
import { NotificationRegistry } from "./notification-registry.js";
import { channelsFor, type Choice } from "./notification-rules.js";
import type { NotificationType } from "./notification-types.js";

type Tx = Prisma.TransactionClient;

// Short texts in both languages; names and titles typed by the office are shown as typed
export type NoticeText = { title: string; body: string; titleAr: string; bodyAr: string };

export type Notice = {
    companyId: string;
    type: NotificationType;
    to: { residentId: string } | { userId: string } | null;
    text: NoticeText;
    href?: string;
    related?: { type: string; id: string };
    dedupeKey?: string;
    email?: NewEmail; // the module's own email, already allowed by the module's switch
};

type Person = { userId: string | null; residentId: string | null; name: string; email: string | null; buildingId: string | null };

@Injectable()
export class NotificationService {
    constructor(
        private readonly emails: EmailService,
        private readonly settings: SettingsService,
        private readonly push: WebPushTransport,
        private readonly registry: NotificationRegistry,
    ) { }

    // One person. Its own email is queued with its own audit row (EmailService.queue), like before
    async notify(tx: Tx, notice: Notice): Promise<void> {
        await this.store(tx, [notice]);
        if (notice.email) await this.emails.queue(tx, notice.email);
    }

    // Many people, one kind of news → how many module emails were queued (the caller writes the audit row)
    async notifyMany(tx: Tx, notices: Notice[]): Promise<number> {
        await this.store(tx, notices);
        const own = notices.flatMap((n) => (n.email ? [n.email] : []));
        return own.length ? this.emails.queueMany(tx, own) : 0;
    }

    // ---------- Private ----------

    private async store(tx: Tx, notices: Notice[]) {
        const wanted = notices.filter((n) => n.to !== null);
        if (wanted.length === 0) return;
        const { companyId, type } = wanted[0];
        if (wanted.some((n) => n.companyId !== companyId || n.type !== type)) throw new Error("notifyMany: one company and one type per call");
        const company = await tx.company.findUniqueOrThrow({ where: { id: companyId }, select: { id: true, code: true, name: true, phone: true } });
        const people = await this.people(tx, companyId, wanted);

        // ---------- The bell ----------
        const rows = wanted.flatMap((n) => {
            const person = people.get(keyOf(n.to!));
            if (!person) return []; // moved out, or the login is locked
            return [{
                companyId,
                userId: person.userId,
                residentId: person.residentId,
                type,
                ...n.text,
                href: n.href ?? null,
                relatedType: n.related?.type ?? null,
                relatedId: n.related?.id ?? null,
                dedupeKey: n.dedupeKey ?? null,
            }];
        });
        if (rows.length === 0) return;
        const created = await tx.notification.createManyAndReturn({ data: rows, skipDuplicates: true, select: { id: true, userId: true, residentId: true, title: true, body: true } });
        if (created.length === 0) return;

        // ---------- Who gets it where ----------
        const userIds = [...new Set(created.flatMap((c) => c.userId ?? []))];
        const choices = new Map<string, Choice>((await tx.notificationPreference.findMany({ where: { userId: { in: userIds }, type } })).map((p) => [p.userId, p]));
        const devices = this.push.enabled ? new Set((await tx.pushSubscription.findMany({ where: { userId: { in: userIds } }, select: { userId: true }, distinct: ["userId"] })).map((d) => d.userId)) : new Set<string>();
        const whatsappReady = (await this.registry.whatsapp?.ready(company, type)) ?? false;
        const emailsOn = this.emails.enabled && (await this.settings.getSetting(company.code, "notifications")).emails;

        const deliveries: { companyId: string; notificationId: string; channel: NotificationChannel }[] = [];
        const general: NewEmail[] = [];
        for (const c of created) {
            const person = people.get(c.residentId ? `resident:${c.residentId}` : `user:${c.userId}`)!;
            const go = channelsFor(type, c.userId ? choices.get(c.userId) : undefined, { hasDevice: !!c.userId && devices.has(c.userId), whatsappReady: whatsappReady && !!c.residentId, emailReady: emailsOn && !!person.email });
            if (go.push) deliveries.push({ companyId, notificationId: c.id, channel: "PUSH" });
            if (go.whatsapp) deliveries.push({ companyId, notificationId: c.id, channel: "WHATSAPP" });
            // WhatsApp and email say the same: email only when WhatsApp isn't used (or can't deliver, see the sender)
            else if (go.email) general.push(generalEmail(company, person, c));
        }
        if (deliveries.length) await tx.notificationDelivery.createMany({ data: deliveries });
        if (general.length) await this.emails.queueMany(tx, general);
    }

    // Residents who still live here (with their login when it works) and active users
    private async people(tx: Tx, companyId: string, notices: Notice[]): Promise<Map<string, Person>> {
        const residentIds = notices.flatMap((n) => (n.to && "residentId" in n.to ? n.to.residentId : []));
        const userIds = notices.flatMap((n) => (n.to && "userId" in n.to ? n.to.userId : []));
        const map = new Map<string, Person>();
        const residents = residentIds.length ? await tx.resident.findMany({ where: { companyId, id: { in: residentIds }, status: { not: "INACTIVE" } }, select: { id: true, userId: true, name: true, email: true, buildingId: true } }) : [];
        const loginIds = [...userIds, ...residents.flatMap((r) => r.userId ?? [])];
        const users = loginIds.length ? await tx.user.findMany({ where: { companyId, id: { in: loginIds }, status: "ACTIVE" }, select: { id: true, name: true, email: true } }) : [];
        const active = new Map(users.map((u) => [u.id, u]));
        for (const r of residents) map.set(`resident:${r.id}`, { userId: r.userId && active.has(r.userId) ? r.userId : null, residentId: r.id, name: r.name, email: r.email, buildingId: r.buildingId });
        for (const id of userIds) {
            const u = active.get(id);
            if (u) map.set(`user:${id}`, { userId: id, residentId: null, name: u.name, email: u.email, buildingId: null });
        }
        return map;
    }
}

const keyOf = (to: NonNullable<Notice["to"]>) => ("residentId" in to ? `resident:${to.residentId}` : `user:${to.userId}`);

// Also used by the sender when WhatsApp couldn't deliver; the dedupeKey keeps it to one email
export const generalEmail = (company: { id: string; name: string; phone: string | null }, person: { name: string; email: string | null; buildingId: string | null }, n: { id: string; title: string; body: string }): NewEmail => ({
    companyId: company.id,
    buildingId: person.buildingId,
    type: "notification",
    to: person.email!,
    ...notificationEmail({ company: company.name, phone: company.phone, name: person.name, title: n.title, body: n.body }),
    related: { type: "Notification", id: n.id },
    dedupeKey: `notification:${n.id}`,
    createdBy: null,
});
