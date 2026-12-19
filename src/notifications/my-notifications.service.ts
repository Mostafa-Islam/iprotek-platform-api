/**
 * File: src/notifications/my-notifications.service.ts
 * Purpose: A logged-in person's own notifications (CORE, Step 44): the bell, reading, choices per type, push devices, app language.
 *          Everything is filtered by the login itself. Marking as read writes no audit row (like announcements); choices, devices and the
 *          language write one. iProtek support visits can't change them (they are not a company user).
 */
import { BadRequestException, ForbiddenException, Injectable } from "@nestjs/common";
import { AuditService } from "../audit/audit.service.js";
import { AUDIT_ENTITY } from "../audit/audit.types.js";
import { tokenKind, type JwtPayload } from "../auth/auth.types.js";
import { WebPushTransport } from "../integrations/web-push/web-push.transport.js";
import { PrismaService } from "../prisma/prisma.service.js";
import { SubscriptionsService } from "../subscriptions/subscriptions.service.js";
import { deviceName, preferenceOf, pushEndpointProblem } from "./notification-rules.js";
import { NOTIFICATION_TYPE_KEYS, notificationType } from "./notification-types.js";
import type { PreferencesDto, PushDto } from "./notification.schema.js";

const LIST = 50;
const MAX_DEVICES = 10;

@Injectable()
export class MyNotificationsService {
    constructor(
        private readonly prisma: PrismaService,
        private readonly audit: AuditService,
        private readonly push: WebPushTransport,
        private readonly subscriptions: SubscriptionsService,
    ) { }

    async list(user: JwtPayload) {
        const where = { userId: user.sub, companyId: user.companyId! };
        const [rows, unread] = await Promise.all([
            this.prisma.notification.findMany({ where, orderBy: { createdAt: "desc" }, take: LIST, select: { id: true, type: true, title: true, body: true, titleAr: true, bodyAr: true, href: true, readAt: true, createdAt: true } }),
            this.prisma.notification.count({ where: { ...where, readAt: null } }),
        ]);
        return { rows, unread };
    }

    // No ids = everything
    async read(user: JwtPayload, ids: string[] | undefined) {
        this.own(user);
        await this.prisma.notification.updateMany({ where: { userId: user.sub, companyId: user.companyId!, readAt: null, ...(ids ? { id: { in: ids } } : {}) }, data: { readAt: new Date() } });
        return { ok: true };
    }

    // ---------- Settings page ----------

    async settings(user: JwtPayload) {
        const [modules, saved, devices, account] = await Promise.all([
            this.subscriptions.activeModules(user.companyCode!),
            this.prisma.notificationPreference.findMany({ where: { userId: user.sub } }),
            this.prisma.pushSubscription.findMany({ where: { userId: user.sub }, orderBy: { createdAt: "desc" }, select: { id: true, device: true, createdAt: true } }),
            this.prisma.user.findUnique({ where: { id: user.sub }, select: { locale: true } }),
        ]);
        const types = NOTIFICATION_TYPE_KEYS.flatMap((type) => {
            const info = notificationType(type)!;
            if (info.resident === false || (info.module && !modules.includes(info.module))) return [];
            return [{ type, ...preferenceOf(type, saved.find((s) => s.type === type)), canWhatsapp: info.whatsapp && modules.includes("whatsapp"), canEmail: !info.ownEmail }];
        });
        return { types, devices, pushKey: this.push.enabled ? this.push.publicKey : null, locale: account?.locale ?? null };
    }

    async savePreferences(user: JwtPayload, dto: PreferencesDto) {
        this.own(user);
        await this.prisma.$transaction(async (tx) => {
            for (const { type, ...choice } of dto.types) {
                await tx.notificationPreference.upsert({ where: { userId_type: { userId: user.sub, type } }, create: { companyId: user.companyId!, userId: user.sub, type, ...choice }, update: choice });
            }
            await this.audit.log(tx, { action: "UPDATE", entityType: AUDIT_ENTITY.notificationSetting, entityId: user.sub, summary: "Changed their notification settings" });
        });
        return { ok: true };
    }

    async saveLocale(user: JwtPayload, locale: "en" | "ar") {
        this.own(user);
        await this.prisma.$transaction(async (tx) => {
            const before = await tx.user.findUniqueOrThrow({ where: { id: user.sub }, select: { locale: true } });
            if (before.locale === locale) return;
            await tx.user.update({ where: { id: user.sub }, data: { locale } });
            await this.audit.log(tx, {
                action: "UPDATE",
                entityType: AUDIT_ENTITY.notificationSetting,
                entityId: user.sub,
                summary: `Changed the app language to ${locale === "ar" ? "Arabic" : "English"}`,
                changes: { locale: { from: before.locale, to: locale } },
            });
        });
        return { ok: true };
    }

    // ---------- Push devices ----------

    // The endpoint belongs to the browser, not to the person: the last login on it gets the messages
    async subscribe(user: JwtPayload, dto: PushDto, userAgent: string | undefined) {
        this.own(user);
        const problem = pushEndpointProblem(dto.endpoint);
        if (problem) throw new BadRequestException(problem);
        const data = { companyId: user.companyId!, userId: user.sub, p256dh: dto.keys.p256dh, auth: dto.keys.auth, device: deviceName(userAgent) };
        await this.prisma.$transaction(async (tx) => {
            const before = await tx.pushSubscription.findUnique({ where: { endpoint: dto.endpoint }, select: { userId: true } });
            const isNew = before?.userId !== user.sub;
            if (isNew && (await tx.pushSubscription.count({ where: { userId: user.sub } })) >= MAX_DEVICES) throw new BadRequestException(`At most ${MAX_DEVICES} devices — remove an old one first`);
            await tx.pushSubscription.upsert({ where: { endpoint: dto.endpoint }, create: { endpoint: dto.endpoint, ...data }, update: data });
            if (isNew) await this.audit.log(tx, { action: "CREATE", entityType: AUDIT_ENTITY.notificationSetting, entityId: user.sub, summary: `Switched on push messages (${data.device})` });
        });
        return { ok: true };
    }

    // By endpoint (this browser: switch off, log out) or by id (another device in the list)
    async unsubscribe(user: JwtPayload, by: { endpoint?: string; id?: string }) {
        this.own(user);
        await this.prisma.$transaction(async (tx) => {
            const gone = await tx.pushSubscription.deleteMany({ where: { userId: user.sub, ...(by.id ? { id: by.id } : { endpoint: by.endpoint ?? "" }) } });
            if (gone.count) await this.audit.log(tx, { action: "DELETE", entityType: AUDIT_ENTITY.notificationSetting, entityId: user.sub, summary: "Switched off push messages on a device" });
        });
        return { ok: true };
    }

    private own(user: JwtPayload) {
        if (tokenKind(user) !== "company") throw new ForbiddenException("Only the person can change their own notifications");
    }
}
