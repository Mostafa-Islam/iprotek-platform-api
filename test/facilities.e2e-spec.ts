/**
 * File: test/facilities.e2e-spec.ts
 * Purpose: End-to-end tests of Step 37 (Facility Booking) against the SEEDED dev database (run `npx prisma db seed` first;
 *          Docker + .env needed). IMS has the "facilities" module from the seed; TNT-0002 doesn't.
 *          Temporary records (all removed at the end, by the ids this test created): 3 facilities made through the API
 *          (2 in the resident login's building, 1 in another building), their bookings (events cascade), closures and
 *          a unit block, the audit rows of those records, and a facilities CompanyModule row for TNT-0002 (so its admin
 *          reaches the services → 404, not the module guard's 403) — that row is removed FIRST.
 *          Covers: module guard (403), residents only see / book their own building's facilities and only their unit's
 *          bookings (404), NO DOUBLE BOOKING under concurrency (two bookings at once → one 201, one 409), approval flow
 *          (REQUESTED → CONFIRMED / REJECTED with the reason shown to the resident), closures (new bookings refused, an
 *          existing one flagged, then kept), the cancel cut-off (409), a blocked unit (400) and another company (404),
 *          and the audit row of a booking (place = the facility's building).
 *          Run: npm run test:e2e
 */
import "dotenv/config";
import { Test } from "@nestjs/testing";
import type { INestApplication } from "@nestjs/common";
import request from "supertest";
import type { App } from "supertest/types.js";
import { AppModule } from "../src/app.module.js";
import { PrismaService } from "../src/prisma/prisma.service.js";
import { removeNotices } from "./step44-cleanup.js";

const TZ = "Asia/Qatar";
const ALL_DAY = { open: "00:00", close: "24:00" };

// A plain date n days from today in Doha
const dohaDay = (n: number) => new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(Date.now() + n * 86_400_000));

describe("Facility Booking (e2e)", () => {
    let app: INestApplication<App>;
    let prisma: PrismaService;
    let admin: string; // tokens
    let residentToken: string;
    let demo: string;
    let imsId = "";
    let demoId = "";
    const me = { residentId: "", unitId: "", buildingId: "" }; // the resident login and its open stay
    let neighbour = ""; // another current resident of the same building (office bookings)
    let otherBuildingId = "";
    const temp = { facilityIds: [] as string[], closureIds: [] as string[], blockIds: [] as string[], demoModuleId: "" };
    const facility = { exclusive: "", approval: "", elsewhere: "" };

    const api = () => request(app.getHttpServer());
    const as = (token: string) => ({ authorization: `Bearer ${token}` });

    async function login(email: string, password: string) {
        const res = await api().post("/auth/login").send({ email, password }).expect(200);
        return res.body.accessToken as string;
    }

    // A facility through the API (all-day hours, 60-minute slots, no notice → the tests only meet the rules they test)
    async function createFacility(name: string, buildingId: string, over: Record<string, unknown> = {}) {
        const res = await api()
            .post("/facilities")
            .set(as(admin))
            .send({
                name,
                kind: "OTHER",
                buildingId,
                capacity: 1,
                maxGuests: 5,
                mode: "SLOTS",
                slotMinutes: 60,
                maxMinutes: 180,
                openingHours: Array.from({ length: 7 }, () => ALL_DAY),
                minNoticeHours: 0,
                maxAdvanceDays: 30,
                cancelCutoffHours: 24,
                allowedTypes: ["owner", "member", "master_tenant", "tenant_member"],
                ...over,
            })
            .expect(201);
        temp.facilityIds.push(res.body.id);
        return res.body.id as string;
    }

    beforeAll(async () => {
        const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
        app = moduleRef.createNestApplication();
        await app.init();
        prisma = app.get(PrismaService);

        admin = await login("admin@ims.qa", "Admin@123");
        demo = await login("admin@demo.qa", "Admin@123");
        imsId = (await prisma.company.findUniqueOrThrow({ where: { code: "TNT-0001" }, select: { id: true } })).id;
        demoId = (await prisma.company.findUniqueOrThrow({ where: { code: "TNT-0002" }, select: { id: true } })).id;

        // The seeded resident login and its open stay
        const res = await prisma.resident.findFirstOrThrow({
            where: { companyId: imsId, userId: { not: null }, status: "ACTIVE" },
            select: { id: true, user: { select: { email: true } }, stays: { where: { movedOutOn: null }, select: { unitId: true, buildingId: true } } },
        });
        Object.assign(me, { residentId: res.id, unitId: res.stays[0].unitId, buildingId: res.stays[0].buildingId });
        residentToken = await login(res.user!.email, "Resident@123");

        // A neighbour in the same building (another unit) and another building
        neighbour = (
            await prisma.residentStay.findFirstOrThrow({
                where: { companyId: imsId, buildingId: me.buildingId, movedOutOn: null, unitId: { not: me.unitId }, resident: { status: "ACTIVE" } },
                select: { residentId: true },
            })
        ).residentId!;
        otherBuildingId = (await prisma.building.findFirstOrThrow({ where: { companyId: imsId, id: { not: me.buildingId } }, select: { id: true } })).id;

        const stamp = Date.now().toString(36);
        facility.exclusive = await createFacility(`E2E Court ${stamp}`, me.buildingId);
        facility.approval = await createFacility(`E2E Hall ${stamp}`, me.buildingId, { requiresApproval: true });
        facility.elsewhere = await createFacility(`E2E Room ${stamp}`, otherBuildingId);
    });

    afterAll(async () => {
        try {
            // FIRST and on its own: TNT-0002 must stay without the module even if a later clean-up step fails
            if (temp.demoModuleId) await prisma.companyModule.deleteMany({ where: { id: temp.demoModuleId } });
        } finally {
            try {
                // Only what this test created (bookings → events cascade; facilities → closures / photos cascade)
                const bookings = await prisma.facilityBooking.findMany({ where: { facilityId: { in: temp.facilityIds } }, select: { id: true } });
                const ids = [...temp.facilityIds, ...temp.closureIds, ...temp.blockIds, ...bookings.map((b) => b.id)];
                await prisma.auditLog.deleteMany({ where: { companyId: imsId, entityId: { in: ids } } });
                await removeNotices(prisma, ids);
                await prisma.unitRestriction.deleteMany({ where: { id: { in: temp.blockIds } } });
                await prisma.facilityBooking.deleteMany({ where: { facilityId: { in: temp.facilityIds } } });
                await prisma.facility.deleteMany({ where: { id: { in: temp.facilityIds } } });
            } finally {
                await app.close();
            }
        }
    });

    it("refuses a company without the module (403)", async () => {
        const res = await api().get("/facilities").set(as(demo)).expect(403);
        expect(res.body.message).toMatch(/Facility Booking/);
    });

    it("residents see and book only their own building's facilities", async () => {
        const list = await api().get("/my-bookings/facilities").set(as(residentToken)).expect(200);
        const ids = (list.body.facilities as { id: string }[]).map((f) => f.id);
        expect(ids).toEqual(expect.arrayContaining([facility.exclusive, facility.approval]));
        expect(ids).not.toContain(facility.elsewhere);

        await api().get(`/my-bookings/facilities/${facility.elsewhere}/availability`).set(as(residentToken)).expect(404);
        await api().post("/my-bookings").set(as(residentToken)).send({ facilityId: facility.elsewhere, date: dohaDay(3), start: "10:00", end: "11:00" }).expect(404);
        // The office routes stay closed to residents
        await api().get("/bookings").set(as(residentToken)).expect(403);
    });

    it("never double-books: two bookings of the same time at once → one 201, one 409", async () => {
        const date = dohaDay(4);
        const [a, b] = await Promise.all([
            api().post("/my-bookings").set(as(residentToken)).send({ facilityId: facility.exclusive, date, start: "10:00", end: "11:00" }),
            api().post("/bookings").set(as(admin)).send({ facilityId: facility.exclusive, residentId: neighbour, date, start: "10:00", end: "11:00" }),
        ]);
        expect([a.status, b.status].sort((x, y) => x - y)).toEqual([201, 409]);
        const refused = a.status === 409 ? a : b;
        expect(refused.body.message).toBe("This time is already booked — choose another time");
        expect(await prisma.facilityBooking.count({ where: { facilityId: facility.exclusive, status: { in: ["REQUESTED", "CONFIRMED"] } } })).toBe(1);

        // The audit row of the booking that was made (place = the facility's building)
        const made = await prisma.facilityBooking.findFirstOrThrow({ where: { facilityId: facility.exclusive }, select: { id: true } });
        const row = await prisma.auditLog.findFirstOrThrow({ where: { entityId: made.id }, select: { action: true, entityType: true, buildingIds: true } });
        expect(row).toEqual({ action: "CREATE", entityType: "facility-booking", buildingIds: [me.buildingId] });
    });

    it("shows residents only their unit's bookings (another unit's → 404)", async () => {
        const date = dohaDay(6);
        const theirs = await api().post("/bookings").set(as(admin)).send({ facilityId: facility.exclusive, residentId: neighbour, date, start: "15:00", end: "16:00" }).expect(201);
        const mine = await api().get("/my-bookings").set(as(residentToken)).expect(200);
        expect((mine.body.bookings as { id: string }[]).some((b) => b.id === theirs.body.id)).toBe(false);
        await api().post(`/my-bookings/${theirs.body.id}/cancel`).set(as(residentToken)).expect(404);
        // The reduced shape: no office notes, no booked-by
        for (const b of mine.body.bookings as Record<string, unknown>[]) {
            expect(b).not.toHaveProperty("officeNotes");
            expect(b).not.toHaveProperty("bookedByName");
        }
    });

    it("approval flow: REQUESTED → CONFIRMED, or REJECTED with the reason the resident sees", async () => {
        const first = await api().post("/my-bookings").set(as(residentToken)).send({ facilityId: facility.approval, date: dohaDay(7), start: "18:00", end: "20:00", guests: 2 }).expect(201);
        expect(first.body.status).toBe("REQUESTED");
        await api().post(`/bookings/${first.body.id}/approve`).set(as(admin)).send({}).expect(200);
        await api().post(`/bookings/${first.body.id}/approve`).set(as(admin)).send({}).expect(409); // already confirmed

        const second = await api().post("/my-bookings").set(as(residentToken)).send({ facilityId: facility.approval, date: dohaDay(8), start: "18:00", end: "19:00" }).expect(201);
        await api().post(`/bookings/${second.body.id}/reject`).set(as(admin)).send({}).expect(400); // reason required
        await api().post(`/bookings/${second.body.id}/reject`).set(as(admin)).send({ reason: "Hall closed for painting" }).expect(200);

        const mine = (await api().get("/my-bookings").set(as(residentToken)).expect(200)).body.bookings as { id: string; status: string; reason: string | null }[];
        expect(mine.find((b) => b.id === first.body.id)?.status).toBe("CONFIRMED");
        expect(mine.find((b) => b.id === second.body.id)).toMatchObject({ status: "REJECTED", reason: "Hall closed for painting" });
    });

    it("closures: new bookings are refused, an existing one is flagged and can be kept", async () => {
        const date = dohaDay(9);
        const existing = await api().post("/bookings").set(as(admin)).send({ facilityId: facility.exclusive, residentId: neighbour, date, start: "09:00", end: "10:00" }).expect(201);

        const closure = await api()
            .post("/facility-closures")
            .set(as(admin))
            .send({ facilityId: facility.exclusive, startDate: date, startTime: "00:00", endDate: date, endTime: "24:00", reason: "E2E maintenance" })
            .expect(201);
        temp.closureIds.push(closure.body.id);
        expect(closure.body.flagged).toBe(1);

        const refused = await api().post("/my-bookings").set(as(residentToken)).send({ facilityId: facility.exclusive, date, start: "14:00", end: "15:00" }).expect(400);
        expect(refused.body.message).toMatch(/^Closed .*E2E maintenance$/);

        const flagged = await api().get(`/bookings?view=closure&facilityId=${facility.exclusive}`).set(as(admin)).expect(200);
        expect((flagged.body.bookings as { id: string }[]).map((b) => b.id)).toEqual([existing.body.id]);

        await api().post(`/facility-closures/${closure.body.id}/resolve`).set(as(admin)).send({ action: "keep", note: "Private event, agreed with the FM" }).expect(200);
        const after = await prisma.facilityBooking.findUniqueOrThrow({ where: { id: existing.body.id }, select: { status: true, closureFlag: true } });
        expect(after).toEqual({ status: "CONFIRMED", closureFlag: false });
    });

    it("residents cancel only before the cut-off (409 after)", async () => {
        // The next whole hour at least 2 hours from now (Doha), inside the 24-hour cut-off
        const at = new Date(Math.ceil((Date.now() + 2 * 3_600_000) / 3_600_000) * 3_600_000);
        const parts = new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23" }).formatToParts(at);
        const get = (t: string) => parts.find((p) => p.type === t)!.value;
        const hour = Number(get("hour"));
        const start = `${String(hour).padStart(2, "0")}:00`;
        const end = hour === 23 ? "24:00" : `${String(hour + 1).padStart(2, "0")}:00`;

        const soon = await api().post("/my-bookings").set(as(residentToken)).send({ facilityId: facility.exclusive, date: `${get("year")}-${get("month")}-${get("day")}`, start, end }).expect(201);
        const res = await api().post(`/my-bookings/${soon.body.id}/cancel`).set(as(residentToken)).expect(409);
        expect(res.body.message).toMatch(/up to 24 hour\(s\) before the start/);
        // The office can still cancel it (with a reason)
        await api().post(`/bookings/${soon.body.id}/cancel`).set(as(admin)).send({ reason: "Resident called the office" }).expect(200);
    });

    it("a blocked unit can't book (400) until the block is removed", async () => {
        const block = await api().post("/facility-unit-blocks").set(as(admin)).send({ unitId: me.unitId, reason: "E2E unpaid service charges" }).expect(201);
        temp.blockIds.push(block.body.id);
        const res = await api().post("/my-bookings").set(as(residentToken)).send({ facilityId: facility.exclusive, date: dohaDay(11), start: "10:00", end: "11:00" }).expect(400);
        expect(res.body.message).toBe("Bookings are blocked for this unit: E2E unpaid service charges");
        await api().delete(`/facility-unit-blocks/${block.body.id}`).set(as(admin)).expect(200);
        await api().post("/my-bookings").set(as(residentToken)).send({ facilityId: facility.exclusive, date: dohaDay(11), start: "10:00", end: "11:00" }).expect(201);
    });

    it("another company gets 404 for IMS records (with the module on)", async () => {
        const row = await prisma.companyModule.create({ data: { companyId: demoId, module: "facilities", enabled: true, notes: "e2e (removed after the test)" }, select: { id: true } });
        temp.demoModuleId = row.id;
        const booking = await prisma.facilityBooking.findFirstOrThrow({ where: { facilityId: facility.exclusive }, select: { id: true } });

        await api().get(`/facilities/${facility.exclusive}`).set(as(demo)).expect(404);
        await api().get(`/bookings/${booking.id}`).set(as(demo)).expect(404);
        await api().post(`/bookings/${booking.id}/cancel`).set(as(demo)).send({ reason: "Not ours" }).expect(404);
        const list = await api().get("/bookings").set(as(demo)).expect(200);
        expect(list.body.bookings).toEqual([]);
    });

    it("the usage report and the dashboard count the same bookings the list shows", async () => {
        const from = dohaDay(0);
        const to = dohaDay(30);
        const report = await api().get(`/facility-reports/usage?from=${from}&to=${to}&facilityId=${facility.approval}`).set(as(admin)).expect(200);
        const bookingsKpi = (report.body.kpis as { label: string; value: number }[]).find((k) => k.label === "Bookings")!;
        expect(bookingsKpi.value).toBe(1); // the confirmed one; the rejected one doesn't count as booked

        const dash = await api().get("/facility-dashboard").set(as(admin)).expect(200);
        const view = await api().get("/bookings?view=to-approve").set(as(admin)).expect(200);
        expect(dash.body.toApprove.total).toBe(view.body.counts.toApprove);
        await api().get("/facility-dashboard").set(as(demo)).expect(200); // TNT-0002 now has the module: its own (empty) sections
    });
});
