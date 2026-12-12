/**
 * File: test/appointments.e2e-spec.ts
 * Purpose: End-to-end tests of Step 35 (tenant appointments) against the SEEDED dev database
 *          (run `npx prisma db seed` first; Docker + .env needed; e2e runs with PPM_ALLOW_ASOF=true).
 *          Temporary records (all removed at the end, by the ids this test created): a staff member with a Technician
 *          login, 2 work orders assigned to them (one in the seeded resident login's unit, one in another occupied unit),
 *          a PPM plan "needs a tenant appointment" + the work orders it generates, a maintenance CompanyModule row for
 *          TNT-0002 (so its admin reaches the service → 404, not the module guard's 403) and the audit rows written for
 *          these work orders / the plan. Appointments, their events and timelines go with their work orders (cascade).
 *          Covers: booking (one open visit per work order → 409), past time → 400, clash → 409 "Visit clash" and
 *          "Save anyway" written in the audit row (place = the unit), technician scope (own work orders only), resident
 *          (only their CURRENT unit, reduced shape, confirm / ask for another time), another company → 404, NO_ACCESS
 *          (IN_PROGRESS → ON_HOLD + a new TO_BOOK visit; OPEN stays OPEN), the generator run twice → one work order and
 *          one appointment, and the plan flag refused on a common area.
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

type Appointment = { id: string; status: string; workOrderId: string; contactResidentId: string | null; changeRequested: boolean };

describe("Tenant appointments (e2e)", () => {
    let app: INestApplication<App>;
    let prisma: PrismaService;
    let admin: string; // tokens
    let tech: string; // the temporary technician (scope own)
    let rajesh: string; // a seeded technician (not assigned to the temporary work orders)
    let residentToken: string;
    let demo: string;
    let imsId = "";
    let demoId = "";
    let mine = { unitId: "", buildingId: "", levelId: "", residentId: "" }; // the resident login's current unit
    let other = { unitId: "", buildingId: "", levelId: "" }; // another occupied unit
    let commonArea = { unitId: "", buildingId: "", levelId: "" };
    const temp = { staffId: "", userId: "", workOrderIds: [] as string[], planId: "", demoModuleId: "" };

    const api = () => request(app.getHttpServer());
    const as = (token: string) => ({ authorization: `Bearer ${token}` });
    // A plain date n days from now (UTC → in Doha the same day or the next; always in the future for n ≥ 2)
    const isoDay = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

    async function login(email: string, password: string) {
        const res = await api().post("/auth/login").send({ email, password }).expect(200);
        return res.body.accessToken as string;
    }

    // The work order's visits (office view)
    async function visitsOf(workOrderId: string, token = admin) {
        const res = await api().get(`/work-orders/${workOrderId}/appointments`).set(as(token)).expect(200);
        return res.body as { appointments: Appointment[]; contacts: { residentId: string }[]; canBook: boolean; defaultContactId: string | null };
    }
    const openVisit = async (workOrderId: string) => (await visitsOf(workOrderId)).appointments.find((a) => ["TO_BOOK", "PROPOSED", "CONFIRMED"].includes(a.status))!;

    beforeAll(async () => {
        const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
        app = moduleRef.createNestApplication();
        await app.init();
        prisma = app.get(PrismaService);

        admin = await login("admin@ims.qa", "Admin@123");
        demo = await login("admin@demo.qa", "Admin@123");
        rajesh = await login("rajesh.kumar@ims.qa", "Tech@1234");
        imsId = (await prisma.company.findUniqueOrThrow({ where: { code: "TNT-0001" }, select: { id: true } })).id;
        demoId = (await prisma.company.findUniqueOrThrow({ where: { code: "TNT-0002" }, select: { id: true } })).id;

        // The seeded resident login and the unit of their open stay
        const res = await prisma.resident.findFirstOrThrow({
            where: { companyId: imsId, userId: { not: null }, status: "ACTIVE" },
            select: { id: true, user: { select: { email: true } }, stays: { where: { movedOutOn: null }, select: { unitId: true, buildingId: true, unit: { select: { levelId: true } } } } },
        });
        const stay = res.stays[0];
        mine = { unitId: stay.unitId, buildingId: stay.buildingId, levelId: stay.unit.levelId, residentId: res.id };
        residentToken = await login(res.user!.email, "Resident@123");

        // Another unit with a current resident, and a common area
        const otherStay = await prisma.residentStay.findFirstOrThrow({
            where: { companyId: imsId, movedOutOn: null, unitId: { not: mine.unitId }, resident: { status: "ACTIVE" }, unit: { category: "UNIT" } },
            select: { unitId: true, buildingId: true, unit: { select: { levelId: true } } },
        });
        other = { unitId: otherStay.unitId, buildingId: otherStay.buildingId, levelId: otherStay.unit.levelId };
        const area = await prisma.unit.findFirstOrThrow({ where: { companyId: imsId, category: "AREA" }, select: { id: true, buildingId: true, levelId: true } });
        commonArea = { unitId: area.id, buildingId: area.buildingId, levelId: area.levelId };

        // A technician (seeded Technician role, scope own) and two work orders assigned to them
        const role = await prisma.role.findFirstOrThrow({ where: { companyId: imsId, name: "Technician" }, select: { id: true } });
        temp.staffId = (await prisma.staff.create({ data: { companyId: imsId, employeeId: "EMP-E2E-AP", name: "E2E Visit Tech", jobTitle: "Technician", department: "Maintenance", phone: "+974 55000035", skills: [] } })).id;
        temp.userId = (await prisma.user.create({ data: { companyId: imsId, roleId: role.id, email: "e2e.visits.tech@ims.qa", name: "E2E Visit Tech", passwordHash: await hash("Tech@1234", 10), status: "ACTIVE" } })).id;
        await prisma.staff.update({ where: { id: temp.staffId }, data: { userId: temp.userId } });
        tech = await login("e2e.visits.tech@ims.qa", "Tech@1234");
        for (const [n, place] of [[1, mine], [2, other]] as const) {
            const wo = await prisma.workOrder.create({
                data: { companyId: imsId, woNumber: `WO-E2E-AP${n}`, title: `E2E visit job ${n}`, status: "OPEN", buildingId: place.buildingId, levelId: place.levelId, unitId: place.unitId, assignees: { connect: [{ id: temp.staffId }] } },
                select: { id: true },
            });
            temp.workOrderIds.push(wo.id);
        }
    });

    afterAll(async () => {
        try {
            // FIRST and on its own: TNT-0002 must stay "Core only" even if a test or a later clean-up step fails
            if (temp.demoModuleId) await prisma.companyModule.deleteMany({ where: { id: temp.demoModuleId } });
        } finally {
            try {
                // Only what this test created: audit rows of its work orders / plan, the work orders (visits, events and
                // timelines cascade), the plan, the technician
                const planWos = temp.planId ? await prisma.workOrder.findMany({ where: { ppmPlanId: temp.planId }, select: { id: true } }) : [];
                const woIds = [...temp.workOrderIds, ...planWos.map((w) => w.id)];
                await prisma.auditLog.deleteMany({ where: { companyId: imsId, entityId: { in: [...woIds, temp.planId].filter(Boolean) } } });
                await prisma.workOrder.deleteMany({ where: { id: { in: woIds } } });
                if (temp.planId) await prisma.ppmPlan.deleteMany({ where: { id: temp.planId } });
                await prisma.staff.deleteMany({ where: { id: temp.staffId } });
                await prisma.user.deleteMany({ where: { id: temp.userId } });
            } finally {
                await app.close();
            }
        }
    });

    it("books a visit to book with the default contact; a second open one → 409", async () => {
        const [wo1] = temp.workOrderIds;
        const before = await visitsOf(wo1);
        expect(before.canBook).toBe(true);
        expect(before.contacts.length).toBeGreaterThan(0);
        await api().post(`/work-orders/${wo1}/appointments`).set(as(admin)).send({}).expect(201);
        const after = await visitsOf(wo1);
        expect(after.appointments).toHaveLength(1);
        expect(after.appointments[0]).toMatchObject({ status: "TO_BOOK", contactResidentId: before.defaultContactId });
        expect(after.canBook).toBe(false);
        await api().post(`/work-orders/${wo1}/appointments`).set(as(admin)).send({}).expect(409);
    });

    it("refuses a time in the past (400), then proposes one (audit row on the work order, place = the unit)", async () => {
        const [wo1] = temp.workOrderIds;
        const visit = await openVisit(wo1);
        const past = await api().post(`/appointments/${visit.id}/schedule`).set(as(admin)).send({ date: isoDay(-2), start: "09:00", end: "11:00" }).expect(400);
        expect(past.body.message).toBe("The visit can't start in the past");
        await api().post(`/appointments/${visit.id}/schedule`).set(as(admin)).send({ date: isoDay(5), start: "09:00", end: "11:00" }).expect(200);
        expect((await openVisit(wo1)).status).toBe("PROPOSED");
        const row = await prisma.auditLog.findFirstOrThrow({ where: { entityId: wo1, summary: { contains: "visit proposed" } }, select: { action: true, unitIds: true } });
        expect(row).toMatchObject({ action: "UPDATE", unitIds: [mine.unitId] });
    });

    it("warns about a clash with the same technician; 'Save anyway' is written in the audit row", async () => {
        const [, wo2] = temp.workOrderIds;
        const body = { date: isoDay(5), start: "10:00", end: "11:00" };
        const clash = await api().post(`/work-orders/${wo2}/appointments`).set(as(admin)).send(body).expect(409);
        expect(clash.body.message).toMatch(/^Visit clash: E2E Visit Tech already has a visit .*WO-E2E-AP1/);
        await api().post(`/work-orders/${wo2}/appointments`).set(as(admin)).send({ ...body, allowClash: true }).expect(201);
        const row = await prisma.auditLog.findFirstOrThrow({ where: { entityId: wo2, summary: { contains: "saved despite a clash" } }, select: { changes: true } });
        expect(JSON.stringify(row.changes)).toContain("Saved despite clash");
    });

    it("technician: only visits of their own work orders (another technician → empty list / 404)", async () => {
        const [wo1] = temp.workOrderIds;
        const visit = await openVisit(wo1);
        const own = await api().get(`/appointments?workOrderId=${wo1}`).set(as(tech)).expect(200);
        expect(own.body.appointments.map((a: Appointment) => a.id)).toEqual([visit.id]);
        const others = await api().get(`/appointments?workOrderId=${wo1}`).set(as(rajesh)).expect(200);
        expect(others.body.appointments).toEqual([]);
        await api().post(`/appointments/${visit.id}/confirm`).set(as(rajesh)).send({}).expect(404);
        await api().get(`/work-orders/${wo1}/appointments`).set(as(rajesh)).expect(404);
    });

    it("another company → 404 (even with the module on)", async () => {
        temp.demoModuleId = (await prisma.companyModule.create({ data: { companyId: demoId, module: "maintenance", enabled: true }, select: { id: true } })).id;
        const visit = await openVisit(temp.workOrderIds[0]);
        await api().post(`/appointments/${visit.id}/confirm`).set(as(demo)).send({}).expect(404);
        await api().get(`/work-orders/${temp.workOrderIds[0]}/appointments`).set(as(demo)).expect(404);
    });

    it("resident: only their current unit, reduced shape; confirm, then ask for another time", async () => {
        const [wo1, wo2] = temp.workOrderIds;
        const visit = await openVisit(wo1);
        const elsewhere = await openVisit(wo2);
        const list = await api().get("/my-appointments").set(as(residentToken)).expect(200);
        const row = (list.body.appointments as Record<string, unknown>[]).find((a) => a.id === visit.id)!;
        expect(row).toMatchObject({ status: "PROPOSED", title: "E2E visit job 1", who: "E2E Visit Tech", canConfirm: true });
        for (const key of ["woNumber", "workOrderId", "notes", "contactPhone", "assignees", "outcomeNote"]) expect(row).not.toHaveProperty(key);
        expect((list.body.appointments as { id: string }[]).some((a) => a.id === elsewhere.id)).toBe(false);

        // Another unit's visit → 404; an office route → 403 (no work-orders.edit)
        await api().post(`/my-appointments/${elsewhere.id}/confirm`).set(as(residentToken)).expect(404);
        await api().post(`/appointments/${visit.id}/confirm`).set(as(residentToken)).send({}).expect(403);

        await api().post(`/my-appointments/${visit.id}/confirm`).set(as(residentToken)).expect(200);
        expect((await openVisit(wo1)).status).toBe("CONFIRMED");
        await api().post(`/my-appointments/${visit.id}/request-change`).set(as(residentToken)).send({ note: "x" }).expect(400);
        await api().post(`/my-appointments/${visit.id}/request-change`).set(as(residentToken)).send({ note: "Any morning next week please" }).expect(200);
        expect(await openVisit(wo1)).toMatchObject({ status: "TO_BOOK", changeRequested: true });
    });

    it("NO_ACCESS: IN_PROGRESS → ON_HOLD with a new visit to book; an OPEN work order stays OPEN", async () => {
        const [wo1, wo2] = temp.workOrderIds;
        // A visit that started an hour ago (set directly: the API never books the past)
        const v1 = await openVisit(wo1);
        await api().post(`/appointments/${v1.id}/schedule`).set(as(admin)).send({ date: isoDay(6), start: "09:00", end: "11:00", confirmed: true }).expect(200);
        await prisma.appointment.update({ where: { id: v1.id }, data: { startsAt: new Date(Date.now() - 3_600_000), endsAt: new Date(Date.now() + 3_600_000) } });
        await api().post(`/work-orders/${wo1}/status`).set(as(tech)).send({ status: "IN_PROGRESS" }).expect(200);

        await api().post(`/appointments/${v1.id}/no-access`).set(as(tech)).send({ reason: "Nobody home" }).expect(200);
        const wo = await prisma.workOrder.findUniqueOrThrow({ where: { id: wo1 }, select: { status: true } });
        expect(wo.status).toBe("ON_HOLD");
        const after = await visitsOf(wo1);
        expect(after.appointments.find((a) => a.id === v1.id)?.status).toBe("NO_ACCESS");
        expect(after.appointments.filter((a) => a.status === "TO_BOOK")).toHaveLength(1);
        // Final: no second outcome
        await api().post(`/appointments/${v1.id}/done`).set(as(admin)).send({}).expect(409);

        const v2 = await openVisit(wo2);
        await prisma.appointment.update({ where: { id: v2.id }, data: { startsAt: new Date(Date.now() - 3_600_000), endsAt: new Date(Date.now() + 3_600_000) } });
        await api().post(`/appointments/${v2.id}/no-access`).set(as(admin)).send({ reason: "Nobody home" }).expect(200);
        expect((await prisma.workOrder.findUniqueOrThrow({ where: { id: wo2 }, select: { status: true } })).status).toBe("OPEN");
    });

    it("PPM: the flag is refused on a common area; the generator run twice makes ONE work order with ONE visit", async () => {
        const pm = await prisma.category.findFirstOrThrow({ where: { companyId: imsId, type: "PM" }, select: { id: true } });
        const today = isoDay(0);
        const plan = {
            title: "E2E tenant visit plan",
            categoryId: pm.id,
            assetIds: [],
            workOrderMode: "PER_ASSET",
            assignmentMode: "STAFF",
            assigneeIds: [temp.staffId],
            tasks: [],
            frequencyUnit: "MONTH",
            interval: 1,
            startDate: today,
            leadDays: 0,
            needsAppointment: true,
        };
        const refused = await api().post("/ppm").set(as(admin)).send({ ...plan, buildingId: commonArea.buildingId, levelId: commonArea.levelId, unitId: commonArea.unitId }).expect(400);
        expect(refused.body.message).toBe("Common areas don't need a tenant appointment");

        const created = await api().post("/ppm").set(as(admin)).send({ ...plan, buildingId: mine.buildingId, levelId: mine.levelId, unitId: mine.unitId }).expect(201);
        temp.planId = created.body.id;
        // "As of" 35 days ahead: the first due date is certainly reached whatever the UTC / Doha date difference
        // (a monthly plan may also make its second occurrence — every work order must still get exactly one visit)
        const asOf = isoDay(35);
        await api().post("/ppm/run").set(as(admin)).send({ asOf, planId: temp.planId }).expect(200);
        await api().post("/ppm/run").set(as(admin)).send({ asOf, planId: temp.planId }).expect(200);

        const made = await prisma.workOrder.findMany({ where: { ppmPlanId: temp.planId, dueDate: { lte: new Date(`${asOf}T00:00:00.000Z`) } }, select: { id: true, appointments: { select: { status: true, contactResidentId: true } } } });
        expect(made.length).toBeGreaterThanOrEqual(1);
        for (const wo of made) {
            expect(wo.appointments).toHaveLength(1);
            expect(wo.appointments[0].status).toBe("TO_BOOK");
        }
        // Each occurrence once (ppmKey unique) → no duplicate due dates
        const keys = await prisma.workOrder.findMany({ where: { ppmPlanId: temp.planId }, select: { ppmKey: true } });
        expect(new Set(keys.map((k) => k.ppmKey)).size).toBe(keys.length);
    });
});
