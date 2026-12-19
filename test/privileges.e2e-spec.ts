/**
 * File: test/privileges.e2e-spec.ts
 * Purpose: End-to-end tests of Privileges (Step 44) against the SEEDED dev database (run `npx prisma db seed` first).
 *          Covers: a card by itself on moving in, ended on moving out; the partner's page: scanned QR, typed code, a copied or changed QR;
 *          an offer over its limit is refused (also two presses at the same moment, the same press twice counts once); classes: one seat for
 *          two people at the same moment, the waitlist moves up and is told; 403 without the module or the permission.
 *          Temporary records are removed at the end by their ids (resident-world.ts). Run: npm run test:e2e
 */
import "dotenv/config";
import { randomUUID } from "node:crypto";
import { dohaDay, ResidentWorld, type TestResident } from "./resident-world.js";

describe("Privileges (e2e)", () => {
    const w = new ResidentWorld("PRV");
    const ids = { tier: "", partner: "", offer: "", forBoth: "", class: "" };
    let link = "";
    let anna: TestResident;
    let badr: TestResident;

    const card = async (r: TestResident) => (await w.get("/my-privileges/card", r.token)).card as { code: string; token: string; dayCode: string; tierName: string };
    const redeem = (body: object) => w.api().post(`/redeem/${link}/confirm`).send(body);
    const check = (text: string, expected = 200) => w.api().post(`/redeem/${link}/check`).send({ card: text }).expect(expected);
    const offerBody = (title: string, maxPerResident: number) => ({ title, description: "E2E", discountText: "10% off", startsOn: dohaDay(-1), maxPerResident, tierIds: [ids.tier] });

    beforeAll(async () => {
        await w.open();
        // An automatic tier for our building only, above every other one
        ids.tier = (await w.post("/privilege-tiers", { name: `E2E Tier ${w.stamp}`, color: "#112233", benefits: "E2E", rank: 99, automatic: true, autoTypes: ["owner"], autoBuildingIds: [w.buildingId] }, 201)).id;
        anna = await w.resident("Anna");
        badr = await w.resident("Badr");
        ids.partner = (await w.post("/privilege-partners", { name: `E2E Partner ${w.stamp}`, category: "OTHER", startsOn: dohaDay(-1) }, 201)).id;
        ids.offer = (await w.post(`/privilege-partners/${ids.partner}/offers`, offerBody("Once only", 1), 201)).id;
        ids.forBoth = (await w.post(`/privilege-partners/${ids.partner}/offers`, offerBody("Twice", 2), 201)).id;
        link = (await w.post(`/privilege-partners/${ids.partner}/link`, {}, 200)).token;
    });

    afterAll(async () => {
        if (!w.app) return;
        try {
            const sessions = (await w.prisma.classSession.findMany({ where: { classId: ids.class || "none" }, select: { id: true } })).map((s) => s.id);
            await w.prisma.classBooking.deleteMany({ where: { sessionId: { in: sessions } } });
            await w.prisma.communityClass.deleteMany({ where: { id: ids.class || "none" } });
            const used = (await w.prisma.offerRedemption.findMany({ where: { partnerId: ids.partner || "none" }, select: { id: true } })).map((r) => r.id);
            await w.prisma.offerRedemption.deleteMany({ where: { id: { in: used } } });
            await w.prisma.privilegeOffer.deleteMany({ where: { partnerId: ids.partner || "none" } });
            await w.prisma.privilegePartner.deleteMany({ where: { id: ids.partner || "none" } });
            await w.prisma.privilegeCard.deleteMany({ where: { tierId: ids.tier || "none" } });
            await w.prisma.privilegeTier.deleteMany({ where: { id: ids.tier || "none" } });
            await w.prisma.auditLog.deleteMany({ where: { companyId: w.companyId, entityId: { in: [...Object.values(ids).filter(Boolean), ...used] } } });
        } finally {
            await w.close();
        }
    });

    it("needs the module and the permission (403); the partner's page needs a real link (404)", async () => {
        await w.get("/privilege-cards", w.demo, 403);
        await w.get("/privilege-cards", anna.token, 403);
        await w.get("/privilege-partners", anna.token, 403);
        await w.api().post(`/redeem/${"0".repeat(64)}`).expect(404);
        const page = await w.api().post(`/redeem/${link}`).expect(200);
        expect(page.body).toMatchObject({ partnerName: `E2E Partner ${w.stamp}`, active: true });
    });

    it("gives the automatic card on moving in; scanned and typed both work", async () => {
        const mine = await card(anna);
        expect(mine).toMatchObject({ tierName: `E2E Tier ${w.stamp}`, code: expect.stringMatching(/^PRV-\d{6}$/), dayCode: expect.stringMatching(/^\d{6}$/) });
        const scanned = (await check(mine.token)).body;
        expect(scanned).toMatchObject({ valid: true });
        expect(scanned.offers).toHaveLength(2);
        // The shop sees a first name, nothing else about the person
        expect(JSON.stringify(scanned)).not.toContain(anna.name);
        expect(JSON.stringify(scanned)).not.toContain(anna.phone);
        expect((await check(`${mine.code} ${mine.dayCode}`)).body).toMatchObject({ valid: true });
        await check(`${mine.code} ${mine.dayCode === "000000" ? "000001" : "000000"}`, 400);
    });

    it("refuses an offer over the limit; the same press twice counts once", async () => {
        const { token } = await card(anna);
        const press = { card: token, offerId: ids.offer, requestKey: randomUUID() };
        await redeem(press).expect(200);
        await redeem(press).expect(200); // sent again (bad network)
        expect(await w.prisma.offerRedemption.count({ where: { offerId: ids.offer, residentId: anna.id } })).toBe(1);
        await redeem({ ...press, requestKey: randomUUID() }).expect(409);
        expect(await w.prisma.offerRedemption.count({ where: { offerId: ids.offer, residentId: anna.id } })).toBe(1);

        // Limit 2, three different presses at the same moment → 2 uses
        const results = await Promise.all([1, 2, 3].map(() => redeem({ card: token, offerId: ids.forBoth, requestKey: randomUUID() })));
        expect(results.map((r) => r.status).sort((a, b) => a - b)).toEqual([200, 200, 409]);
        // The limit is per resident
        await redeem({ card: (await card(badr)).token, offerId: ids.offer, requestKey: randomUUID() }).expect(200);
    });

    it("a changed QR never works; 'new QR' stops every older one", async () => {
        const { token } = await card(badr);
        await check(`${token.slice(0, -2)}xx`, 400);
        const cardId = (await w.prisma.privilegeCard.findFirstOrThrow({ where: { residentId: badr.id, endedAt: null }, select: { id: true } })).id;
        await w.post(`/privilege-cards/${cardId}/new-qr`, {}, 200);
        await check(token, 400);
        await check((await card(badr)).token);
    });

    it("one seat for two people at the same moment; the next one moves up when it gets free and is told", async () => {
        const created = await w.post("/classes", { kind: "YOGA", title: `E2E Class ${w.stamp}`, buildingId: w.buildingId, placeText: "Garden", repeat: "ONCE", startsOn: dohaDay(3), startTime: "18:00", durationMinutes: 60, capacity: 1, tierIds: [ids.tier] }, 201);
        ids.class = created.id;
        const session = await w.prisma.classSession.findFirstOrThrow({ where: { classId: ids.class }, select: { id: true } });
        const people = [anna, badr];
        const answers = await Promise.all(people.map((p) => w.post(`/my-privileges/classes/${session.id}/book`, {}, 201, p.token)));
        expect(answers.map((a) => String(a.status)).sort()).toEqual(["BOOKED", "WAITLISTED"]);
        await w.post(`/my-privileges/classes/${session.id}/book`, {}, 409, anna.token); // once

        const first = answers.findIndex((a) => a.status === "BOOKED");
        const waiting = people[1 - first];
        // Nobody cancels somebody else's seat
        await w.post(`/my-privileges/bookings/${answers[first].id}/cancel`, {}, 404, waiting.token);
        await w.post(`/my-privileges/bookings/${answers[first].id}/cancel`, {}, 200, people[first].token);
        expect(await w.prisma.classBooking.findUniqueOrThrow({ where: { id: answers[1 - first].id }, select: { status: true } })).toEqual({ status: "BOOKED" });
        const bell = await w.get("/notifications", waiting.token);
        expect(bell.rows.filter((n: { type: string; title: string }) => n.type === "class-seat" && n.title === "You got a seat")).toHaveLength(1);
    });

    it("moving out ends the card: the partner can't use it any more", async () => {
        const { token } = await card(anna);
        await w.api().patch(`/residents/${anna.id}/status`).set(w.as(w.admin)).send({ status: "INACTIVE" }).expect(200);
        expect(await w.prisma.privilegeCard.count({ where: { tierId: ids.tier, residentName: anna.name, endedAt: null } })).toBe(0);
        expect((await check(token)).body).toMatchObject({ valid: false, offers: [] });
        await redeem({ card: token, offerId: ids.forBoth, requestKey: randomUUID() }).expect(409);
    });
});
