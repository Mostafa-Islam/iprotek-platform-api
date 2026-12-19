/**
 * File: test/notifications.e2e-spec.ts
 * Purpose: End-to-end tests of notifications and push (Step 44, core) against the SEEDED dev database. The push service is replaced: no
 *          message leaves the computer (the VAPID keys are made for the run, vitest.config.e2e.ts).
 *          Covers: a device is saved (only addresses of real push services); an approved request rings the bell and queues ONE push, which is
 *          sent once; a person's choice switches push off; a device that is gone is deleted; nobody reads somebody else's bell; the language.
 *          Temporary records are removed at the end by their ids (resident-world.ts). Run: npm run test:e2e
 */
import "dotenv/config";
import { vi } from "vitest";
import { WebPushTransport } from "../src/integrations/web-push/web-push.transport.js";
import { NotificationSenderService } from "../src/notifications/notification-sender.service.js";
import { SETTINGS } from "../src/settings/settings.registry.js";
import { ResidentWorld, type TestResident } from "./resident-world.js";

describe("Notifications and push (e2e)", () => {
    const w = new ResidentWorld("NTF");
    let anna: TestResident;
    let badr: TestResident;

    const device = (name: string, endpoint = `https://fcm.googleapis.com/fcm/send/e2e-${w.stamp}-${name}`) => ({ endpoint, keys: { p256dh: `B${"A".repeat(86)}`, auth: "A".repeat(22) } });
    // A request of this resident, approved by the office → its notification
    async function approved(r: TestResident, title: string) {
        const { id } = await w.post("/work-requests", { title, description: "E2E: please have a look.", buildingId: w.buildingId, levelId: w.levelId, unitId: r.unitId }, 201, r.token);
        await w.post(`/work-requests/${id}/approve`, {}, 200);
        return w.prisma.notification.findMany({ where: { relatedId: id }, include: { deliveries: true } });
    }
    const run = (notificationId: string) => w.app.get(NotificationSenderService).run({ notificationId });

    beforeAll(async () => {
        await w.open();
        await w.setting("whatsapp", { ...SETTINGS.whatsapp.defaults }); // push only
        await w.setting("notifications", { ...SETTINGS.notifications.defaults });
        anna = await w.resident("Anna");
        badr = await w.resident("Badr");
    });

    afterAll(async () => {
        vi.restoreAllMocks();
        await w.close();
    });

    it("saves a device, only with the address of a known push service", async () => {
        expect((await w.get("/notifications/settings", anna.token)).pushKey).toBeTruthy();
        await w.post("/notifications/push", device("x", "https://localhost:4000/internal"), 400, anna.token);
        await w.post("/notifications/push", device("a"), 201, anna.token);
        await w.post("/notifications/push", device("a"), 201, anna.token); // again = the same device
        expect((await w.get("/notifications/settings", anna.token)).devices).toHaveLength(1);
    });

    it("rings the bell and queues one push, sent once", async () => {
        const send = vi.spyOn(w.app.get(WebPushTransport), "send").mockResolvedValue({ status: "sent" });
        const [n, ...more] = await approved(anna, `E2E push ${w.stamp}`);
        expect(more).toHaveLength(0);
        expect(n).toMatchObject({ type: "request-status", residentId: anna.id, userId: anna.userId });
        expect(n.titleAr).toBeTruthy();
        expect(n.deliveries).toMatchObject([{ channel: "PUSH", status: "QUEUED" }]);

        await Promise.all([run(n.id), run(n.id)]); // two servers
        await run(n.id);
        expect(send).toHaveBeenCalledTimes(1);
        expect(send.mock.calls[0][1]).toMatchObject({ title: n.title, href: n.href });
        expect((await w.prisma.notificationDelivery.findMany({ where: { notificationId: n.id } }))[0]).toMatchObject({ status: "SENT", nextAttemptAt: null });

        // The bell: theirs only
        expect((await w.get("/notifications", anna.token)).rows.map((x: { id: string }) => x.id)).toContain(n.id);
        expect((await w.get("/notifications", badr.token)).rows).toHaveLength(0);
        await w.post("/notifications/read", { ids: [n.id] }, 200, badr.token);
        expect((await w.prisma.notification.findUniqueOrThrow({ where: { id: n.id } })).readAt).toBeNull();
        await w.post("/notifications/read", {}, 200, anna.token);
        expect((await w.get("/notifications", anna.token)).unread).toBe(0);
    });

    it("respects the person's choice, and the language", async () => {
        await w.api().put("/notifications/settings").set(w.as(anna.token)).send({ types: [{ type: "request-status", push: false, whatsapp: false, email: false }] }).expect(200);
        const [n] = await approved(anna, `E2E quiet ${w.stamp}`);
        expect(n.deliveries).toHaveLength(0); // still in the bell

        await w.api().put("/notifications/settings").set(w.as(anna.token)).send({ types: [{ type: "request-status", push: true, whatsapp: false, email: false }] }).expect(200);
        await w.api().put("/notifications/locale").set(w.as(anna.token)).send({ locale: "ar" }).expect(200);
        const send = vi.spyOn(w.app.get(WebPushTransport), "send").mockResolvedValue({ status: "sent" });
        send.mockClear();
        const [arabic] = await approved(anna, `E2E arabic ${w.stamp}`);
        await run(arabic.id);
        expect(send.mock.calls[0][1].title).toBe(arabic.titleAr);
    });

    it("forgets a device that is gone", async () => {
        vi.spyOn(w.app.get(WebPushTransport), "send").mockResolvedValue({ status: "gone" });
        const [n] = await approved(anna, `E2E gone ${w.stamp}`);
        await run(n.id);
        expect(await w.prisma.pushSubscription.count({ where: { userId: anna.userId } })).toBe(0);
        expect((await w.prisma.notificationDelivery.findMany({ where: { notificationId: n.id } }))[0]).toMatchObject({ status: "SKIPPED" });
    });

    it("a browser belongs to the last person who used it", async () => {
        await w.post("/notifications/push", device("shared"), 201, anna.token);
        await w.post("/notifications/push", device("shared"), 201, badr.token);
        expect((await w.get("/notifications/settings", anna.token)).devices).toHaveLength(0);
        expect((await w.get("/notifications/settings", badr.token)).devices).toHaveLength(1);
        await w.post("/notifications/push/remove", { endpoint: device("shared").endpoint }, 200, badr.token);
        expect((await w.get("/notifications/settings", badr.token)).devices).toHaveLength(0);
    });
});
