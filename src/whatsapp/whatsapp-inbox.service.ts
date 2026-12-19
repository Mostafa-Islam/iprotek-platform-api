/**
 * File: src/whatsapp/whatsapp-inbox.service.ts
 * Purpose: WhatsApp for the office (Step 44, whatsapp.view / .edit — personal data, never the Auditor):
 *          - the inbox: contacts with their last message; the list shows no texts. Opening a conversation writes a DOWNLOAD audit row
 *          - reply(): only inside the 24-hour window (409 after it); the resident also gets an "office replied" notification
 *          - scope: assigned = residents and staff of my buildings; own = nothing; unknown numbers only for users who see everything
 *          - the message log: kind, state and error of every message, never its text
 *          - simulate(): the dev page (provider "fake", never in production)
 */
import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from "@nestjs/common";
import { randomUUID } from "node:crypto";
import { AuditService } from "../audit/audit.service.js";
import { AUDIT_ENTITY } from "../audit/audit.types.js";
import { DataScopeService, scopeWhere, type DataScope } from "../auth/data-scope.js";
import { StorageService } from "../common/storage/storage.service.js";
import type { UploadedFile } from "../common/storage/uploads.js";
import { checkUploads, MB } from "../common/storage/uploads.js";
import type { Prisma } from "../generated/prisma/client.js";
import { NotificationService } from "../notifications/notification.service.js";
import { PrismaService } from "../prisma/prisma.service.js";
import { SettingsService } from "../settings/settings.service.js";
import { normalPhone } from "./rules/phone-match.js";
import type { DevMessageDto, InboxFilterDto } from "./whatsapp.schema.js";
import { WhatsAppInboundService } from "./whatsapp-inbound.service.js";
import { WhatsAppSenderService, WINDOW_MS, windowOpen } from "./whatsapp-sender.service.js";
import { demoSafe, isDemoMode } from "../common/demo-mode.js";

const LIST = 300;
const MESSAGES = 200;

const contactScope = (scope: DataScope): Prisma.WhatsAppContactWhereInput =>
    scopeWhere<Prisma.WhatsAppContactWhereInput>(scope, { byBuildings: (ids) => ({ OR: [{ resident: { is: { buildingId: { in: ids } } } }, { staff: { is: { buildings: { some: { id: { in: ids } } } } } }] }), byOwn: () => ({ id: { in: [] } }) }) ?? {};

const WHO = { resident: { select: { id: true, name: true, buildingId: true, unit: { select: { number: true } }, building: { select: { name: true } } } }, staff: { select: { id: true, name: true } } } satisfies Prisma.WhatsAppContactInclude;

@Injectable()
export class WhatsAppInboxService {
    constructor(
        private readonly prisma: PrismaService,
        private readonly scopes: DataScopeService,
        private readonly audit: AuditService,
        private readonly settings: SettingsService,
        private readonly storage: StorageService,
        private readonly sender: WhatsAppSenderService,
        private readonly inbound: WhatsAppInboundService,
        private readonly notifications: NotificationService,
    ) { }

    async contacts(companyCode: string, userId: string, f: InboxFilterDto) {
        const { scope } = await this.scopes.actor(userId);
        const text = f.search ? { contains: f.search, mode: "insensitive" as const } : null;
        const rows = await this.prisma.whatsAppContact.findMany({
            where: { AND: [{ company: { code: companyCode } }, contactScope(scope), f.needsReply ? { needsReply: true } : {}, text ? { OR: [{ phone: text }, { profileName: text }, { resident: { is: { name: text } } }, { staff: { is: { name: text } } }] } : {}] },
            orderBy: [{ needsReply: "desc" }, { updatedAt: "desc" }],
            take: LIST,
            include: { ...WHO, messages: { where: { workRequestCode: { not: null } }, orderBy: { createdAt: "desc" }, take: 1, select: { workRequestId: true, workRequestCode: true } } },
        });
        return rows.map((c) => ({ ...this.row(c), lastRequest: c.messages[0] ?? null }));
    }

    async conversation(companyCode: string, userId: string, id: string) {
        const c = await this.find(companyCode, userId, id);
        const messages = await this.prisma.whatsAppMessage.findMany({ where: { contactId: id }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: MESSAGES, select: { id: true, direction: true, kind: true, body: true, payload: true, mediaStored: true, status: true, error: true, workRequestId: true, workRequestCode: true, sentByName: true, createdAt: true } });
        await this.audit.log(this.prisma, { action: "DOWNLOAD", entityType: AUDIT_ENTITY.whatsAppContact, entityId: id, entityCode: c.resident?.name ?? c.staff?.name ?? "Unknown number", summary: `Opened the WhatsApp conversation with ${c.resident?.name ?? c.staff?.name ?? "an unknown number"}`, places: [{ buildingId: c.resident?.buildingId }] });
        return {
            ...this.row(c),
            messages: messages.reverse().map(({ payload, mediaStored, ...m }) => ({ ...m, hasPhoto: !!mediaStored, buttons: m.direction === "OUT" ? ((payload as { buttons?: { id: string; title: string }[] } | null)?.buttons ?? []) : [] })),
        };
    }

    async photo(companyCode: string, userId: string, contactId: string, messageId: string) {
        await this.find(companyCode, userId, contactId);
        const m = await this.prisma.whatsAppMessage.findFirst({ where: { id: messageId, contactId, mediaStored: { not: null } }, select: { mediaStored: true, mediaMime: true } });
        if (!m) throw new NotFoundException("Photo not found");
        return { bytes: await this.storage.read(m.mediaStored!), mimeType: m.mediaMime!, fileName: `whatsapp.${m.mediaStored!.split(".").at(-1)}` };
    }

    async reply(companyCode: string, userId: string, id: string, text: string) {
        const actor = await this.scopes.actor(userId);
        const c = await this.find(companyCode, userId, id);
        if (!windowOpen(c.lastInboundAt)) throw new ConflictException("WhatsApp allows free messages only within 24 hours of their last message — call them, or wait until they write again");
        const company = await this.prisma.company.findUniqueOrThrow({ where: { code: companyCode }, select: { name: true } });
        const message = await this.prisma.$transaction(async (tx) => {
            const m = await this.sender.queue(tx, c, { kind: "text", text }, { sentById: actor.userId, sentByName: actor.name });
            await tx.whatsAppContact.update({ where: { id }, data: { needsReply: false, state: "IDLE", stateAt: new Date() } });
            if (c.residentId) {
                await this.notifications.notify(tx, {
                    companyId: c.companyId,
                    type: "office-reply",
                    to: { residentId: c.residentId },
                    // Not the text itself: a locked phone shows notifications to everybody
                    text: { title: `${company.name} answered you`, body: "The office replied to your message on WhatsApp.", titleAr: `رد عليك ${company.name}`, bodyAr: "رد المكتب على رسالتك عبر واتساب." },
                    related: { type: "WhatsAppContact", id },
                });
            }
            await this.audit.log(tx, { action: "CREATE", entityType: AUDIT_ENTITY.whatsAppContact, entityId: id, entityCode: c.resident?.name ?? c.staff?.name ?? "Unknown number", summary: `Replied on WhatsApp to ${c.resident?.name ?? c.staff?.name ?? "an unknown number"}`, places: [{ buildingId: c.resident?.buildingId }] });
            return m;
        });
        const result = await this.sender.sendOne(message.id);
        if (result?.status === "error" && result.permanent) throw new ConflictException(`It could not be sent: ${result.error}`);
        return { ok: true };
    }

    // "Needs an answer" off: somebody called them instead
    async handled(companyCode: string, userId: string, id: string) {
        const c = await this.find(companyCode, userId, id);
        if (!c.needsReply) return { ok: true };
        await this.prisma.$transaction(async (tx) => {
            await tx.whatsAppContact.update({ where: { id }, data: { needsReply: false } });
            await this.audit.log(tx, { action: "UPDATE", entityType: AUDIT_ENTITY.whatsAppContact, entityId: id, entityCode: c.resident?.name ?? c.staff?.name ?? "Unknown number", summary: "Marked a WhatsApp conversation as handled", places: [{ buildingId: c.resident?.buildingId }] });
        });
        return { ok: true };
    }

    async log(companyCode: string, userId: string) {
        const { scope } = await this.scopes.actor(userId);
        const rows = await this.prisma.whatsAppMessage.findMany({ where: { company: { code: companyCode }, contact: { is: contactScope(scope) } }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: LIST, select: { id: true, contactId: true, direction: true, kind: true, status: true, error: true, attempts: true, workRequestId: true, workRequestCode: true, sentByName: true, createdAt: true, contact: { select: { phone: true, resident: { select: { name: true } }, staff: { select: { name: true } } } } } });
        return rows.map(({ contact, ...m }) => ({ ...m, name: contact.resident?.name ?? contact.staff?.name ?? contact.phone }));
    }

    // The webhook address for Meta's page (no secret in it)
    async webhook(companyCode: string) {
        const { brandKey } = await this.prisma.company.findUniqueOrThrow({ where: { code: companyCode }, select: { brandKey: true } });
        return { path: `/api/webhooks/whatsapp/${brandKey}` };
    }

    // ---------- Dev page ----------

    async simulate(companyCode: string, dto: DevMessageDto, photo: UploadedFile | undefined) {
        // The demo environment may use it too (the provider is forced to fake there, Step 45)
        const { provider, enabled } = demoSafe(await this.settings.getSetting(companyCode, "whatsapp"));
        if ((process.env.NODE_ENV === "production" && !isDemoMode()) || provider !== "fake") throw new ForbiddenException("Only for development, with the demo provider");
        if (!enabled) throw new ConflictException("Switch WhatsApp on in the settings first");
        const phone = normalPhone(dto.phone);
        if (!phone) throw new BadRequestException("Write the phone as +974 55123456");
        if (!dto.text && !dto.buttonId && !photo) throw new BadRequestException("Type a message, press a button or choose a photo");
        const { id: companyId } = await this.prisma.company.findUniqueOrThrow({ where: { code: companyCode }, select: { id: true } });
        const metaId = `dev-${randomUUID()}`;
        const kind = photo ? ("image" as const) : dto.buttonId ? ("button" as const) : ("text" as const);
        const checked = photo ? checkUploads([photo], { accepted: ["image"], maxBytes: { image: 5 * MB }, maxCount: 1, existing: 0, noun: "photo", countLabel: "photo" })[0] : null;
        await this.inbound.store(companyId, { metaId, phone, profileName: dto.name, at: new Date(), kind, body: dto.text || dto.buttonId || "", buttonId: dto.buttonId });
        if (checked) await this.prisma.whatsAppMessage.updateMany({ where: { companyId, metaId }, data: { mediaStored: await this.storage.save(`whatsapp/${companyId}`, checked.file.buffer, checked.type.ext), mediaMime: checked.type.mime } });
        const contact = await this.prisma.whatsAppContact.findUniqueOrThrow({ where: { companyId_phone: { companyId, phone } }, select: { id: true } });
        await this.inbound.processDue({ contactId: contact.id });
        const messages = await this.prisma.whatsAppMessage.findMany({ where: { contactId: contact.id }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 30, select: { id: true, direction: true, kind: true, body: true, payload: true, status: true, workRequestCode: true } });
        return { contactId: contact.id, messages: messages.reverse().map(({ payload, ...m }) => ({ ...m, buttons: m.direction === "OUT" ? ((payload as { buttons?: { id: string; title: string }[] } | null)?.buttons ?? []) : [] })) };
    }

    // ---------- Private ----------

    private async find(companyCode: string, userId: string, id: string) {
        const { scope } = await this.scopes.actor(userId);
        const c = await this.prisma.whatsAppContact.findFirst({ where: { AND: [{ id, company: { code: companyCode } }, contactScope(scope)] }, include: WHO });
        if (!c) throw new NotFoundException("Conversation not found");
        return c;
    }

    private row(c: Prisma.WhatsAppContactGetPayload<{ include: typeof WHO }>) {
        return {
            id: c.id,
            phone: c.phone,
            name: c.resident?.name ?? c.staff?.name ?? null, // null = unknown number
            profileName: c.profileName,
            kind: c.resident ? "resident" : c.staff ? "staff" : "unknown",
            residentId: c.residentId,
            place: c.resident ? `${c.resident.unit.number}, ${c.resident.building.name}` : null,
            needsReply: c.needsReply,
            lastInboundAt: c.lastInboundAt,
            canReplyUntil: windowOpen(c.lastInboundAt) ? new Date(c.lastInboundAt!.getTime() + WINDOW_MS) : null,
            updatedAt: c.updatedAt,
        };
    }
}
