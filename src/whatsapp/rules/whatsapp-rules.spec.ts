/**
 * File: src/whatsapp/rules/whatsapp-rules.spec.ts
 * Purpose: Signature, phone numbers, Meta's JSON, the body we send, texts in both languages.
 */
import { toMetaBody } from "../../integrations/whatsapp/meta-cloud.provider.js";
import { normalPhone } from "./phone-match.js";
import { readWebhook } from "./webhook-payload.js";
import { signatureOk, signBody } from "./webhook-signature.js";
import { confirmButtons, sayReply, statusText } from "./whatsapp-texts.js";

describe("webhook signature", () => {
    const raw = Buffer.from('{"a": 1,  "b":"مرحبا"}');

    it("accepts the raw bytes signed with the app secret", () => {
        expect(signatureOk(raw, signBody(raw, "secret"), "secret")).toBe(true);
        expect(signatureOk(raw, signBody(raw, "secret").toUpperCase().replace("SHA256", "sha256"), "secret")).toBe(true);
    });

    it("refuses another secret, a changed or re-written body, and missing parts", () => {
        const good = signBody(raw, "secret");
        expect(signatureOk(raw, good, "other")).toBe(false);
        expect(signatureOk(Buffer.from(JSON.stringify(JSON.parse(raw.toString()))), good, "secret")).toBe(false);
        for (const header of [undefined, "", "sha256=", "sha1=abc", good.slice(0, -1), `${good}0`]) expect(signatureOk(raw, header, "secret")).toBe(false);
        expect(signatureOk(raw, good, null)).toBe(false);
        expect(signatureOk(undefined, good, "secret")).toBe(false);
    });
});

describe("normalPhone", () => {
    it("gives every way to write a Qatar number the same form", () => {
        for (const text of ["+974 55123456", "97455123456", "+97455123456", "0097455123456", "5512 3456", "55123456", "+974-5512-3456", "٥٥١٢٣٤٥٦"]) expect(normalPhone(text)).toBe("+97455123456");
    });

    it("keeps other countries, refuses what isn't a number", () => {
        expect(normalPhone("+44 7911 123456")).toBe("+447911123456");
        for (const text of ["", "hello", "+974 1234", "123", "+974 551234567", "+0055123456789", "55123456 ext 2"]) expect(normalPhone(text)).toBeNull();
    });
});

describe("readWebhook", () => {
    const wrap = (value: object) => ({ object: "whatsapp_business_account", entry: [{ id: "1", changes: [{ field: "messages", value: { messaging_product: "whatsapp", metadata: { phone_number_id: "42" }, ...value } }] }] });
    const base = { id: "wamid.1", from: "97455123456", timestamp: "1797500000" };

    it("reads texts, buttons, pictures and unknown kinds", () => {
        const { messages } = readWebhook(
            wrap({
                contacts: [{ wa_id: "97455123456", profile: { name: "Sara" } }],
                messages: [
                    { ...base, type: "text", text: { body: "Hi" } },
                    { ...base, id: "wamid.2", type: "interactive", interactive: { type: "button_reply", button_reply: { id: "report", title: "Report a problem" } } },
                    { ...base, id: "wamid.3", type: "image", image: { id: "m1", caption: "Leak", mime_type: "image/jpeg" } },
                    { ...base, id: "wamid.4", type: "sticker", sticker: {} },
                ],
            }),
            "42",
        );
        expect(messages.map((m) => [m.kind, m.body])).toEqual([["text", "Hi"], ["button", "Report a problem"], ["image", "Leak"], ["other", "[sticker]"]]);
        expect(messages[0]).toMatchObject({ phone: "+97455123456", profileName: "Sara", metaId: "wamid.1" });
        expect(messages[1].buttonId).toBe("report");
        expect(messages[2].mediaId).toBe("m1");
    });

    it("reads delivery states, and ignores another number, broken parts and nonsense", () => {
        expect(readWebhook(wrap({ statuses: [{ id: "wamid.9", status: "failed", errors: [{ code: 131047, title: "x" }] }, { id: "a", status: "strange" }] }), "42").deliveries).toEqual([{ metaId: "wamid.9", status: "FAILED", error: "Not delivered (code 131047)" }]);
        expect(readWebhook(wrap({ messages: [{ ...base, type: "text", text: { body: "Hi" } }] }), "43").messages).toEqual([]);
        expect(readWebhook(wrap({ messages: [{ type: "text" }, { ...base, type: "text", text: { body: "ok" } }] }), "42").messages).toHaveLength(1);
        for (const body of [null, {}, "x", { entry: [{}] }]) expect(readWebhook(body, "42")).toEqual({ messages: [], deliveries: [] });
    });
});

describe("messages we send", () => {
    it("have Meta's form", () => {
        expect(toMetaBody("+97455123456", { kind: "text", text: "Hi" })).toMatchObject({ to: "97455123456", type: "text", text: { body: "Hi" } });
        expect(toMetaBody("+1", { kind: "buttons", text: "x", buttons: Array.from({ length: 5 }, (_, i) => ({ id: `${i}`, title: "A title that is much too long" })) })).toMatchObject({ interactive: { action: { buttons: [{ reply: { id: "0", title: "A title that is much" } }, {}, {}] } } });
        expect(toMetaBody("+1", { kind: "template", name: "request_done", language: "en", values: ["WR-1"] })).toMatchObject({ type: "template", template: { name: "request_done", language: { code: "en" }, components: [{ parameters: [{ text: "WR-1" }] }] } });
    });
});

describe("texts", () => {
    it("fill in the values and keep button titles within 20 characters", () => {
        for (const locale of ["en", "ar"] as const) {
            const { text, buttons } = sayReply({ key: "menu", buttons: ["report", "status", "office"] }, locale, "IMS");
            expect(text).toContain("IMS");
            for (const b of [...buttons, ...confirmButtons(locale), ...sayReply({ key: "askPhoto", buttons: ["skip"] }, locale, "").buttons]) expect(b.title.length).toBeLessThanOrEqual(20);
        }
        expect(sayReply({ key: "confirm", vars: { description: "Leak {company}", place: "U-1", photo: "0" } }, "en", "IMS").text).toContain("Photo: no");
        expect(statusText("IN_PROGRESS", "ar")).toBe("قيد التنفيذ");
        expect(statusText("SOMETHING_NEW", "en")).toBe("something new");
    });
});
