/**
 * File: src/whatsapp/whatsapp-inbound.service.ts
 * Purpose: The incoming side (Step 44):
 *          - receive(): the webhook. Checks the signature over the raw bytes, stores the messages (Meta's id is unique: the same one twice
 *            = one row) and answers at once. Nothing is logged but counts
 *          - processDue(): one message after the other: who is it NOW (phone), the conversation rules, then the effect. A stranger gets one
 *            polite answer an hour and never makes a request
 *          - effects run as that person (audit "RESIDENT <name>"): requests through the core ModuleLinks, the status list through the core
 *            ResidentToolRegistry, free text through the assistant (same tools, same confirmation)
 */
import { HttpException, Injectable, Logger, NotFoundException, UnauthorizedException } from "@nestjs/common";
import { timingSafeEqual } from "node:crypto";
import { runAs } from "../audit/audit-context.js";
import { withCodeRetry } from "../common/codes.js";
import { localDay } from "../common/slots/slot-rules.js";
import { detectFileType } from "../common/storage/file-type.js";
import { StorageService } from "../common/storage/storage.service.js";
import { MB } from "../common/storage/uploads.js";
import { addMinutes } from "../email/email-rules.js";
import type { Prisma, WhatsAppContact, WhatsAppMessage } from "../generated/prisma/client.js";
import type { OutMessage } from "../integrations/whatsapp/whatsapp-provider.js";
import { ModuleLinks, type LinkPlace, type NewWorkRequest } from "../module-links/module-links.js";
import { PrismaService } from "../prisma/prisma.service.js";
import { ResidentToolRegistry, type ReadTool, type ToolContext } from "../resident-tools/resident-tools.js";
import { SecretsService } from "../secrets/secrets.service.js";
import { SettingsService } from "../settings/settings.service.js";
import { SubscriptionsService } from "../subscriptions/subscriptions.service.js";
import { step, type Data, type Effect, type Input, type Locale, type Place, type State } from "./rules/conversation-rules.js";
import { readWebhook, type Incoming } from "./rules/webhook-payload.js";
import { signatureOk } from "./rules/webhook-signature.js";
import { confirmButtons, detailsText, say, sayReply, statusText } from "./rules/whatsapp-texts.js";
import { WhatsAppAccountsService, type Account, type Person } from "./whatsapp-accounts.service.js";
import { WhatsAppSenderService } from "./whatsapp-sender.service.js";

const BATCH = 50;
const CLAIM_MINUTES = 5;
const MAX_TRIES = 3;
const OFFICE_TALKS_MS = 2 * 60 * 60 * 1000;
const STRANGER_ANSWER_MS = 60 * 60 * 1000;
const MAX_PLACES = 20;
const MAX_PHOTO = 5 * MB;

type Known = Exclude<Person, { kind: "unknown" }>;
type PlaceOption = Place & { where: LinkPlace; residentId: string | null };
type Result = { messages: OutMessage[]; request?: { id: string; code: string }; next?: { state: State; data: Data }; needsReply?: boolean };

@Injectable()
export class WhatsAppInboundService {
    private readonly logger = new Logger("WhatsApp");

    constructor(
        private readonly prisma: PrismaService,
        private readonly accounts: WhatsAppAccountsService,
        private readonly sender: WhatsAppSenderService,
        private readonly secrets: SecretsService,
        private readonly settings: SettingsService,
        private readonly subscriptions: SubscriptionsService,
        private readonly storage: StorageService,
        private readonly links: ModuleLinks, // core: work requests, the assistant
        private readonly tools: ResidentToolRegistry, // core: "my requests"
    ) { }

    // ---------- Webhook ----------

    // GET: Meta checks the address once, with the token the office typed on both sides
    async verify(key: string, query: Record<string, unknown>): Promise<string> {
        const company = await this.companyOf(key);
        const expected = await this.secrets.read(company.id, "whatsapp.verifyToken");
        const token = typeof query["hub.verify_token"] === "string" ? query["hub.verify_token"] : "";
        const same = !!expected && expected.length === token.length && timingSafeEqual(Buffer.from(expected), Buffer.from(token));
        if (query["hub.mode"] !== "subscribe" || !same) throw new UnauthorizedException("Wrong verify token");
        return typeof query["hub.challenge"] === "string" ? query["hub.challenge"].slice(0, 200) : "";
    }

    // POST: 401 without a valid signature; otherwise always 200 and fast
    async receive(key: string, raw: Buffer | undefined, signature: string | undefined, body: unknown): Promise<{ received: number }> {
        const company = await this.companyOf(key);
        if (!signatureOk(raw, signature, await this.secrets.read(company.id, "whatsapp.appSecret"))) throw new UnauthorizedException("Wrong signature");
        const { phoneNumberId, enabled } = await this.settings.getSetting(company.code, "whatsapp");
        if (!enabled || !phoneNumberId) return { received: 0 };
        const { messages, deliveries } = readWebhook(body, phoneNumberId);
        let received = 0;
        for (const m of messages) if (await this.store(company.id, m)) received++;
        // States only go forward: a late "sent" never hides a "read"
        const before = { SENT: ["QUEUED"], DELIVERED: ["QUEUED", "SENT"], READ: ["QUEUED", "SENT", "DELIVERED"], FAILED: ["QUEUED", "SENT"] } as const;
        for (const d of deliveries) await this.prisma.whatsAppMessage.updateMany({ where: { companyId: company.id, metaId: d.metaId, direction: "OUT", status: { in: [...before[d.status]] } }, data: { status: d.status, nextAttemptAt: null, ...(d.error ? { error: d.error } : {}) } });
        return { received };
    }

    // One message + its contact. false = we already have it
    async store(companyId: string, m: Incoming): Promise<boolean> {
        const contact = await this.prisma.whatsAppContact.upsert({ where: { companyId_phone: { companyId, phone: m.phone } }, create: { companyId, phone: m.phone, profileName: m.profileName }, update: m.profileName ? { profileName: m.profileName } : {}, select: { id: true } });
        const payload = m.buttonId ? { buttonId: m.buttonId } : m.mediaId ? { mediaId: m.mediaId } : undefined;
        const saved = await this.prisma.whatsAppMessage.createMany({ data: [{ companyId, contactId: contact.id, direction: "IN", metaId: m.metaId, kind: m.kind, body: m.body, payload, status: "RECEIVED", nextAttemptAt: new Date() }], skipDuplicates: true });
        if (saved.count === 0) return false;
        // The 24-hour window starts with THEIR message, not with ours
        const at = m.at > new Date() ? new Date() : m.at;
        await this.prisma.whatsAppContact.updateMany({ where: { id: contact.id, OR: [{ lastInboundAt: null }, { lastInboundAt: { lt: at } }] }, data: { lastInboundAt: at } });
        return true;
    }

    // ---------- Job ----------

    async processDue(only: Prisma.WhatsAppMessageWhereInput = {}): Promise<number> {
        const due = await this.prisma.whatsAppMessage.findMany({ where: { AND: [{ direction: "IN", status: "RECEIVED", nextAttemptAt: { lte: new Date() } }, only] }, orderBy: [{ createdAt: "asc" }, { id: "asc" }], take: BATCH, select: { id: true } });
        for (const { id } of due) {
            const now = new Date();
            const claimed = await this.prisma.whatsAppMessage.updateMany({ where: { id, status: "RECEIVED", nextAttemptAt: { lte: now } }, data: { nextAttemptAt: addMinutes(now, CLAIM_MINUTES), attempts: { increment: 1 } } });
            if (claimed.count === 0) continue;
            const message = await this.prisma.whatsAppMessage.findUniqueOrThrow({ where: { id }, include: { contact: true, company: { select: { code: true } } } });
            try {
                await this.handle(message.company.code, message, message.contact);
            } catch (e) {
                this.logger.error(`${id}: ${e instanceof Error ? e.message : String(e)}`);
                if (message.attempts >= MAX_TRIES) await this.prisma.whatsAppMessage.update({ where: { id }, data: { status: "FAILED", error: "It could not be processed", nextAttemptAt: null } });
            }
        }
        return due.length;
    }

    private async handle(companyCode: string, message: WhatsAppMessage, contact: WhatsAppContact) {
        const account = await this.accounts.open(companyCode);
        if (!account) return this.finish(message.id, contact.id, { data: { status: "PROCESSED", error: "WhatsApp is switched off" } });
        const person = await this.accounts.personOf(contact.companyId, contact.phone);
        const now = new Date();

        // ---------- A stranger: a polite answer, at most one an hour; no request, no data ----------
        if (person.kind === "unknown") {
            const told = (contact.stateData as { toldAt?: string }).toldAt;
            const tell = !told || now.getTime() - Date.parse(told) > STRANGER_ANSWER_MS;
            const locale: Locale = /[؀-ۿ]/.test(message.body) ? "ar" : "en";
            return this.finish(message.id, contact.id, {
                replies: tell ? [{ kind: "text", text: say("unknown", locale, { company: account.company.name }) }] : [],
                contact: { residentId: null, staffId: null, state: "IDLE", stateData: tell ? { toldAt: now.toISOString() } : (contact.stateData as Prisma.InputJsonValue), stateAt: now },
            });
        }

        // ---------- The rules ----------
        const places = await this.placesOf(contact.companyId, person);
        const data = contact.stateData as Data;
        const assistant = person.kind === "resident" ? await this.links.get("assistant", companyCode) : null;
        const officeTalking = (await this.prisma.whatsAppMessage.count({ where: { contactId: contact.id, sentById: { not: null }, createdAt: { gt: new Date(now.getTime() - OFFICE_TALKS_MS) } } })) > 0;
        const photo = message.kind === "image" ? await this.fetchPhoto(account, message) : null;
        const input: Input =
            message.kind === "button" ? { kind: "button", id: (message.payload as { buttonId?: string } | null)?.buttonId ?? "" } : message.kind === "image" && photo ? { kind: "image", caption: message.body, messageId: message.id } : message.kind === "text" || (message.kind === "image" && message.body.trim()) ? { kind: "text", text: message.body } : { kind: "other" };
        const s = step(contact.state as State, contact.stateAt, data, input, { places, assistant: !!assistant && (await assistant.ready(companyCode)), officeTalking }, now);
        const locale: Locale = s.data.locale ?? (person.kind === "resident" ? person.locale : null) ?? "en";
        const replies: OutMessage[] = s.replies.map((r) => {
            const { text, buttons } = sayReply(r, locale, account.company.name);
            return buttons.length ? { kind: "buttons", text, buttons } : { kind: "text", text };
        });

        // ---------- The effect, as this person ----------
        let result: Result = { messages: [] };
        if (s.effect) {
            const effect = s.effect;
            const who = { type: person.kind === "resident" ? ("RESIDENT" as const) : ("STAFF" as const), userId: person.userId, name: person.name, companyId: contact.companyId, companyCode };
            try {
                result = await runAs(who, () => this.carryOut(effect, { companyCode, companyId: contact.companyId, person, places, locale }));
            } catch (e) {
                // A rule said no ("fully booked") → they hear it; anything else only goes to our log
                if (!(e instanceof HttpException)) this.logger.error(`${effect.type}: ${e instanceof Error ? e.message : String(e)}`);
                result = { messages: [{ kind: "text", text: e instanceof HttpException ? e.message : say("failed", locale) }] };
            }
        }
        const next = result.next ?? { state: s.state, data: s.data };
        await this.finish(message.id, contact.id, {
            data: result.request ? { status: "PROCESSED", workRequestId: result.request.id, workRequestCode: result.request.code } : undefined,
            replies: [...replies, ...result.messages],
            contact: { residentId: person.kind === "resident" ? person.homes[0].residentId : null, staffId: person.kind === "staff" ? person.id : null, state: next.state, stateData: { ...next.data, locale } as Prisma.InputJsonValue, stateAt: now, ...(result.needsReply ? { needsReply: true } : {}) },
        });
    }

    // ---------- Effects ----------

    private async carryOut(effect: Effect, c: { companyCode: string; companyId: string; person: Known; places: PlaceOption[]; locale: Locale }): Promise<Result> {
        const text = (words: string): OutMessage => ({ kind: "text", text: words });
        switch (effect.type) {
            case "create-request": {
                const place = c.places.find((p) => p.id === effect.placeId)!; // the rules checked it against the same list
                const created = await this.createRequest(c, place, { title: titleOf(effect.description), description: effect.description, kind: "PROBLEM" }, effect.photoMessageId);
                return { messages: [text(say("created", c.locale, { code: created.code }))], request: created };
            }
            case "office": {
                const place = c.places[0];
                if (!place) return { messages: [text(say("nowhere", c.locale))], needsReply: true };
                const created = await this.createRequest(c, place, { title: `Question: ${titleOf(effect.text)}`, description: effect.text, kind: "ENQUIRY" });
                return { messages: [text(say("officeDone", c.locale, { code: created.code }))], request: created, needsReply: true };
            }
            case "status":
                return { messages: [text(await this.statusList(c))] };
            case "leave-to-office":
                return { messages: [], needsReply: true };
            case "assistant": {
                const assistant = await this.links.get("assistant", c.companyCode);
                if (!assistant || c.person.kind !== "resident") return { messages: [text(say("failed", c.locale))] };
                const { homes, userId, permissions } = c.person;
                const reply = await assistant.answer({ companyCode: c.companyCode, homes, userId, permissions, locale: c.locale, text: effect.text });
                if (!reply.action || !reply.conversationId) return { messages: [text(reply.text)] };
                // The card: the server's own details, then yes / no
                return {
                    messages: [text(reply.text), { kind: "buttons", text: say("actionCard", c.locale, { details: detailsText(reply.action.details, c.locale) }), buttons: confirmButtons(c.locale) }],
                    next: { state: "ACTION_CONFIRM", data: { locale: c.locale, action: { id: reply.action.id, conversationId: reply.conversationId } } },
                };
            }
            case "confirm-action": {
                const assistant = await this.links.get("assistant", c.companyCode);
                if (!assistant || c.person.kind !== "resident") return { messages: [text(say("failed", c.locale))] };
                const { homes, userId, permissions } = c.person;
                const done = await assistant.confirm({ companyCode: c.companyCode, homes, userId, permissions, locale: c.locale }, effect.action.conversationId, effect.action.id);
                return { messages: [text(done.text)] };
            }
        }
    }

    private async createRequest(c: { companyCode: string; companyId: string; person: Known }, place: PlaceOption, request: Pick<NewWorkRequest, "title" | "description" | "kind">, photoMessageId?: string) {
        const maintenance = await this.links.get("maintenance", c.companyCode);
        if (!maintenance) throw new Error("The company has no Asset & Maintenance module");
        const { person } = c;
        const home = person.kind === "resident" ? (person.homes.find((h) => h.residentId === place.residentId) ?? person.homes[0]) : null;
        const photo = photoMessageId ? await this.copyPhoto(c.companyId, photoMessageId) : undefined;
        try {
            return await withCodeRetry(() =>
                this.prisma.$transaction((tx) =>
                    maintenance.createWorkRequest(tx, { ...place.where, companyId: c.companyId, ...request, source: "WHATSAPP", resident: home && { id: home.residentId, name: home.name, userId: home.userId }, requesterName: home?.name ?? person.name, ...(person.kind === "staff" ? { staff: { id: person.id, userId: person.userId } } : {}), photo }),
                ),
            );
        } catch (e) {
            if (photo) await this.storage.removeQuietly([photo.storedName]);
            throw e;
        }
    }

    private async statusList(c: { companyCode: string; companyId: string; person: Known; locale: Locale }): Promise<string> {
        let open: { code: string; title: string; status: string }[];
        if (c.person.kind === "resident") {
            const { timezone } = await this.settings.getSetting(c.companyCode, "general");
            const ctx: ToolContext = { companyCode: c.companyCode, companyId: c.companyId, channel: "WHATSAPP", homes: c.person.homes, userId: c.person.userId, permissions: c.person.permissions, showAmounts: false, timeZone: timezone, today: localDay(new Date(), timezone) };
            const tool = this.tools.available(ctx, await this.subscriptions.activeModules(c.companyCode)).find((t): t is ReadTool => t.name === "my_work_requests" && t.kind === "read");
            open = ((await tool?.run(ctx, {})) as ((typeof open)[number] & { open: boolean })[] | undefined)?.filter((r) => r.open) ?? [];
        } else {
            const rows = await this.prisma.workRequest.findMany({ where: { companyId: c.companyId, requesterStaffId: c.person.id, status: { in: ["SUBMITTED", "APPROVED"] } }, orderBy: { createdAt: "desc" }, take: 20, select: { requestNumber: true, title: true, status: true } });
            open = rows.map((r) => ({ code: r.requestNumber, title: r.title, status: r.status }));
        }
        return open.length ? say("statusList", c.locale, { list: open.slice(0, 10).map((r) => `• ${r.code} — ${r.title}: ${statusText(r.status, c.locale)}`).join("\n") }) : say("statusNone", c.locale);
    }

    // ---------- Places ----------

    // A resident: their own units first, then the common areas of their buildings. Staff: their buildings, then the common areas there
    private async placesOf(companyId: string, person: Known): Promise<PlaceOption[]> {
        const buildingIds = person.kind === "resident" ? [...new Set(person.homes.map((h) => h.buildingId))] : person.buildingIds;
        if (buildingIds.length === 0) return [];
        const own: PlaceOption[] =
            person.kind === "resident"
                ? person.homes.map((h) => ({ id: h.unitId, label: `${h.unitNumber}, ${h.buildingName}`, where: { buildingId: h.buildingId, levelId: h.levelId, unitId: h.unitId }, residentId: h.residentId }))
                : (await this.prisma.building.findMany({ where: { companyId, id: { in: buildingIds } }, orderBy: { name: "asc" }, select: { id: true, name: true } })).map((b) => ({ id: b.id, label: b.name, where: { buildingId: b.id, levelId: null, unitId: null }, residentId: null }));
        const areas = await this.prisma.unit.findMany({ where: { companyId, buildingId: { in: buildingIds }, category: "AREA" }, orderBy: [{ building: { name: "asc" } }, { number: "asc" }], take: MAX_PLACES, select: { id: true, number: true, type: true, levelId: true, buildingId: true, building: { select: { name: true } } } });
        const named = areas.map((a) => ({ id: a.id, label: `${a.type.charAt(0).toUpperCase()}${a.type.slice(1).replace(/[-_]/g, " ")} ${a.number}, ${a.building.name}`, where: { buildingId: a.buildingId, levelId: a.levelId, unitId: a.id }, residentId: person.kind === "resident" ? (person.homes.find((h) => h.buildingId === a.buildingId)?.residentId ?? null) : null }));
        return [...new Map([...own, ...named].map((p) => [p.id, p])).values()].slice(0, MAX_PLACES);
    }

    // ---------- Pictures ----------

    // The bytes decide what it is (JPG / PNG / WebP, 5 MB); kept with the message for the inbox
    private async fetchPhoto(account: Account, message: WhatsAppMessage): Promise<boolean> {
        if (message.mediaStored) return true;
        const mediaId = (message.payload as { mediaId?: string } | null)?.mediaId;
        const bytes = mediaId ? await account.provider.media(account.account, mediaId) : null;
        const type = bytes && bytes.length <= MAX_PHOTO ? detectFileType(bytes, ["image"]) : null;
        if (!bytes || !type) return false;
        const stored = await this.storage.save(`whatsapp/${message.companyId}`, bytes, type.ext);
        await this.prisma.whatsAppMessage.update({ where: { id: message.id }, data: { mediaStored: stored, mediaMime: type.mime } });
        return true;
    }

    // The request gets its own copy: deleting one never breaks the other
    private async copyPhoto(companyId: string, messageId: string) {
        const m = await this.prisma.whatsAppMessage.findFirst({ where: { id: messageId, companyId }, select: { mediaStored: true, mediaMime: true } });
        if (!m?.mediaStored) return undefined;
        const bytes = await this.storage.read(m.mediaStored);
        const ext = m.mediaStored.split(".").at(-1)!;
        return { fileName: `whatsapp.${ext}`, storedName: await this.storage.save(`work-requests/${companyId}`, bytes, ext), mimeType: m.mediaMime!, size: bytes.length };
    }

    // ---------- Private ----------

    // Message done + next state + replies, all or nothing; then send
    private async finish(messageId: string, contactId: string, o: { data?: Prisma.WhatsAppMessageUncheckedUpdateInput; replies?: OutMessage[]; contact?: Prisma.WhatsAppContactUncheckedUpdateInput }) {
        await this.prisma.$transaction(async (tx) => {
            await tx.whatsAppMessage.update({ where: { id: messageId }, data: { status: "PROCESSED", nextAttemptAt: null, ...o.data } });
            const contact = await tx.whatsAppContact.update({ where: { id: contactId }, data: o.contact ?? {}, select: { id: true, companyId: true } });
            for (const reply of o.replies ?? []) await this.sender.queue(tx, contact, reply);
        });
        if (o.replies?.length) await this.sender.sendDue({ contactId });
    }

    // The random key of the address (Company.brandKey). Unknown, suspended or without the module → the same 404
    private async companyOf(key: string) {
        const company = /^[0-9a-f-]{36}$/i.test(key) ? await this.prisma.company.findFirst({ where: { brandKey: key, status: "ACTIVE" }, select: { id: true, code: true } }) : null;
        if (!company || !(await this.subscriptions.hasModule(company.code, "whatsapp"))) throw new NotFoundException("Not found");
        return company;
    }
}

const titleOf = (text: string) => text.replace(/\s+/g, " ").trim().slice(0, 80);
