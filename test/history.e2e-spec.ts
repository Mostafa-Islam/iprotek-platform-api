/**
 * File: test/history.e2e-spec.ts
 * Purpose: End-to-end tests of Step 31 (unit / building history) against the SEEDED dev database
 *          (run `npx prisma db seed` first; Docker + .env needed).
 *          Temporary records (all removed at the end, by the ids this test created): a staff member with a scope-"own"
 *          login that may open unit pages (units.view + work-orders.view — the seeded Technician role has no
 *          units.view), one work order assigned to them, a scope-"all" login WITHOUT residents.view / audit-log.view,
 *          and one resident (with its stays and audit rows) for the move-out rules.
 *          Covers: admin sees merged events newest first + the summary; "own" sees only their own work orders and no
 *          cost; another company's unit / building → 404; no residents without residents.view; module off (TNT-0002)
 *          → only core events; > 5 years / unknown type → 400; move-out date rules (future, before move-in → 400) and
 *          the stay closing; export (.xlsx + one EXPORT row, removed) and 403 without reports.export.
 *          Run: npm run test:e2e
 */
import "dotenv/config";
import { Test } from "@nestjs/testing";
import type { INestApplication } from "@nestjs/common";
import { hash } from "bcryptjs";
import request from "supertest";
import type { App } from "supertest/types.js";
import { AppModule } from "../src/app.module.js";
import { PrismaService } from "../src/prisma/prisma.service.js";
import { removeInspections } from "./inspection-cleanup.js";
import { removeCards } from "./step44-cleanup.js";

type Event = { id: string; type: string; at: string; code?: string | null; cost?: number | null };

describe("Unit / building history (e2e)", () => {
    let app: INestApplication<App>;
    let prisma: PrismaService;
    let admin: string; // tokens
    let ownTech: string;
    let noResidents: string;
    let demo: string;
    let imsId = "";
    let unit = { id: "", buildingId: "", levelId: "" }; // an IMS unit with seeded work orders
    let stayUnitId = ""; // an IMS unit with seeded stays
    let demoUnitId = "";
    const startedAt = new Date();
    const temp = { staffId: "", ownRoleId: "", ownUserId: "", noResRoleId: "", noResUserId: "", workOrderId: "", residentId: "", stayIds: [] as string[], auditIds: [] as string[] };

    const api = () => request(app.getHttpServer());
    const as = (token: string) => ({ authorization: `Bearer ${token}` });
    const isoDay = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

    // POST /auth/login → token
    async function login(email: string, password: string) {
        const res = await api().post("/auth/login").send({ email, password }).expect(200);
        return res.body.accessToken as string;
    }

    beforeAll(async () => {
        const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
        app = moduleRef.createNestApplication();
        await app.init();
        prisma = app.get(PrismaService);

        admin = await login("admin@ims.qa", "Admin@123");
        demo = await login("admin@demo.qa", "Admin@123");
        imsId = (await prisma.company.findUniqueOrThrow({ where: { code: "TNT-0001" }, select: { id: true } })).id;
        const seeded = await prisma.workOrder.findFirstOrThrow({ where: { companyId: imsId, unitId: { not: null }, levelId: { not: null } }, select: { unitId: true, buildingId: true, levelId: true } });
        unit = { id: seeded.unitId!, buildingId: seeded.buildingId, levelId: seeded.levelId! };
        stayUnitId = (await prisma.residentStay.findFirstOrThrow({ where: { companyId: imsId, movedInOn: { gte: new Date(`${isoDay(-4 * 365)}T00:00:00.000Z`) } }, select: { unitId: true } })).unitId;
        demoUnitId = (await prisma.unit.findFirstOrThrow({ where: { company: { code: "TNT-0002" } }, select: { id: true } })).id;

        // A staff member with an "own" login allowed to open unit pages, and one work order assigned to them
        temp.staffId = (await prisma.staff.create({ data: { companyId: imsId, employeeId: "EMP-E2E-H", name: "E2E History Tech", jobTitle: "Technician", department: "Maintenance", phone: "+974 55000001", skills: [] } })).id;
        temp.ownRoleId = (await prisma.role.create({ data: { companyId: imsId, name: "E2E History Own", scope: "own", permissions: ["units.view", "buildings.view", "work-orders.view"] } })).id;
        temp.ownUserId = (await prisma.user.create({ data: { companyId: imsId, roleId: temp.ownRoleId, email: "e2e.history.own@ims.qa", name: "E2E History Tech", passwordHash: await hash("Own@12345", 10), status: "ACTIVE" } })).id;
        await prisma.staff.update({ where: { id: temp.staffId }, data: { userId: temp.ownUserId } });
        temp.workOrderId = (
            await prisma.workOrder.create({
                data: { companyId: imsId, woNumber: "WO-E2E-H01", title: "E2E history job", status: "OPEN", buildingId: unit.buildingId, levelId: unit.levelId, unitId: unit.id, assignees: { connect: [{ id: temp.staffId }] } },
            })
        ).id;
        ownTech = await login("e2e.history.own@ims.qa", "Own@12345");

        // Scope "all" WITHOUT residents.view / audit-log.view / reports.export
        temp.noResRoleId = (await prisma.role.create({ data: { companyId: imsId, name: "E2E History NoRes", scope: "all", permissions: ["units.view", "work-orders.view"] } })).id;
        temp.noResUserId = (await prisma.user.create({ data: { companyId: imsId, roleId: temp.noResRoleId, email: "e2e.history.nores@ims.qa", name: "E2E History NoRes", passwordHash: await hash("NoRes@1234", 10), status: "ACTIVE" } })).id;
        noResidents = await login("e2e.history.nores@ims.qa", "NoRes@1234");
    });

    afterAll(async () => {
        // Rows that block deletes first (NoAction), then the rest — only what this test created
        await removeInspections(prisma, { stayIds: temp.stayIds });
        await prisma.residentStay.deleteMany({ where: { id: { in: temp.stayIds } } });
        await prisma.auditLog.deleteMany({ where: { id: { in: temp.auditIds } } });
        if (temp.residentId) await removeCards(prisma, [temp.residentId]);
        if (temp.residentId) await prisma.resident.deleteMany({ where: { id: temp.residentId } });
        if (temp.workOrderId) await prisma.workOrder.delete({ where: { id: temp.workOrderId } });
        await prisma.staff.deleteMany({ where: { id: temp.staffId } });
        await prisma.user.deleteMany({ where: { id: { in: [temp.ownUserId, temp.noResUserId].filter(Boolean) } } });
        await prisma.role.deleteMany({ where: { id: { in: [temp.ownRoleId, temp.noResRoleId].filter(Boolean) } } });
        await app.close();
    });

    it("admin: merged events newest first, default period of 12 months, summary with the cost", async () => {
        const res = await api().get(`/units/${unit.id}/history`).set(as(admin)).expect(200);
        const events = res.body.events as Event[];
        // Default period = the last 12 months up to the company's today (from = to − 1 year + 1 day)
        const { from, to } = res.body.filters as { from: string; to: string };
        const yearBefore = new Date(`${to}T00:00:00.000Z`);
        yearBefore.setUTCFullYear(yearBefore.getUTCFullYear() - 1);
        yearBefore.setUTCDate(yearBefore.getUTCDate() + 1);
        expect(from).toBe(yearBefore.toISOString().slice(0, 10));
        expect(events.some((e) => e.code === "WO-E2E-H01")).toBe(true);
        const times = events.map((e) => e.at);
        expect(times).toEqual([...times].sort().reverse());
        expect(res.body.summary.workOrders).toBeGreaterThanOrEqual(1);
        expect(typeof res.body.summary.maintenanceCost).toBe("number");
        expect(res.body.limit).toBe(1000);
    });

    it("scope 'own': only the work orders assigned to me, no cost, no residents", async () => {
        const res = await api().get(`/units/${unit.id}/history`).set(as(ownTech)).expect(200);
        const events = res.body.events as Event[];
        const workOrders = events.filter((e) => e.type === "work-order" || e.type === "ppm");
        expect(workOrders.map((e) => e.code)).toEqual(["WO-E2E-H01"]);
        expect(events.every((e) => e.cost === null || e.cost === undefined)).toBe(true);
        expect(events.some((e) => e.type === "resident")).toBe(false);
        expect(res.body.summary).toMatchObject({ workOrders: 1, maintenanceCost: null, movedIn: null });
    });

    it("another company's unit or building → 404", async () => {
        await api().get(`/units/${unit.id}/history`).set(as(demo)).expect(404);
        await api().get(`/buildings/${unit.buildingId}/history`).set(as(demo)).expect(404);
    });

    it("residents only with residents.view", async () => {
        const from = isoDay(-4 * 365);
        const withView = await api().get(`/units/${stayUnitId}/history?from=${from}&types=resident`).set(as(admin)).expect(200);
        expect((withView.body.events as Event[]).length).toBeGreaterThan(0);
        expect(withView.body.events.every((e: Event) => e.type === "resident")).toBe(true);

        const without = await api().get(`/units/${stayUnitId}/history?from=${from}`).set(as(noResidents)).expect(200);
        expect((without.body.events as Event[]).some((e) => e.type === "resident" || e.type === "change")).toBe(false);
        expect(without.body.summary.movedIn).toBeNull();
    });

    it("module off (TNT-0002) → only core events, no work-order cards", async () => {
        const res = await api().get(`/units/${demoUnitId}/history`).set(as(demo)).expect(200);
        expect((res.body.events as Event[]).every((e) => e.type === "resident" || e.type === "change")).toBe(true);
        expect(res.body.summary.workOrders).toBeNull();
    });

    it("the building history lists the unit's work order with its place", async () => {
        const res = await api().get(`/buildings/${unit.buildingId}/history?types=work-order`).set(as(admin)).expect(200);
        const mine = (res.body.events as (Event & { place: { href: string } | null })[]).find((e) => e.code === "WO-E2E-H01");
        expect(mine?.place?.href).toBe(`/locations/units/${unit.id}`);
    });

    it("filters: more than 5 years or an unknown type → 400", async () => {
        await api().get(`/units/${unit.id}/history?from=${isoDay(-6 * 366)}&to=${isoDay(0)}`).set(as(admin)).expect(400);
        await api().get(`/units/${unit.id}/history?types=invoice`).set(as(admin)).expect(400);
    });

    it("stays: move-out date rules, then the move-out shows on the unit history", async () => {
        // A unit with nobody living in it (the new owner breaks no rule)
        const free = await prisma.unit.findFirstOrThrow({ where: { companyId: imsId, category: "UNIT", residents: { none: {} } }, select: { id: true } });
        const created = await api()
            .post("/residents")
            .set(as(admin))
            .send({ unitId: free.id, type: "owner", name: "E2E Stay Owner", phone: "+974 55000002", tags: [], appMember: false, moveInDate: isoDay(-30) })
            .expect(201);
        temp.residentId = created.body.id;

        await api().patch(`/residents/${temp.residentId}/status`).set(as(admin)).send({ status: "INACTIVE", moveOutDate: isoDay(1) }).expect(400);
        await api().patch(`/residents/${temp.residentId}/status`).set(as(admin)).send({ status: "INACTIVE", moveOutDate: isoDay(-31) }).expect(400);
        await api().patch(`/residents/${temp.residentId}/status`).set(as(admin)).send({ status: "INACTIVE", moveOutDate: isoDay(-2) }).expect(200);

        const stays = await prisma.residentStay.findMany({ where: { residentId: temp.residentId }, select: { id: true, movedOutOn: true } });
        temp.stayIds.push(...stays.map((s) => s.id));
        expect(stays).toHaveLength(1);
        expect(stays[0].movedOutOn?.toISOString().slice(0, 10)).toBe(isoDay(-2));

        const res = await api().get(`/units/${free.id}/history?types=resident`).set(as(admin)).expect(200);
        const kinds = (res.body.events as (Event & { kind: string })[]).filter((e) => e.id.includes(stays[0].id)).map((e) => e.kind).sort();
        expect(kinds).toEqual(["moved-in", "moved-out"]);
        expect(res.body.summary.movedOut).toBeGreaterThanOrEqual(1);

        // This resident's audit rows (create + status), removed at the end by their ids
        const rows = await prisma.auditLog.findMany({ where: { companyId: imsId, entityType: "resident", entityId: temp.residentId }, select: { id: true, unitIds: true } });
        temp.auditIds.push(...rows.map((r) => r.id));
        expect(rows.every((r) => r.unitIds.includes(free.id))).toBe(true);
    });

    it("export: .xlsx + one EXPORT row; 403 without reports.export", async () => {
        const res = await api().get(`/units/${unit.id}/history/export`).set(as(admin)).buffer(true).expect(200);
        expect(res.headers["content-type"]).toContain("spreadsheetml");
        const row = await prisma.auditLog.findFirst({ where: { companyId: imsId, action: "EXPORT", entityType: "history", unitIds: { has: unit.id }, createdAt: { gte: startedAt } }, orderBy: { createdAt: "desc" } });
        expect(row).not.toBeNull();
        temp.auditIds.push(row!.id);

        await api().get(`/units/${unit.id}/history/export`).set(as(noResidents)).expect(403);
    });
});
