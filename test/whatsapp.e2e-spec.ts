/**
 * File: test/whatsapp.e2e-spec.ts
 * Purpose: End-to-end tests of WhatsApp → work requests (Step 44) against the SEEDED dev database, with the DEMO provider: nothing is sent.
 *          Messages arrive like Meta sends them (signed raw body); the test runs the job itself, for its own contacts only.
 *          Covers: a wrong or missing signature → 401 and nothing stored; the webhook check; the whole conversation → ONE request with the right
 *          source and place, also when Meta delivers a message twice; somebody sees only their own requests; an unknown number never makes a
 *          request; the office reads and answers.
 *          Temporary records are removed at the end by their ids (resident-world.ts). Run: npm run test:e2e
 */
import "dotenv/config";
import { SETTINGS } from "../src/settings/settings.registry.js";
import { signBody } from "../src/whatsapp/rules/webhook-signature.js";
import { WhatsAppInboundService } from "../src/whatsapp/whatsapp-inbound.service.js";
import { ResidentWorld, type TestResident } from "./resident-world.js";

const APP_SECRET = "e2e-app-secret-0001";
const VERIFY = "e2e-verify-token";
const PHONE_ID = "999000111222333";

describe("WhatsApp (e2e)", () => {
    const w = new ResidentWorld("WAP");
    const stranger = `97430${Date.now().toString().slice(-6)}`;
    const strangerIds: string[] = [];
    let path = "";
    let anna: TestResident;
    let badr: TestResident;
    let n = 0;

    const digits = (phone: string) => phone.replace(/\D/g, "");
    // Meta's JSON of one text message, written with spaces: a server that re-writes the JSON would break the signature
    const payload = (from: string, text: string, id = `wamid.e2e.${w.stamp}.${++n}`) =>
        JSON.stringify({ object: "whatsapp_business_account", entry: [{ id: "1", changes: [{ field: "messages", value: { messaging_product: "whatsapp", metadata: { display_phone_number: "97444123456", phone_number_id: PHONE_ID }, contacts: [{ wa_id: from, profile: { name: "E2E" } }], messages: [{ id, from, timestamp: String(Math.floor(Date.now() / 1000)), type: "text", text: { body: text } }] } }] }] }, null, 1);
    const deliver = (body: string, signature = signBody(Buffer.from(body), APP_SECRET)) => w.api().post(path).set("content-type", "application/json").set("x-hub-signature-256", signature).send(body);
    const contactOf = (from: string) => w.prisma.whatsAppContact.findUnique({ where: { companyId_phone: { companyId: w.companyId, phone: `+${from}` } }, include: { messages: { orderBy: [{ createdAt: "asc" }, { id: "asc" }] } } });
    const requestsOf = (r: TestResident) => w.prisma.workRequest.findMany({ where: { requesterResidentId: r.id } });

    // They write → the webhook stores it → the job handles it → the newest answer
    async function write(from: string, text: string) {
        await deliver(payload(from, text)).expect(200);
        const contact = await contactOf(from);
        await w.app.get(WhatsAppInboundService).processDue({ contactId: contact!.id });
        return (await contactOf(from))!.messages.filter((m) => m.direction === "OUT").at(-1)?.body ?? "";
    }

    beforeAll(async () => {
        await w.open();
        // No assistant here: every answer comes from the conversation rules
        await w.setting("assistant", { ...SETTINGS.assistant.defaults, enabled: false });
        await w.setting("whatsapp", { ...SETTINGS.whatsapp.defaults, enabled: true, provider: "fake", phoneNumberId: PHONE_ID, notifications: false });
        for (const [name, value] of [["whatsapp.appSecret", APP_SECRET], ["whatsapp.verifyToken", VERIFY]]) {
            await w.setAsideSecret(name);
            await w.api().put(`/secrets/${name}`).set(w.as(w.admin)).send({ value }).expect(200);
        }
        path = `/webhooks/whatsapp/${(await w.prisma.company.findUniqueOrThrow({ where: { id: w.companyId }, select: { brandKey: true } })).brandKey}`;
        anna = await w.resident("Anna");
        badr = await w.resident("Badr");
    });

    afterAll(async () => {
        if (!w.app) return;
        try {
            const contacts = (await w.prisma.whatsAppContact.findMany({ where: { companyId: w.companyId, phone: { in: [anna, badr].filter(Boolean).map((r) => `+${digits(r.phone)}`).concat(`+${stranger}`) } }, select: { id: true } })).map((c) => c.id);
            await w.prisma.auditLog.deleteMany({ where: { companyId: w.companyId, entityId: { in: [...contacts, ...strangerIds] } } });
            await w.prisma.whatsAppContact.deleteMany({ where: { id: { in: contacts } } }); // messages cascade
        } finally {
            await w.close();
        }
    });

    it("checks Meta's verify token and the signature (401), and stores nothing without it", async () => {
        const ok = await w.api().get(path).query({ "hub.mode": "subscribe", "hub.verify_token": VERIFY, "hub.challenge": "12345" }).expect(200);
        expect(ok.text).toBe("12345");
        await w.api().get(path).query({ "hub.mode": "subscribe", "hub.verify_token": "wrong", "hub.challenge": "12345" }).expect(401);

        const body = payload(digits(anna.phone), "1");
        await deliver(body, signBody(Buffer.from(body), "another-secret")).expect(401);
        await w.api().post(path).set("content-type", "application/json").send(body).expect(401); // no signature
        await deliver(body.replace("\"1\"", "\"2\""), signBody(Buffer.from(body), APP_SECRET)).expect(401); // changed on the way
        expect(await contactOf(digits(anna.phone))).toBeNull();
        await w.api().post("/webhooks/whatsapp/00000000-0000-4000-8000-000000000000").send({}).expect(404);
    });

    it("takes a problem step by step and makes ONE request, also when Meta delivers the last message twice", async () => {
        const from = digits(anna.phone);
        expect(await write(from, "Hi")).toBeTruthy(); // the menu
        expect(await write(from, "1")).toContain("What is the problem");
        await write(from, "Water is leaking SECRETANNA under the sink");
        expect(await write(from, "skip")).toContain("SECRETANNA"); // one place only → straight to the summary
        expect(await requestsOf(anna)).toHaveLength(0); // not before they confirm

        const yes = payload(from, "1");
        expect((await deliver(yes).expect(200)).body).toEqual({ received: 1 });
        expect((await deliver(yes).expect(200)).body).toEqual({ received: 0 });
        const contact = (await contactOf(from))!;
        const inbound = w.app.get(WhatsAppInboundService);
        await Promise.all([inbound.processDue({ contactId: contact.id }), inbound.processDue({ contactId: contact.id })]); // two servers
        await deliver(yes).expect(200);
        await inbound.processDue({ contactId: contact.id });

        const made = await requestsOf(anna);
        expect(made).toHaveLength(1);
        expect(made[0]).toMatchObject({ source: "WHATSAPP", kind: "PROBLEM", unitId: anna.unitId, buildingId: w.buildingId });
        expect((await contactOf(from))!.messages.at(-1)!.body).toContain(made[0].requestNumber);
    });

    it("tells people only about their own requests", async () => {
        const [made] = await requestsOf(anna);
        expect(await write(digits(anna.phone), "2")).toContain(made.requestNumber);
        const other = await write(digits(badr.phone), "2");
        expect(other).not.toContain(made.requestNumber);
        expect(other).not.toContain("SECRETANNA");
    });

    it("answers an unknown number once, without any data and without a request", async () => {
        const before = await w.prisma.workRequest.count({ where: { companyId: w.companyId } });
        expect(await write(stranger, "1")).toMatch(/isn't registered/);
        await write(stranger, "Water is leaking everywhere");
        await write(stranger, "1");
        const contact = (await contactOf(stranger))!;
        strangerIds.push(contact.id);
        expect(contact).toMatchObject({ residentId: null, staffId: null });
        expect(contact.messages.filter((m) => m.direction === "OUT")).toHaveLength(1); // one answer an hour
        expect(await w.prisma.workRequest.count({ where: { companyId: w.companyId } })).toBe(before);
    });

    it("the office sees the conversation (audited) and answers; residents and other companies don't", async () => {
        const from = digits(badr.phone);
        await write(from, "3");
        await write(from, "Can I get a second parking card?");
        expect(await requestsOf(badr)).toMatchObject([{ kind: "ENQUIRY", source: "WHATSAPP" }]);
        const { id } = (await contactOf(from))!;
        await w.get("/whatsapp/contacts", w.demo, 403);
        await w.get("/whatsapp/contacts", badr.token, 403);
        expect(await w.get(`/whatsapp/contacts/${id}`)).toMatchObject({ needsReply: true, residentId: badr.id });
        expect(await w.prisma.auditLog.count({ where: { entityId: id, action: "DOWNLOAD" } })).toBe(1);
        await w.post(`/whatsapp/contacts/${id}/reply`, { text: "Yes, please come to the office." }, 200);
        expect((await contactOf(from))!.messages.at(-1)).toMatchObject({ direction: "OUT", status: "SENT", body: "Yes, please come to the office." });
    });
});
