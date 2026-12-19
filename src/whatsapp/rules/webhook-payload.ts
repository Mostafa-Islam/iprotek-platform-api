/**
 * File: src/whatsapp/rules/webhook-payload.ts
 * Purpose: Meta's webhook JSON → our messages and delivery states (Step 44), pure and unit-tested. Unknown kinds become "other", unknown
 *          fields are ignored, a broken part is skipped: a new WhatsApp feature never breaks the webhook.
 */
import { z } from "zod";
import { normalPhone } from "./phone-match.js";

export type Incoming = { metaId: string; phone: string; profileName: string | null; at: Date; kind: "text" | "button" | "image" | "other"; body: string; buttonId?: string; mediaId?: string };
export type Delivery = { metaId: string; status: "SENT" | "DELIVERED" | "READ" | "FAILED"; error: string | null };

const message = z.object({
    id: z.string().min(1).max(200),
    from: z.string(),
    timestamp: z.string(),
    type: z.string(),
    text: z.object({ body: z.string() }).optional(),
    image: z.object({ id: z.string(), caption: z.string().optional() }).optional(),
    interactive: z.object({ button_reply: z.object({ id: z.string(), title: z.string() }).optional() }).optional(),
    button: z.object({ text: z.string(), payload: z.string().optional() }).optional(), // answer to a template button
});
const status = z.object({ id: z.string(), status: z.enum(["sent", "delivered", "read", "failed"]), errors: z.array(z.object({ code: z.number() })).optional() });
const change = z.object({ value: z.object({ metadata: z.object({ phone_number_id: z.string() }), contacts: z.array(z.object({ wa_id: z.string(), profile: z.object({ name: z.string() }).optional() })).optional(), messages: z.array(z.unknown()).optional(), statuses: z.array(z.unknown()).optional() }) });
const payload = z.object({ entry: z.array(z.object({ changes: z.array(z.unknown()) })) });

const MAX_TEXT = 4_000;

// Only what is for this phone number id (one Meta app can serve several numbers)
export function readWebhook(body: unknown, phoneNumberId: string): { messages: Incoming[]; deliveries: Delivery[] } {
    const out = { messages: [] as Incoming[], deliveries: [] as Delivery[] };
    const root = payload.safeParse(body);
    if (!root.success) return out;
    for (const raw of root.data.entry.flatMap((e) => e.changes)) {
        const c = change.safeParse(raw);
        if (!c.success || c.data.value.metadata.phone_number_id !== phoneNumberId) continue;
        const { contacts = [], messages = [], statuses = [] } = c.data.value;
        for (const rawMessage of messages) {
            const m = message.safeParse(rawMessage);
            const phone = m.success ? normalPhone(`+${m.data.from}`) : null;
            if (!m.success || !phone) continue;
            const seconds = Number(m.data.timestamp);
            const base = { metaId: m.data.id, phone, profileName: contacts.find((x) => x.wa_id === m.data.from)?.profile?.name.slice(0, 100) ?? null, at: Number.isFinite(seconds) ? new Date(seconds * 1000) : new Date() };
            const { text, image, interactive, button } = m.data;
            if (text) out.messages.push({ ...base, kind: "text", body: text.body.slice(0, MAX_TEXT) });
            else if (interactive?.button_reply) out.messages.push({ ...base, kind: "button", body: interactive.button_reply.title, buttonId: interactive.button_reply.id });
            else if (button) out.messages.push({ ...base, kind: "text", body: button.text.slice(0, MAX_TEXT) });
            else if (image) out.messages.push({ ...base, kind: "image", body: (image.caption ?? "").slice(0, MAX_TEXT), mediaId: image.id });
            else out.messages.push({ ...base, kind: "other", body: `[${m.data.type.slice(0, 30)}]` });
        }
        for (const rawStatus of statuses) {
            const s = status.safeParse(rawStatus);
            if (s.success) out.deliveries.push({ metaId: s.data.id, status: s.data.status.toUpperCase() as Delivery["status"], error: s.data.errors?.[0] ? `Not delivered (code ${s.data.errors[0].code})` : null });
        }
    }
    return out;
}
