/**
 * File: test/services.e2e-spec.ts
 * Purpose: End-to-end tests of Step 43 (service requests, ratings, move-in / move-out forms) against the SEEDED dev database (run
 *          `npx prisma db seed` first).
 *          Temporary records (all removed at the end, by their ids): a building with 2 units, 2 lease parties, a lease with its Master
 *          Tenant, a Unit Owner, logins of both residents, a limited office login, a service, requests, ratings, forms and their files.
 *          Covers: a full slot is refused, also when two residents order at the same moment; cancel and the cut-off; ratings once and
 *          only by the requester, low rating → handled once / new work request; a move makes its form in the same transaction (a failing
 *          form stops the move); a signed form can't be edited; files only through the scoped routes; move-out damage → proposed
 *          deduction → deposit settlement; 403 without the module or the permission.
 *          Run: npm run test:e2e
 */
import "dotenv/config";
import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { hash } from "bcryptjs";
import request from "supertest";
import type { App } from "supertest/types.js";
import { AppModule } from "../src/app.module.js";
import { StorageService } from "../src/common/storage/storage.service.js";
import { PrismaService } from "../src/prisma/prisma.service.js";
import { StayEventRegistry } from "../src/residents/stay-events.js";
import { removeInspections } from "./inspection-cleanup.js";

const PASSWORD = "Resident@1234";
const dohaDay = (n: number) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Qatar", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(Date.now() + n * 86_400_000));
// A real 1 × 1 PNG: the PDF has to print it
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");

type FormItem = { id: string; room: string; name: string; condition: string | null; before: { condition: string | null } | null; depositClaimId: string | null };

describe("Resident Services (e2e)", () => {
    let app: INestApplication<App>;
    let prisma: PrismaService;
    let admin: string; // tokens
    let demo: string;
    let tenant: string; // the Master Tenant of unit 1
    let owner: string; // the Unit Owner of unit 2
    let elsewhere: string; // office login limited to another building
    let failMoves = false; // switches on a listener that refuses every move
    const stamp = Date.now().toString(36);
    const ims = { id: "" };
    const place = { buildingId: "", levelId: "", unit1: "", unit2: "" };
    const ids = { lease: "", tenant: "", owner: "", service: "", moveIn: "", moveOut: "", workRequest: "" };
    const temp = { parties: [] as string[], users: [] as string[], roles: [] as string[], requests: [] as string[], ratings: [] as string[] };

    const api = () => request(app.getHttpServer());
    const as = (token: string) => ({ authorization: `Bearer ${token}` });
    const get = async (path: string, token = admin, expected = 200) => (await api().get(path).set(as(token)).expect(expected)).body;
    const post = async (path: string, body: object, expected: number, token = admin) => (await api().post(path).set(as(token)).send(body).expect(expected)).body;
    const login = async (email: string, password: string) => (await api().post("/auth/login").send({ email, password }).expect(200)).body.accessToken as string;

    async function residentLogin(residentId: string, name: string) {
        const role = await prisma.role.findFirstOrThrow({ where: { companyId: ims.id, name: "Requester" }, select: { id: true } });
        const email = `${name}.${stamp}@e2e.test`;
        const user = await prisma.user.create({ data: { companyId: ims.id, roleId: role.id, email, name, passwordHash: await hash(PASSWORD, 10), status: "ACTIVE" }, select: { id: true } });
        temp.users.push(user.id);
        await prisma.resident.update({ where: { id: residentId }, data: { userId: user.id } });
        return login(email, PASSWORD);
    }

    async function order(start: string, token: string, expected: number, day = 2) {
        const body = await post("/my-services", { serviceId: ids.service, date: dohaDay(day), start }, expected, token);
        if (expected === 201) temp.requests.push(body.id);
        return body as { id: string; code: string; status: string; message: string };
    }

    // approve (when needed) → assign → start → done
    async function finish(id: string) {
        const staff = (await get("/service-requests/form-options")).staff as { id: string }[];
        await post(`/service-requests/${id}/assign`, { staffId: staff[0].id }, 200);
        await post(`/service-requests/${id}/start`, {}, 200);
        await post(`/service-requests/${id}/done`, { notes: "E2E" }, 200);
    }

    const form = (id: string) => get(`/inspections/${id}`);
    const sign = (id: string, party: "STAFF" | "RESIDENT", expected: number) => api().post(`/inspections/${id}/signatures`).set(as(admin)).field("party", party).field("name", `E2E ${party}`).attach("file", PNG, "signature.png").expect(expected);
    // Saves the form with every item in one condition; "damaged" = the index of a DAMAGED item
    async function fill(id: string, damaged?: number) {
        const f = await form(id);
        const items = (f.items as FormItem[]).map((i, n) => ({ id: i.id, room: i.room, name: i.name, condition: n === damaged ? "DAMAGED" : "GOOD", note: n === damaged ? "Hole in the wall" : null }));
        const body = { inspectedOn: dohaDay(0), notes: "E2E", items, meters: [{ type: "ELECTRICITY", meterNumber: "E1", reading: damaged === undefined ? 100 : 350.5 }, { type: "WATER", reading: 10 }], keys: [{ name: "Main door key", count: 2 }] };
        return { body, save: (expected: number) => api().patch(`/inspections/${id}`).set(as(admin)).send(body).expect(expected) };
    }

    beforeAll(async () => {
        const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
        app = moduleRef.createNestApplication();
        await app.init();
        prisma = app.get(PrismaService);
        app.get(StayEventRegistry).register(() => (failMoves ? Promise.reject(new Error("E2E: the form can't be made")) : Promise.resolve()));
        admin = await login("admin@ims.qa", "Admin@123");
        demo = await login("admin@demo.qa", "Admin@123");
        ims.id = (await prisma.company.findUniqueOrThrow({ where: { code: "TNT-0001" }, select: { id: true } })).id;

        // ---------- Places, the lease and its tenant, an owner ----------
        place.buildingId = (await prisma.building.create({ data: { companyId: ims.id, code: `SRV-${stamp}`, name: `E2E Services ${stamp}`, type: "residential" }, select: { id: true } })).id;
        place.levelId = (await prisma.level.create({ data: { companyId: ims.id, buildingId: place.buildingId, code: "01", name: "Level 1", sortOrder: 1 }, select: { id: true } })).id;
        const unit = async (n: number) => (await prisma.unit.create({ data: { companyId: ims.id, buildingId: place.buildingId, levelId: place.levelId, number: `S${n}-${stamp}`, category: "UNIT", type: "apartment" }, select: { id: true } })).id;
        [place.unit1, place.unit2] = [await unit(1), await unit(2)];
        const party = async (name: string, idNumber: string) => {
            const { id } = await post("/lease-parties", { type: "INDIVIDUAL", name: `${name} ${stamp}`, phone: "+974 55003388", idType: "QID", idNumber }, 201);
            temp.parties.push(id);
            return id as string;
        };
        const ownerPartyId = await party("E2E Services Owner", "28800000021");
        const tenantPartyId = await party("E2E Services Tenant", "28800000022");
        ids.lease = (await post("/contracts", { kind: "TENANT_LEASE", ownerPartyId, tenantPartyId, unitId: place.unit1, monthlyRent: 5000, paymentFrequency: "MONTHLY", chequeCount: 12, depositAmount: 5000, startDate: dohaDay(-20), endDate: dohaDay(344) }, 201)).id;
        await post(`/contracts/${ids.lease}/sign`, { signedOn: dohaDay(-20) }, 200);
        await post(`/lease-deposits/contracts/${ids.lease}`, { receivedOn: dohaDay(-10), amount: 5000, method: "BANK_TRANSFER", reference: "E2E" }, 201);
        ids.tenant = (await post(`/contracts/${ids.lease}/activate`, { moveInDate: dohaDay(-20) }, 200)).residentId;
        ids.owner = (await post("/residents", { unitId: place.unit2, type: "owner", name: `Olga ${stamp}`, phone: "+974 55003377", tags: [], appMember: false, moveInDate: dohaDay(-20) }, 201)).id;
        tenant = await residentLogin(ids.tenant, "tenant");
        owner = await residentLogin(ids.owner, "owner");

        const other = await prisma.building.findFirstOrThrow({ where: { companyId: ims.id, code: "BLD-002" }, select: { id: true } });
        const role = await prisma.role.create({ data: { companyId: ims.id, name: `E2E Services ${stamp}`, scope: "assigned", permissions: ["inspections.view", "service-requests.view", "ratings.view"] }, select: { id: true } });
        temp.roles.push(role.id);
        const user = await prisma.user.create({ data: { companyId: ims.id, roleId: role.id, email: `office.${stamp}@e2e.test`, name: "E2E Office", passwordHash: await hash(PASSWORD, 10), status: "ACTIVE", buildings: { connect: { id: other.id } } }, select: { id: true } });
        temp.users.push(user.id);
        elsewhere = await login(`office.${stamp}@e2e.test`, PASSWORD);

        // ---------- A service with ONE place per slot, only in our building ----------
        const hours = { open: "08:00", close: "20:00" };
        ids.service = (
            await post("/services", { name: `E2E Cleaning ${stamp}`, category: "CLEANING", price: 100, durationMinutes: 60, openingHours: Array(7).fill(hours), capacity: 1, minNoticeHours: 0, maxAdvanceDays: 30, cancelCutoffHours: 1, allowedTypes: ["owner", "master_tenant"], requiresApproval: false, buildingIds: [place.buildingId] }, 201)
        ).id;
    });

    afterAll(async () => {
        failMoves = false;
        if (!app) return;
        try {
            const inIds = (list: string[]) => ({ id: { in: list.filter(Boolean) } });
            const unitIds = [place.unit1, place.unit2].filter(Boolean);
            const contractId = ids.lease || "none";
            const idOf = (rows: { id: string }[]) => rows.map((r) => r.id);
            const deposits = idOf(await prisma.deposit.findMany({ where: { contractId }, select: { id: true } }));
            const claims = idOf(await prisma.depositClaim.findMany({ where: { contractId }, select: { id: true } }));
            await removeInspections(prisma, { unitIds }, app.get(StorageService));
            await prisma.rating.deleteMany({ where: inIds(temp.ratings) });
            if (ids.workRequest) await prisma.workRequest.deleteMany({ where: { id: ids.workRequest } });
            await prisma.serviceRequest.deleteMany({ where: inIds(temp.requests) });
            if (ids.service) await prisma.service.deleteMany({ where: { id: ids.service } });
            await prisma.auditLog.deleteMany({ where: { companyId: ims.id, entityId: { in: [...temp.requests, ...temp.ratings, ...temp.parties, ...deposits, ...claims, ids.service, ids.lease, ids.tenant, ids.owner, ids.workRequest].filter(Boolean) } } });
            // Money first (NoAction); the deductions go with their deposit, then the claims
            await prisma.deposit.deleteMany({ where: { contractId } });
            await prisma.depositClaim.deleteMany({ where: { contractId } });
            await prisma.rentInstallment.deleteMany({ where: { contractId } });
            await prisma.contract.deleteMany({ where: { id: contractId } });
            await prisma.leaseParty.deleteMany({ where: inIds(temp.parties) });
            await prisma.residentStay.deleteMany({ where: { unitId: { in: unitIds } } });
            await prisma.resident.deleteMany({ where: inIds([ids.tenant, ids.owner]) });
            if (place.buildingId) await prisma.building.deleteMany({ where: { id: place.buildingId } });
            await prisma.user.deleteMany({ where: inIds(temp.users) });
            await prisma.role.deleteMany({ where: inIds(temp.roles) });
        } finally {
            await app.close();
        }
    });

    // ---------- Service requests ----------

    it("needs the module and the permission (403)", async () => {
        expect((await get("/services", demo, 403)).message).toMatch(/Resident Services/);
        await get("/service-requests", tenant, 403);
        await get("/inspections", tenant, 403);
    });

    it("refuses a full slot, also when two residents order at the same moment", async () => {
        await order("09:00", tenant, 201);
        const full = await order("09:00", owner, 409);
        expect(full.message).toMatch(/fully booked/);
        const { days } = await get(`/my-services/catalogue/${ids.service}/slots?from=${dohaDay(2)}`, owner);
        expect(days[0].cells.find((c: { start: string }) => c.start === "09:00")).toMatchObject({ state: "full", left: 0 });

        const both = await Promise.all([tenant, owner].map((t) => api().post("/my-services").set(as(t)).send({ serviceId: ids.service, date: dohaDay(2), start: "11:00" })));
        temp.requests.push(...both.filter((r) => r.status === 201).map((r) => r.body.id as string));
        expect(both.map((r) => r.status).sort((x, y) => x - y)).toEqual([201, 409]);
        await order("09:30", owner, 400); // not a time of the list
    });

    it("a cancelled request frees its place; someone else's request doesn't exist for me", async () => {
        const mine = await order("13:00", tenant, 201);
        await post(`/my-services/${mine.id}/cancel`, {}, 404, owner);
        await post(`/my-services/${mine.id}/cancel`, {}, 200, tenant);
        await post(`/my-services/${mine.id}/cancel`, {}, 409, tenant);
        await order("13:00", owner, 201);
    });

    it("goes through its steps in order; the price is kept and charged once done", async () => {
        const { id } = await order("15:00", tenant, 201);
        await post(`/service-requests/${id}/start`, {}, 409); // nobody assigned
        await post(`/service-requests/${id}/charge`, { charged: true }, 409);
        await get(`/service-requests/${id}`, elsewhere, 404); // another building
        await finish(id);
        await post(`/service-requests/${id}/cancel`, { reason: "E2E too late" }, 409);
        await post(`/service-requests/${id}/charge`, { charged: true }, 200);
        expect(await get(`/service-requests/${id}`)).toMatchObject({ status: "DONE", price: 100, charged: true });
    });

    // ---------- Ratings ----------

    it("is rated once, only by its requester; a low rating is handled once or becomes a work request", async () => {
        const first = await order("16:00", tenant, 201);
        const rating = { source: "SERVICE_REQUEST", id: first.id, stars: 2, comment: "E2E late" };
        await post("/ratings", rating, 409, tenant); // not done yet
        await finish(first.id);
        expect((await get("/ratings/mine", tenant)).waiting.map((w: { id: string }) => w.id)).toContain(first.id);
        await post("/ratings", rating, 404, owner);
        await post("/ratings", { ...rating, stars: 6 }, 400, tenant);

        // Twice at the same moment → one rating
        const both = await Promise.all([1, 2].map(() => api().post("/ratings").set(as(tenant)).send(rating)));
        expect(both.map((r) => r.status).sort((x, y) => x - y)).toEqual([201, 409]);
        const ratingId = both.find((r) => r.status === 201)!.body.id as string;
        temp.ratings.push(ratingId);
        await post("/ratings", rating, 409, tenant);
        expect((await get("/ratings/mine", tenant)).waiting.map((w: { id: string }) => w.id)).not.toContain(first.id);

        expect((await get("/ratings?view=low-open")).rows.map((r: { id: string }) => r.id)).toContain(ratingId);
        expect((await get("/ratings", elsewhere)).rows.map((r: { id: string }) => r.id)).not.toContain(ratingId);
        const follow = await post(`/ratings/${ratingId}/follow-up`, { title: "E2E clean again", description: "The resident was not happy" }, 201);
        ids.workRequest = follow.workRequestId;
        expect(await prisma.workRequest.findUniqueOrThrow({ where: { id: ids.workRequest } })).toMatchObject({ status: "SUBMITTED", requesterResidentId: ids.tenant, unitId: place.unit1 });
        await post(`/ratings/${ratingId}/handle`, { note: "Called the resident" }, 409);
    });

    it("reports the ratings per technician and service", async () => {
        const report = await get(`/rating-reports/ratings?from=${dohaDay(-1)}&to=${dohaDay(0)}&buildingId=${place.buildingId}`);
        expect(report.kpis[0]).toMatchObject({ label: "Ratings", value: 1 });
        expect(report.tables.find((t: { title: string }) => t.title === "Per technician").rows[0]).toMatchObject({ average: 2, count: 1, low: 1 });
        await get(`/rating-reports/ratings?from=${dohaDay(-1)}&to=${dohaDay(0)}`, elsewhere, 403); // no reports.view
    });

    // ---------- Forms ----------

    it("activating the lease made the move-in form; both signatures lock it and make the PDF", async () => {
        const open = await get(`/inspections?unitId=${place.unit1}`);
        expect(open.rows).toHaveLength(1);
        ids.moveIn = open.rows[0].id;
        expect(open.rows[0]).toMatchObject({ kind: "MOVE_IN", status: "OPEN", movedInOn: dohaDay(-20) });
        await get(`/inspections/${ids.moveIn}`, elsewhere, 404);

        await sign(ids.moveIn, "STAFF", 409); // not filled in
        const filled = await fill(ids.moveIn);
        await filled.save(200);
        const itemId = filled.body.items[0].id;
        await api().post(`/inspections/${ids.moveIn}/photos`).set(as(admin)).field("itemId", itemId).attach("photos", PNG, "wall.png").expect(201);

        // The first signature freezes the form; clearing it opens it again
        await sign(ids.moveIn, "STAFF", 200);
        await filled.save(409);
        await api().delete(`/inspections/${ids.moveIn}/signatures`).set(as(admin)).expect(200);
        await filled.save(200);

        await sign(ids.moveIn, "STAFF", 200);
        expect((await sign(ids.moveIn, "RESIDENT", 200)).body).toMatchObject({ closed: true });
        const signed = await form(ids.moveIn);
        expect(signed).toMatchObject({ status: "SIGNED", hasPdf: true });

        // Locked for good
        await filled.save(409);
        await api().post(`/inspections/${ids.moveIn}/photos`).set(as(admin)).field("itemId", itemId).attach("photos", PNG, "late.png").expect(409);
        await api().delete(`/inspections/${ids.moveIn}/photos/${signed.items[0].photos[0].id}`).set(as(admin)).expect(409);
        await api().delete(`/inspections/${ids.moveIn}/signatures`).set(as(admin)).expect(409);
        await post(`/inspections/${ids.moveIn}/cancel`, { reason: "E2E too late" }, 409);
    });

    it("serves photos, signatures and the PDF only inside the scope; the resident sees only their own PDF", async () => {
        const { items } = await form(ids.moveIn);
        const files = [`/inspections/${ids.moveIn}/photos/${items[0].photos[0].id}`, `/inspections/${ids.moveIn}/signatures/RESIDENT`, `/inspections/${ids.moveIn}/pdf`];
        for (const path of files) {
            await api().get(path).expect(401);
            await api().get(path).set(as(elsewhere)).expect(404);
            await api().get(path).set(as(tenant)).expect(403);
            await api().get(path).set(as(admin)).expect(200);
        }
        expect((await get("/my-inspections", tenant)).forms.map((f: { id: string }) => f.id)).toEqual([ids.moveIn]);
        const pdf = await api().get(`/my-inspections/${ids.moveIn}/pdf`).set(as(tenant)).expect(200);
        expect(pdf.headers["content-type"]).toContain("application/pdf");
        await api().get(`/my-inspections/${ids.moveIn}/pdf`).set(as(owner)).expect(404);
        // Every opening is logged (the office once, the resident once)
        expect(await prisma.auditLog.count({ where: { entityId: ids.moveIn, action: "DOWNLOAD" } })).toBe(2);
    });

    it("a move whose form can't be made doesn't happen", async () => {
        failMoves = true;
        await api().patch(`/residents/${ids.owner}/status`).set(as(admin)).send({ status: "INACTIVE" }).expect(500);
        failMoves = false;
        expect(await prisma.resident.findUniqueOrThrow({ where: { id: ids.owner }, select: { status: true } })).toEqual({ status: "ACTIVE" });
        expect(await prisma.residentStay.count({ where: { residentId: ids.owner, movedOutOn: null } })).toBe(1);
        expect(await prisma.inspection.count({ where: { unitId: place.unit2, kind: "MOVE_OUT" } })).toBe(0);
    });

    it("move-out: the move-in condition stands beside, and a damage becomes a deposit deduction", async () => {
        await post(`/contracts/${ids.lease}/terminate`, { endedOn: dohaDay(0), reason: "E2E: tenant left early" }, 200);
        const open = await get(`/inspections?unitId=${place.unit1}&kind=MOVE_OUT&status=OPEN`); // = the warning on the unit page
        expect(open.rows).toHaveLength(1);
        ids.moveOut = open.rows[0].id;

        await (await fill(ids.moveOut, 0)).save(200);
        const damaged = ((await form(ids.moveOut)).items as FormItem[])[0];
        expect(damaged).toMatchObject({ condition: "DAMAGED", before: { condition: "GOOD" } });
        const claim = { amount: 700, reason: `${damaged.room} — ${damaged.name}: hole in the wall` };
        await post(`/inspections/${ids.moveOut}/items/${damaged.id}/deduction`, claim, 409); // not signed yet

        // The tenant is gone: closed with a reason, after the staff signature
        await post(`/inspections/${ids.moveOut}/close-unsigned`, { reason: "Tenant left the country" }, 409);
        await sign(ids.moveOut, "STAFF", 200);
        await post(`/inspections/${ids.moveOut}/close-unsigned`, { reason: "Tenant left the country" }, 200);
        expect(await form(ids.moveOut)).toMatchObject({ status: "UNSIGNED", hasPdf: true, canDeduct: true });

        await post(`/inspections/${ids.moveOut}/items/${damaged.id}/deduction`, claim, 201);
        await post(`/inspections/${ids.moveOut}/items/${damaged.id}/deduction`, claim, 409); // once

        // The deposit card suggests it; the settlement uses it once
        const { deposit } = await get(`/rent/contracts/${ids.lease}`);
        expect(deposit.claims).toHaveLength(1);
        expect(deposit.claims[0]).toMatchObject({ amount: 700, reason: claim.reason });
        const line = { kind: "DAMAGE", amount: 700, reason: claim.reason, claimId: deposit.claims[0].id };
        await post(`/lease-deposits/${deposit.id}/settlement`, { deductions: [line, line] }, 400);
        await post(`/lease-deposits/${deposit.id}/settlement`, { deductions: [line] }, 201);
        expect((await get(`/rent/contracts/${ids.lease}`)).deposit).toMatchObject({ claims: [], settlements: [{ deductionTotal: 700, refundAmount: 4300 }] });
        await post(`/lease-deposits/claims/${line.claimId}/dismiss`, { reason: "E2E: already used" }, 409);
    });
});
