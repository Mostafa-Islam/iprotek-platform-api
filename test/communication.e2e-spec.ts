/**
 * File: test/communication.e2e-spec.ts
 * Purpose: End-to-end tests of Step 42 (announcements, newsletters, events) against the SEEDED dev database (run
 *          `npx prisma db seed` first) and Mailpit (`docker compose up -d`). vitest.config.e2e.ts switches the jobs off and points
 *          the mail server at Mailpit; the tests run the services for their OWN records only.
 *          Temporary records (all removed at the end, by their ids): 2 buildings with a unit each, 4 residents (2 with a login, 1 without
 *          an email), an admin of one building, the announcements / newsletters / events made here with their files, emails
 *          (database and Mailpit) and audit rows. The setting "communication-emails" is put back.
 *          Covers: publish → the resident sees it, reads it, archive; files and images only for the audience (live / stored list);
 *          newsletter → inbox + outbox → Mailpit, once; scheduled, missed; RSVP over capacity; cancel → email, stays visible;
 *          an admin of one building can't target or see others; 403 without the module or the permission.
 *          Run: npm run test:e2e
 */
import "dotenv/config";
import { Test } from "@nestjs/testing";
import type { INestApplication } from "@nestjs/common";
import { hash } from "bcryptjs";
import request from "supertest";
import type { App } from "supertest/types.js";
import { AppModule } from "../src/app.module.js";
import { StorageService } from "../src/common/storage/storage.service.js";
import { NewsletterSenderService } from "../src/communication/newsletters/newsletter-sender.service.js";
import { EmailSenderService } from "../src/email/email-sender.service.js";
import { PrismaService } from "../src/prisma/prisma.service.js";

const MAILPIT = "http://localhost:8025/api/v1";
const DAY_MS = 86_400_000;
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
const PDF = Buffer.from("%PDF-1.4\n%%EOF\n");
const PASSWORD = "Resident@1234";

// A day from today in Doha, "YYYY-MM-DD"
const dohaDay = (n: number) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Qatar", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(Date.now() + n * DAY_MS));

type MailpitMessage = { ID: string; Subject: string; Attachments: number };
type Home = { buildingId: string; levelId: string; unitId: string };

describe("Communication (e2e)", () => {
    let app: INestApplication<App>;
    let prisma: PrismaService;
    let admin: string; // tokens
    let demo: string;
    let manager: string; // admin of building A only
    let anna: string; // resident of A
    let ben: string; // resident of B
    const company = { id: "" };
    let savedSetting: unknown;
    const stamp = Date.now().toString(36);
    const mail = { anna: `anna.${stamp}@e2e.test`, ben: `ben.${stamp}@e2e.test`, carl: `carl.${stamp}@e2e.test`, manager: `manager.${stamp}@e2e.test` };
    const a: Home = { buildingId: "", levelId: "", unitId: "" };
    const b: Home = { buildingId: "", levelId: "", unitId: "" };
    const temp = { residents: [] as string[], users: [] as string[], roles: [] as string[], announcements: [] as string[], newsletters: [] as string[], events: [] as string[] };

    const api = () => request(app.getHttpServer());
    const as = (token: string) => ({ authorization: `Bearer ${token}` });
    const get = async (path: string, token = admin, expected = 200) => (await api().get(path).set(as(token)).expect(expected)).body;
    const post = async (path: string, body: object, expected: number, token = admin) => (await api().post(path).set(as(token)).send(body).expect(expected)).body;
    const login = async (email: string, password: string) => (await api().post("/auth/login").send({ email, password }).expect(200)).body.accessToken as string;

    const inA = () => ({ wholeCompany: false, groups: [] as string[], targets: [{ buildingId: a.buildingId }] });
    const inB = () => ({ wholeCompany: false, groups: [] as string[], targets: [{ buildingId: b.buildingId }] });
    const announcement = (over: object = {}) => ({ title: `E2E notice ${stamp}`, body: "Hello **all**", startsOn: dohaDay(0), audience: inA(), ...over });
    const newsletter = (over: object = {}) => ({ kind: "NEWSLETTER", title: `E2E news ${stamp}`, body: "Read [this](https://ims.qa) <script>x</script>", audience: inA(), ...over });
    const event = (over: object = {}) => ({ title: `E2E event ${stamp}`, description: "Come", placeText: "Garden", startsAt: `${dohaDay(5)}T18:00`, endsAt: `${dohaDay(5)}T20:00`, rsvpEnabled: true, capacity: 4, audience: inA(), ...over });

    async function make(kind: "announcements" | "newsletters" | "events", body: object, token = admin) {
        const { id } = await post(`/${kind}`, body, 201, token);
        temp[kind].push(id);
        return id as string;
    }

    async function inbox(to: string): Promise<MailpitMessage[]> {
        const res = await fetch(`${MAILPIT}/search?query=${encodeURIComponent(`to:"${to}"`)}`);
        return ((await res.json()) as { messages: MailpitMessage[] }).messages;
    }
    // Sends only the emails of our own addresses
    const deliver = () => app.get(EmailSenderService).run({ to: { in: Object.values(mail) } });
    const switches = (value: object) => api().put("/settings/communication-emails").set(as(admin)).send(value).expect(200);

    async function addHome(home: Home, code: string) {
        home.buildingId = (await prisma.building.create({ data: { companyId: company.id, code: `${code}-${stamp}`, name: `E2E ${code} ${stamp}`, type: "residential" }, select: { id: true } })).id;
        home.levelId = (await prisma.level.create({ data: { companyId: company.id, buildingId: home.buildingId, code: "01", name: "Level 1", sortOrder: 1 }, select: { id: true } })).id;
        home.unitId = (await prisma.unit.create({ data: { companyId: company.id, buildingId: home.buildingId, levelId: home.levelId, number: `${code}-${stamp}`, category: "UNIT", type: "apartment" }, select: { id: true } })).id;
    }

    async function addResident(name: string, home: Home, type: "owner" | "member", email: string | null, portal: boolean) {
        let userId: string | null = null;
        if (portal) {
            const role = await prisma.role.findFirstOrThrow({ where: { companyId: company.id, name: "Requester" }, select: { id: true } });
            userId = (await prisma.user.create({ data: { companyId: company.id, roleId: role.id, email: email!, name, passwordHash: await hash(PASSWORD, 10), status: "ACTIVE" }, select: { id: true } })).id;
            temp.users.push(userId);
        }
        const place = { buildingId: home.buildingId, unitId: home.unitId };
        const r = await prisma.resident.create({ data: { companyId: company.id, ...place, type, name, email, phone: "+974 55001122", userId }, select: { id: true } });
        temp.residents.push(r.id);
        await prisma.residentStay.create({ data: { companyId: company.id, ...place, residentId: r.id, residentName: name, type, movedInOn: new Date("2026-01-01") } });
    }

    beforeAll(async () => {
        const up = await fetch(`${MAILPIT}/info`).then((r) => r.ok, () => false);
        if (!up) throw new Error("Mailpit isn't running — docker compose up -d");

        const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
        app = moduleRef.createNestApplication();
        await app.init();
        prisma = app.get(PrismaService);
        admin = await login("admin@ims.qa", "Admin@123");
        demo = await login("admin@demo.qa", "Admin@123");
        company.id = (await prisma.company.findUniqueOrThrow({ where: { code: "TNT-0001" }, select: { id: true } })).id;
        savedSetting = (await prisma.companySetting.findFirst({ where: { companyId: company.id, key: "communication-emails" }, select: { value: true } }))?.value;

        await addHome(a, "CMA");
        await addHome(b, "CMB");
        await addResident(`Anna ${stamp}`, a, "owner", mail.anna, true);
        await addResident(`Carl ${stamp}`, a, "member", mail.carl, false);
        await addResident(`Dana ${stamp}`, a, "member", null, false);
        await addResident(`Ben ${stamp}`, b, "owner", mail.ben, true);

        const role = await prisma.role.create({ data: { companyId: company.id, name: `E2E Comm ${stamp}`, scope: "assigned", permissions: ["announcements.view", "announcements.create", "announcements.edit", "newsletters.view", "newsletters.create", "events.view", "events.create"] } });
        temp.roles.push(role.id);
        const user = await prisma.user.create({ data: { companyId: company.id, roleId: role.id, email: mail.manager, name: `Manager ${stamp}`, passwordHash: await hash(PASSWORD, 10), status: "ACTIVE", buildings: { connect: { id: a.buildingId } } } });
        temp.users.push(user.id);

        [manager, anna, ben] = [await login(mail.manager, PASSWORD), await login(mail.anna, PASSWORD), await login(mail.ben, PASSWORD)];
    });

    afterAll(async () => {
        if (!app) return; // Mailpit was not running: nothing was made
        try {
            const inIds = (ids: string[]) => ({ id: { in: ids } });
            const emails = (await prisma.emailMessage.findMany({ where: { companyId: company.id, to: { in: Object.values(mail) } }, select: { id: true } })).map((e) => e.id);
            // Every stored file of our records
            const images = [
                ...(await prisma.announcement.findMany({ where: inIds(temp.announcements), select: { imageStored: true } })),
                ...(await prisma.communityEvent.findMany({ where: inIds(temp.events), select: { imageStored: true } })),
            ].flatMap((r) => r.imageStored ?? []);
            const files = (await prisma.newsletterFile.findMany({ where: { newsletterId: { in: temp.newsletters } }, select: { storedName: true } })).map((f) => f.storedName);
            const audiences = [
                ...(await prisma.announcement.findMany({ where: inIds(temp.announcements), select: { audienceId: true } })),
                ...(await prisma.newsletter.findMany({ where: inIds(temp.newsletters), select: { audienceId: true } })),
                ...(await prisma.communityEvent.findMany({ where: inIds(temp.events), select: { audienceId: true } })),
            ].map((r) => r.audienceId);
            await prisma.auditLog.deleteMany({ where: { companyId: company.id, OR: [{ entityId: { in: [...temp.announcements, ...temp.newsletters, ...temp.events, ...emails, ...temp.users] } }, { actorId: { in: temp.users } }] } });
            await prisma.emailMessage.deleteMany({ where: inIds(emails) });
            await prisma.audience.deleteMany({ where: inIds(audiences) }); // the records go with it
            await app.get(StorageService).removeQuietly([...images, ...files]);
            await prisma.residentStay.deleteMany({ where: { residentId: { in: temp.residents } } });
            await prisma.resident.deleteMany({ where: inIds(temp.residents) });
            await prisma.building.deleteMany({ where: inIds([a.buildingId, b.buildingId].filter(Boolean)) });
            await prisma.user.deleteMany({ where: inIds(temp.users) });
            await prisma.role.deleteMany({ where: inIds(temp.roles) });
            // The setting as it was
            const key = { companyId: company.id, key: "communication-emails" };
            if (savedSetting === undefined) await prisma.companySetting.deleteMany({ where: key });
            else await prisma.companySetting.updateMany({ where: key, data: { value: savedSetting as object } });
            const messages = (await Promise.all(Object.values(mail).map(inbox))).flat().map((m) => m.ID);
            if (messages.length) await fetch(`${MAILPIT}/messages`, { method: "DELETE", headers: { "content-type": "application/json" }, body: JSON.stringify({ IDs: messages }) });
        } finally {
            await app.close();
        }
    });

    const myAnnouncements = async (token: string) => ((await get("/my-community", token)).announcements as { id: string; read: boolean }[]).filter((x) => temp.announcements.includes(x.id));

    it("an announcement: publish → the resident sees it, reads it; archive → gone", async () => {
        const id = await make("announcements", announcement());
        await api().post(`/announcements/${id}/image`).set(as(admin)).attach("file", PNG, "pool.png").expect(200);
        expect(await myAnnouncements(anna)).toEqual([]); // a draft
        await get(`/my-community/announcements/${id}/image`, anna, 404);
        await post(`/announcements/${id}/archive`, {}, 409); // a draft is deleted, not archived

        await post(`/announcements/${id}/publish`, {}, 200);
        await post(`/announcements/${id}/publish`, {}, 409);
        expect(await myAnnouncements(anna)).toEqual([expect.objectContaining({ id, read: false })]);
        expect(await myAnnouncements(ben)).toEqual([]); // another building

        // The image: the audience only
        await get(`/my-community/announcements/${id}/image`, anna);
        await get(`/my-community/announcements/${id}/image`, ben, 404);
        await post(`/my-community/announcements/${id}/read`, {}, 404, ben);
        await get(`/announcements/${id}/image`, anna, 403); // the office route

        await post(`/my-community/announcements/${id}/read`, {}, 200, anna);
        await post(`/my-community/announcements/${id}/read`, {}, 200, anna); // twice = once
        expect(await get(`/announcements/${id}`)).toMatchObject({ state: "PUBLISHED", endsOn: null, readCount: 1, reach: 3 });
        expect(await prisma.auditLog.count({ where: { companyId: company.id, entityId: id } })).toBe(3); // draft, image, publish

        await api().delete(`/announcements/${id}`).set(as(admin)).expect(409);
        await post(`/announcements/${id}/archive`, {}, 200);
        expect(await myAnnouncements(anna)).toEqual([]);
        await get(`/my-community/announcements/${id}/image`, anna, 404);
        expect(await get(`/announcements/${id}`)).toMatchObject({ state: "ARCHIVED", readCount: 1 });
        await post(`/announcements/${id}/publish`, {}, 409); // final
    });

    it("the audience is live: changing it moves the announcement to other residents", async () => {
        const id = await make("announcements", announcement({ audience: { ...inA(), groups: ["FAMILY"] } }));
        await post(`/announcements/${id}/publish`, {}, 200);
        expect(await myAnnouncements(anna)).toEqual([]); // Anna is an owner
        await api().patch(`/announcements/${id}`).set(as(admin)).send(announcement({ audience: { wholeCompany: false, targets: [{ buildingId: a.buildingId }, { buildingId: b.buildingId, unitId: b.unitId }] } })).expect(200);
        expect(await myAnnouncements(anna)).toHaveLength(1);
        expect(await myAnnouncements(ben)).toHaveLength(1);
    });

    it("a newsletter: inbox + one email each, through Mailpit, never twice", async () => {
        await switches({ newsletters: true, eventCancellations: true });
        const id = await make("newsletters", newsletter());
        await api().post(`/newsletters/${id}/files`).set(as(admin)).attach("files", PDF, "rules.pdf").expect(200);
        await api().post(`/newsletters/${id}/files`).set(as(admin)).attach("files", Buffer.from("MZ exe"), "bad.pdf").expect(400);
        // Two files of 5 MB are fine alone, but not with the one it has (10 MB together)
        const big = Buffer.concat([PDF, Buffer.alloc(5 * 1024 * 1024 - PDF.length)]);
        const tooLarge = await api().post(`/newsletters/${id}/files`).set(as(admin)).attach("files", big, "a.pdf").attach("files", big, "b.pdf").expect(413);
        expect(tooLarge.body.message).toMatch(/larger than 10 MB/);
        expect(await post("/communication/audience-preview", inA(), 200)).toEqual({ residents: 3, withoutEmail: 1 });
        const preview = await get(`/newsletters/${id}/preview`);
        expect(preview).toMatchObject({ residents: 3, withoutEmail: 1, emailsOn: true });
        expect(preview.html).toContain('href="https://ims.qa"');
        expect(preview.html).not.toContain("<script>");

        // Two clicks at the same moment
        const clicks = await Promise.all([1, 2].map(() => api().post(`/newsletters/${id}/send`).set(as(admin)).send({})));
        expect(clicks.map((c) => c.status).sort((x, y) => x - y)).toEqual([200, 409]);
        const rows = await prisma.emailMessage.findMany({ where: { companyId: company.id, dedupeKey: { startsWith: `newsletter:${id}:` } }, select: { to: true } });
        expect(rows.map((r) => r.to).sort()).toEqual([mail.anna, mail.carl].sort());
        expect((await get(`/newsletters/${id}`)).delivery).toEqual({ residents: 3, read: 0, sent: 0, waiting: 2, failed: 0, noEmail: 1, emailOff: 0 });

        expect((await deliver()).sent).toBe(2);
        expect((await deliver()).sent).toBe(0);
        expect(await inbox(mail.anna)).toEqual([expect.objectContaining({ Subject: `E2E news ${stamp}`, Attachments: 1 })]);

        // The inbox: the stored list
        const mine = ((await get("/my-community/messages", anna)).messages as { id: string }[]).map((m) => m.id);
        expect(mine).toContain(id);
        const message = await get(`/my-community/messages/${id}`, anna);
        const file = message.files[0].id;
        await get(`/my-community/messages/${id}/files/${file}`, anna);
        for (const path of [`/my-community/messages/${id}`, `/my-community/messages/${id}/files/${file}`]) await get(path, ben, 404);
        await post(`/my-community/messages/${id}/read`, {}, 200, anna);
        const detail = await get(`/newsletters/${id}`);
        expect(detail.delivery).toMatchObject({ read: 1, sent: 2, waiting: 0 });
        expect(detail.recipients.map((r: { email: string }) => r.email).sort()).toEqual(["NO_EMAIL", "SENT", "SENT"]);

        // Sent = final
        await api().patch(`/newsletters/${id}`).set(as(admin)).send(newsletter()).expect(409);
        await api().delete(`/newsletters/${id}`).set(as(admin)).expect(409);
    });

    it("with the company switch off the inbox still gets it; a schedule runs once, a missed one goes back to draft", async () => {
        await switches({ newsletters: false, eventCancellations: true });
        const sender = app.get(NewsletterSenderService);
        const id = await make("newsletters", newsletter({ kind: "MEMO", title: `E2E memo ${stamp}` }));
        await post(`/newsletters/${id}/schedule`, { at: `${dohaDay(-1)}T10:00` }, 400);
        await post(`/newsletters/${id}/schedule`, { at: `${dohaDay(2)}T10:00` }, 200);
        await api().patch(`/newsletters/${id}`).set(as(admin)).send(newsletter()).expect(409);
        const at = new Date(`${dohaDay(2)}T07:00:00Z`); // 10:00 in Doha
        expect(await sender.runDue(new Date(at.getTime() - 60_000), { id })).toBe(0);
        // Two days late
        expect(await sender.runDue(new Date(at.getTime() + 2 * DAY_MS), { id })).toBe(0);
        expect(await get(`/newsletters/${id}`)).toMatchObject({ status: "DRAFT", scheduleNote: expect.stringMatching(/planned time/) });

        await post(`/newsletters/${id}/schedule`, { at: `${dohaDay(2)}T10:00` }, 200);
        expect(await sender.runDue(at, { id })).toBe(1);
        expect(await sender.runDue(at, { id })).toBe(0);
        expect(await get(`/newsletters/${id}`)).toMatchObject({ status: "SENT", delivery: { residents: 3, waiting: 0, sent: 0, emailOff: 2, noEmail: 1 } });
        expect(((await get("/my-community/messages", anna)).messages as { id: string }[]).some((m) => m.id === id)).toBe(true);
    });

    it("an event: answers within the capacity, Excel, cancel → email and still visible", async () => {
        await switches({ newsletters: false, eventCancellations: true });
        const id = await make("events", event());
        await api().post(`/events/${id}/image`).set(as(admin)).attach("file", PNG, "garden.png").expect(200);
        await post(`/my-community/events/${id}/answer`, { answer: "GOING" }, 404, anna); // a draft
        await post(`/events/${id}/publish`, {}, 200);

        const full = await post(`/my-community/events/${id}/answer`, { answer: "GOING", guests: 4 }, 409, anna);
        expect(full.message).toBe("Only 4 places are left (you and your guests)");
        await post(`/my-community/events/${id}/answer`, { answer: "GOING", guests: 3 }, 200, anna);
        await post(`/my-community/events/${id}/answer`, { answer: "GOING", guests: 0 }, 404, ben); // not invited
        await get(`/my-community/events/${id}/image`, anna);
        await get(`/my-community/events/${id}/image`, ben, 404);

        // Ben is invited too: full until Anna brings fewer guests
        const both = { wholeCompany: false, targets: [{ buildingId: a.buildingId }, { buildingId: b.buildingId }] };
        await api().patch(`/events/${id}`).set(as(admin)).send(event({ audience: both })).expect(200);
        await post(`/my-community/events/${id}/answer`, { answer: "GOING", guests: 0 }, 409, ben);
        await api().patch(`/events/${id}`).set(as(admin)).send(event({ audience: both, capacity: 3 })).expect(409); // 4 places taken
        await post(`/my-community/events/${id}/answer`, { answer: "GOING", guests: 1 }, 200, anna);
        // 2 places left, both ask for both
        const race = await Promise.all([
            api().post(`/my-community/events/${id}/answer`).set(as(ben)).send({ answer: "GOING", guests: 1 }),
            api().post(`/my-community/events/${id}/answer`).set(as(anna)).send({ answer: "GOING", guests: 3 }),
        ]);
        expect(race.map((r) => r.status).sort((x, y) => x - y)).toEqual([200, 409]);
        expect((await get(`/events/${id}`)).places).toBeLessThanOrEqual(4);
        await post(`/my-community/events/${id}/answer`, { answer: "NOT_GOING" }, 200, ben);

        const xlsx = await api().get(`/events/${id}/attendees/export`).set(as(admin)).expect(200);
        expect(xlsx.headers["content-type"]).toContain("spreadsheetml");
        await get(`/events/${id}/attendees/export`, anna, 403);
        expect(await prisma.auditLog.count({ where: { companyId: company.id, entityId: id, action: "EXPORT" } })).toBe(1);

        await post(`/events/${id}/cancel`, { reason: "no" }, 400);
        expect(await post(`/events/${id}/cancel`, { reason: "Strong wind" }, 200)).toMatchObject({ going: 1, notified: 1 });
        await post(`/events/${id}/cancel`, { reason: "Strong wind" }, 409);
        expect((await deliver()).sent).toBe(1);
        expect((await inbox(mail.anna)).map((m) => m.Subject)).toContain(`Cancelled: E2E event ${stamp}`);
        const mine = ((await get("/my-community/events", anna)).events as { id: string }[]).find((e) => e.id === id);
        expect(mine).toMatchObject({ status: "CANCELLED", cancelReason: "Strong wind", closedReason: "This event is cancelled" });
        await post(`/my-community/events/${id}/answer`, { answer: "NOT_GOING" }, 409, anna);
    });

    it("an admin of one building only targets and sees that building", async () => {
        const options = await get("/communication/form-options", manager);
        expect(options.canWholeCompany).toBe(false);
        expect(options.buildings.map((x: { id: string }) => x.id)).toEqual([a.buildingId]);

        const mixed = { wholeCompany: false, targets: [{ buildingId: a.buildingId }, { buildingId: b.buildingId }] };
        for (const audience of [inB(), mixed, { wholeCompany: true }]) {
            await post("/announcements", announcement({ audience }), 403, manager);
            await post("/newsletters", newsletter({ audience }), 403, manager);
            await post("/events", event({ audience }), 403, manager);
            await post("/communication/audience-preview", audience, 403, manager);
        }

        const own = await make("announcements", announcement({ title: `E2E own ${stamp}` }), manager);
        const other = await make("announcements", announcement({ title: `E2E mixed ${stamp}`, audience: mixed }));
        const news = await make("newsletters", newsletter({ audience: inB() }));
        const ids = ((await get("/announcements", manager)) as { id: string }[]).map((x) => x.id);
        expect(ids).toContain(own);
        expect(ids).not.toContain(other);
        await get(`/announcements/${other}`, manager, 404);
        await get(`/newsletters/${news}`, manager, 404);
        await api().patch(`/announcements/${own}`).set(as(manager)).send(announcement({ audience: inB() })).expect(403);
        await post(`/announcements/${own}/publish`, {}, 403, manager); // no .approve

        // A place of another company, and a unit that isn't in the building
        const foreign = await prisma.building.findFirstOrThrow({ where: { company: { code: "TNT-0002" } }, select: { id: true } });
        await post("/announcements", announcement({ audience: { wholeCompany: false, targets: [{ buildingId: foreign.id }] } }), 400);
        await post("/announcements", announcement({ audience: { wholeCompany: false, targets: [{ buildingId: a.buildingId, unitId: b.unitId }] } }), 400);
    });

    it("residents never open the office pages; nothing without the module", async () => {
        for (const path of ["/announcements", "/newsletters", "/events", "/communication/form-options"]) await get(path, anna, 403);
        for (const path of ["/announcements", "/newsletters", "/events", "/my-community"]) await get(path, demo, 403); // TNT-0002: core only
        // An admin isn't a resident: an empty home, not an error
        expect((await get("/my-community")).resident).toBeNull();
        await get(`/my-community/events/${temp.events[0]}/image`, admin, 403);
    });
});
