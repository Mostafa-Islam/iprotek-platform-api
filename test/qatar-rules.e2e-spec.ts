/**
 * File: test/qatar-rules.e2e-spec.ts
 * Purpose: End-to-end tests of the Qatar rules (src/common/qatar.ts) in the API schemas for admins,
 *          residents, staff and vendors — the API refuses what the browser form would refuse.
 *          Runs against the SEEDED dev database (run `npx prisma db seed` first; Docker + .env needed).
 *          Records it creates use "e2e-qatar" emails / "E2E Qatar" names and are removed at the end.
 *          Covers: +974 without 8 digits → 400, phone without a country code → 400, QID not 11 digits → 400,
 *          ID type without a number (and the other way) → 400, unknown ID type → 400, any other valid
 *          country code (+1) → accepted.
 *          Run: npm run test:e2e
 */
import "dotenv/config";
import { Test } from "@nestjs/testing";
import type { INestApplication } from "@nestjs/common";
import request from "supertest";
import type { App } from "supertest/types.js";
import { AppModule } from "../src/app.module.js";
import { PrismaService } from "../src/prisma/prisma.service.js";
import { removeCards } from "./step44-cleanup.js";

describe("Qatar rules in the API schemas (e2e)", () => {
    let app: INestApplication<App>;
    let prisma: PrismaService;
    let admin: string; // token
    let companyId: string;
    let unitId: string; // an empty seeded unit (category UNIT)
    let roleId: string; // Auditor
    // Records this test made (by route), cleaned up by id: the one valid "+1" staff member, plus anything a broken
    // rule would let through (a 201 where a 400 was expected)
    const made: Record<"/staff" | "/residents" | "/admins" | "/vendors", string[]> = { "/staff": [], "/residents": [], "/admins": [], "/vendors": [] };
    const track = (path: string, id: unknown) => {
        if (typeof id === "string" && path in made) made[path as keyof typeof made].push(id);
    };

    const as = (token: string) => ({ authorization: `Bearer ${token}` });
    const api = () => request(app.getHttpServer());

    // POST a body and expect 400 with this "field: message" in the list
    async function refused(path: string, body: object, message: string) {
        const res = await api().post(path).set(as(admin)).send(body);
        if (res.status !== 400) track(path, res.body?.id); // a broken rule created something → still cleaned up
        expect(res.status).toBe(400);
        expect(res.body.message).toContain(message);
    }

    // Valid bodies; each test changes one field
    const staff = (o: object = {}) => ({
        name: "E2E Qatar Staff", jobTitle: "Technician", department: "Maintenance", phone: "+974 55001234",
        email: "e2e-qatar-staff@ims.qa", idType: null, idNumber: null, skills: [], buildingIds: [], ...o,
    });
    const resident = (o: object = {}) => ({
        unitId, type: "owner", name: "E2E Qatar Resident", email: "e2e-qatar-resident@ims.qa", phone: "+974 55001234",
        idType: null, idNumber: null, tags: [], appMember: false, ...o,
    });
    const adminBody = (o: object = {}) => ({
        name: "E2E Qatar Admin", email: "e2e-qatar-admin@ims.qa", phone: "+974 55001234", idType: null, idNumber: null,
        roleId, buildingIds: [], tags: [], ...o,
    });
    const vendor = (o: object = {}) => ({ name: "E2E Qatar Vendor", phone: "+974 44001234", serviceIds: [], ...o });

    beforeAll(async () => {
        const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
        app = moduleRef.createNestApplication();
        await app.init();
        prisma = app.get(PrismaService);

        admin = (await api().post("/auth/login").send({ email: "admin@ims.qa", password: "Admin@123" }).expect(200)).body.accessToken;
        companyId = (await prisma.company.findUniqueOrThrow({ where: { code: "TNT-0001" }, select: { id: true } })).id;
        unitId = (await prisma.unit.findFirstOrThrow({ where: { companyId, category: "UNIT", residents: { none: {} } }, select: { id: true } })).id;
        roleId = (await prisma.role.findFirstOrThrow({ where: { companyId, name: "Auditor" }, select: { id: true } })).id;
    });

    afterAll(async () => {
        // ONLY the records this test made, by id (never by name — other e2e files use the same database)
        await prisma.staff.deleteMany({ where: { id: { in: made["/staff"] } } });
        await removeCards(prisma, made["/residents"]);
        await prisma.resident.deleteMany({ where: { id: { in: made["/residents"] } } });
        await prisma.user.deleteMany({ where: { id: { in: made["/admins"] } } });
        await prisma.vendor.deleteMany({ where: { id: { in: made["/vendors"] } } });
        await app.close();
    });

    it("staff: +974 = 8 digits, country code required, QID = 11 digits, ID type + number together", async () => {
        await refused("/staff", staff({ phone: "+974 5512345" }), "phone: Qatar numbers have 8 digits");
        await refused("/staff", staff({ phone: "55123456" }), "phone: Write the phone as +974 55123456 (country code, space, 7 to 12 digits)");
        await refused("/staff", staff({ idType: "QID", idNumber: "123" }), "idNumber: QID must be 11 digits");
        await refused("/staff", staff({ idType: "Passport", idNumber: null }), "idNumber: Enter the ID number");
        await refused("/staff", staff({ idType: null, idNumber: "N1234567" }), "idType: Select the ID type");
        const unknown = await api().post("/staff").set(as(admin)).send(staff({ idType: "Visa", idNumber: "1" })).expect(400);
        expect(unknown.body.message[0]).toMatch(/^idType: Use one of: QID, Passport/);
        expect(await prisma.staff.count({ where: { companyId, email: { startsWith: "e2e-qatar" } } })).toBe(0);
    });

    it("staff: any other valid country code is accepted (no 8-digit rule outside +974)", async () => {
        const res = await api().post("/staff").set(as(admin)).send(staff({ phone: "+1 2025550123" })).expect(201);
        track("/staff", res.body.id);
        expect(res.body.phone).toBe("+1 2025550123");
    });

    it("residents: the same rules", async () => {
        await refused("/residents", resident({ phone: "+974 551234567" }), "phone: Qatar numbers have 8 digits");
        await refused("/residents", resident({ idType: "QID", idNumber: "2841234567" }), "idNumber: QID must be 11 digits");
        await refused("/residents", resident({ idType: null, idNumber: "28412345678" }), "idType: Select the ID type");
        expect(await prisma.resident.count({ where: { companyId, email: { startsWith: "e2e-qatar" } } })).toBe(0);
    });

    it("admins: the same rules (the phone stays optional)", async () => {
        await refused("/admins", adminBody({ phone: "+974 1234" }), "phone: Qatar numbers have 8 digits");
        await refused("/admins", adminBody({ idType: "QID", idNumber: null }), "idNumber: Enter the ID number");
        expect(await prisma.user.count({ where: { companyId, email: { startsWith: "e2e-qatar" } } })).toBe(0);
    });

    it("vendors: phone rule only", async () => {
        await refused("/vendors", vendor({ phone: "+974 4400123" }), "phone: Qatar numbers have 8 digits");
        await refused("/vendors", vendor({ phone: "+974 4400-1234" }), "phone: Write the phone as +974 55123456 (country code, space, 7 to 12 digits)");
        expect(await prisma.vendor.count({ where: { companyId, name: { startsWith: "E2E Qatar" } } })).toBe(0);
    });
});
