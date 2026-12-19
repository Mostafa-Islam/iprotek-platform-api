/**
 * File: src/integrations/whatsapp/meta-cloud.provider.ts
 * Purpose: WhatsApp Cloud API of Meta, with plain fetch (Step 44). The company's phone number id and access token are given by the caller
 *          (encrypted core secrets). Never throws; logs only the status and Meta's error code — no numbers, texts or tokens.
 *          A picture is fetched in two steps (its address, then the bytes) and only from Meta's own hosts, at most 6 MB.
 */
import { Injectable, Logger } from "@nestjs/common";
import { randomUUID } from "node:crypto";
import type { OutMessage, SendResult, WhatsAppAccount, WhatsAppProvider } from "./whatsapp-provider.js";

const GRAPH = `https://graph.facebook.com/${process.env.WHATSAPP_GRAPH_VERSION?.trim() || "v23.0"}`;
const TIMEOUT_MS = 15_000;
const MAX_MEDIA_BYTES = 6 * 1024 * 1024;
const MEDIA_HOST = /(^|\.)(fbsbx\.com|facebook\.com|fbcdn\.net|whatsapp\.net)$/;

// Our message → the body of POST /<phone number id>/messages
export function toMetaBody(to: string, m: OutMessage): object {
    const base = { messaging_product: "whatsapp", recipient_type: "individual", to: to.replace(/^\+/, "") };
    if (m.kind === "text") return { ...base, type: "text", text: { body: m.text.slice(0, 4096), preview_url: false } };
    if (m.kind === "buttons") return { ...base, type: "interactive", interactive: { type: "button", body: { text: m.text.slice(0, 1024) }, action: { buttons: m.buttons.slice(0, 3).map((b) => ({ type: "reply", reply: { id: b.id, title: b.title.slice(0, 20) } })) } } };
    return { ...base, type: "template", template: { name: m.name, language: { code: m.language }, components: m.values.length ? [{ type: "body", parameters: m.values.map((text) => ({ type: "text", text })) }] : [] } };
}

@Injectable()
export class MetaCloudProvider implements WhatsAppProvider {
    private readonly logger = new Logger("WhatsApp");

    async send(account: WhatsAppAccount, to: string, message: OutMessage): Promise<SendResult> {
        try {
            const res = await fetch(`${GRAPH}/${encodeURIComponent(account.phoneNumberId)}/messages`, {
                method: "POST",
                headers: { authorization: `Bearer ${account.accessToken}`, "content-type": "application/json" },
                body: JSON.stringify(toMetaBody(to, message)),
                signal: AbortSignal.timeout(TIMEOUT_MS),
            });
            const json = (await res.json().catch(() => null)) as { messages?: { id?: string }[]; error?: { code?: number } } | null;
            const metaId = json?.messages?.[0]?.id;
            if (res.ok && metaId) return { status: "sent", metaId };
            const error = `WhatsApp answered ${res.status}${json?.error?.code ? ` (code ${json.error.code})` : ""}`;
            this.logger.warn(error);
            // 429 and 5xx pass; other answers stay the same however often we ask
            return { status: "error", error, permanent: res.status >= 400 && res.status < 500 && res.status !== 429 };
        } catch (e) {
            this.logger.warn(`WhatsApp can't be reached: ${e instanceof Error ? e.name : "error"}`);
            return { status: "error", error: "WhatsApp can't be reached", permanent: false };
        }
    }

    async media(account: WhatsAppAccount, mediaId: string): Promise<Buffer | null> {
        const headers = { authorization: `Bearer ${account.accessToken}` };
        try {
            const info = (await (await fetch(`${GRAPH}/${encodeURIComponent(mediaId)}`, { headers, signal: AbortSignal.timeout(TIMEOUT_MS) })).json()) as { url?: string; file_size?: number };
            if (!info.url || (info.file_size ?? 0) > MAX_MEDIA_BYTES) return null;
            const url = new URL(info.url);
            if (url.protocol !== "https:" || !MEDIA_HOST.test(url.hostname)) return null; // the token never goes anywhere else
            const res = await fetch(url, { headers, signal: AbortSignal.timeout(TIMEOUT_MS), redirect: "error" });
            if (!res.ok) return null;
            const bytes = Buffer.from(await res.arrayBuffer());
            return bytes.length <= MAX_MEDIA_BYTES ? bytes : null;
        } catch (e) {
            this.logger.warn(`A picture can't be read: ${e instanceof Error ? e.name : "error"}`);
            return null;
        }
    }
}

// Development and tests: everything "arrives"; pictures come from the dev page (already stored)
@Injectable()
export class FakeWhatsAppProvider implements WhatsAppProvider {
    send(): Promise<SendResult> {
        return Promise.resolve({ status: "sent", metaId: `fake-${randomUUID()}` });
    }

    media(): Promise<Buffer | null> {
        return Promise.resolve(null);
    }
}
