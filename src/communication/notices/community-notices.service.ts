/**
 * File: src/communication/notices/community-notices.service.ts
 * Purpose: What Communication tells residents by itself (Step 44, core NotificationService):
 *          - an IMPORTANT announcement on its first day: at once when it is published, or by the reminder run when it starts later
 *          - an event they answered "going" to, N hours before (setting "notifications" eventReminderHours)
 *          Each with a dedupeKey per resident, so the run every 15 minutes never tells anybody twice.
 */
import { Injectable, type OnModuleInit } from "@nestjs/common";
import type { Prisma } from "../../generated/prisma/client.js";
import { NotificationRegistry, type ReminderSource } from "../../notifications/notification-registry.js";
import { NotificationService, type Notice } from "../../notifications/notification.service.js";
import { PrismaService } from "../../prisma/prisma.service.js";
import { SettingsService } from "../../settings/settings.service.js";
import { inAudience } from "../audience/audience-rules.js";
import { AudienceService } from "../audience/audience.service.js";
import { CommunicationContext, instantText, plainDate, toDateCol } from "../communication-context.js";

@Injectable()
export class CommunityNoticesService implements ReminderSource, OnModuleInit {
    readonly module = "communication";

    constructor(
        private readonly prisma: PrismaService,
        private readonly settings: SettingsService,
        private readonly audiences: AudienceService,
        private readonly context: CommunicationContext,
        private readonly notifications: NotificationService,
        private readonly registry: NotificationRegistry,
    ) { }

    onModuleInit() {
        this.registry.registerReminder(this);
    }

    async remind(company: { id: string; code: string }, now: Date) {
        await this.startingAnnouncements(company);
        await this.comingEvents(company, now);
    }

    // In the transaction that publishes it. Only important ones, only on their first day, only people in the audience now
    async announcementStarted(tx: Prisma.TransactionClient, id: string, today: string) {
        const a = await tx.announcement.findUniqueOrThrow({ where: { id }, select: { companyId: true, title: true, priority: true, status: true, startsOn: true, audience: { select: { wholeCompany: true, residentTypes: true, targets: { select: { buildingId: true, levelId: true, unitId: true } } } } } });
        if (a.status !== "PUBLISHED" || a.priority !== "IMPORTANT" || plainDate(a.startsOn) !== today) return;
        const people = (await this.audiences.homes(a.companyId)).filter((p) => inAudience(a.audience, p));
        await this.notifications.notifyMany(
            tx,
            people.map((p): Notice => ({
                companyId: a.companyId,
                type: "announcement",
                to: { residentId: p.residentId },
                text: { title: "Important announcement", body: a.title, titleAr: "إعلان مهم", bodyAr: a.title },
                href: "/dashboard",
                related: { type: "Announcement", id },
                dedupeKey: `announcement:${id}:${p.residentId}`,
            })),
        );
    }

    // ---------- Reminder run ----------

    private async startingAnnouncements(company: { id: string; code: string }) {
        const { today } = await this.context.company(company.code);
        const rows = await this.prisma.announcement.findMany({ where: { companyId: company.id, status: "PUBLISHED", priority: "IMPORTANT", startsOn: toDateCol(today) }, select: { id: true } });
        for (const { id } of rows) {
            // Somebody was told already = this one is done (people who move in later see it on their home page)
            if (await this.prisma.notification.count({ where: { companyId: company.id, relatedType: "Announcement", relatedId: id } })) continue;
            await this.prisma.$transaction((tx) => this.announcementStarted(tx, id, today), { timeout: 60_000 });
        }
    }

    private async comingEvents(company: { id: string; code: string }, now: Date) {
        const { eventReminderHours } = await this.settings.getSetting(company.code, "notifications");
        const events = await this.prisma.communityEvent.findMany({
            where: { companyId: company.id, status: "PUBLISHED", startsAt: { gt: now, lte: new Date(now.getTime() + eventReminderHours * 3_600_000) } },
            select: { id: true, title: true, startsAt: true, placeText: true, rsvps: { where: { answer: "GOING" }, select: { residentId: true } } },
        });
        if (events.length === 0) return;
        const { tz } = await this.context.company(company.code);
        for (const e of events.filter((x) => x.rsvps.length)) {
            const when = instantText(e.startsAt, tz);
            await this.prisma.$transaction((tx) =>
                this.notifications.notifyMany(
                    tx,
                    e.rsvps.map((r): Notice => ({
                        companyId: company.id,
                        type: "event-reminder",
                        to: { residentId: r.residentId },
                        text: { title: `Soon: ${e.title}`, body: `${when}, ${e.placeText}`, titleAr: `قريبًا: ${e.title}`, bodyAr: `${when}، ${e.placeText}` },
                        href: "/my-events",
                        related: { type: "CommunityEvent", id: e.id },
                        dedupeKey: `event-reminder:${e.id}:${r.residentId}`,
                    })),
                ),
            );
        }
    }
}
