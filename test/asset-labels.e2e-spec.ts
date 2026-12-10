/**
 * File: test/asset-labels.e2e-spec.ts
 * Purpose: End-to-end tests of Step 30 (asset QR labels) against the SEEDED dev database
 *          (run `npx prisma db seed` first; Docker + .env needed).
 *          Creates a temporary company "E2E QR" (maintenance on, one building, one asset AST-00001, one Full Access
 *          login) and a temporary IMS admin limited to BLD-002 (scope "assigned"); both are removed at the end.
 *          Never changes IMS's or TNT-0002's data or modules.
 *          Covers: GET /assets/by-code/:code (own company → its own asset, lower-case works, junk / unknown → 404,
 *          another company's code → 404, the same code in two companies → each its own asset, "assigned" outside
 *          its buildings → 404, technician → 200), GET /assets/labels (order, skipped count, > 200 → 400,
 *          resident → 403), GET /assets/:id/costs (admin → numbers, technician → null).
 *          The safe "next" redirect after login is a front-end rule → `npm test` in iprotek-platform (lib/safe-next).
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

const E2E_COMPANY = "TNT-E2E-QR";

describe("Asset QR labels (e2e)", () => {
    let app: INestApplication<App>;
    let prisma: PrismaService;
    let admin: string; // tokens
    let tech: string;
    let resident: string;
    let assignedAdmin: string; // IMS, only BLD-002
    let otherAdmin: string; // the temporary company
    let imsAsset1: { id: string; assetCode: string }; // AST-00001 of IMS
    let bld1Asset: { id: string; assetCode: string }; // an IMS asset in BLD-001
    let imsOnlyCode: string; // a code that exists in IMS but not in the temporary company
    let otherAssetId: string;
    const temp = { companyId: "", roleId: "", userId: "" };

    const api = () => request(app.getHttpServer());
    const as = (token: string) => ({ authorization: `Bearer ${token}` });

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
        tech = await login("rajesh.kumar@ims.qa", "Tech@1234");
        const residentLogin = await prisma.user.findFirstOrThrow({ where: { company: { code: "TNT-0001" }, resident: { isNot: null } }, select: { email: true } });
        resident = await login(residentLogin.email, "Resident@123");

        const ims = { company: { code: "TNT-0001" } };
        const imsId = (await prisma.company.findUniqueOrThrow({ where: { code: "TNT-0001" }, select: { id: true } })).id;
        const bld1 = (await prisma.building.findFirstOrThrow({ where: { ...ims, code: "BLD-001" }, select: { id: true } })).id;
        const bld2 = (await prisma.building.findFirstOrThrow({ where: { ...ims, code: "BLD-002" }, select: { id: true } })).id;
        imsAsset1 = await prisma.asset.findFirstOrThrow({ where: { ...ims, assetCode: "AST-00001" }, select: { id: true, assetCode: true } });
        bld1Asset = await prisma.asset.findFirstOrThrow({ where: { ...ims, buildingId: bld1 }, orderBy: { assetCode: "asc" }, select: { id: true, assetCode: true } });
        imsOnlyCode = (await prisma.asset.findFirstOrThrow({ where: { ...ims, assetCode: { not: "AST-00001" } }, orderBy: { assetCode: "desc" }, select: { assetCode: true } })).assetCode;

        // Temporary IMS admin limited to BLD-002
        temp.roleId = (await prisma.role.create({ data: { companyId: imsId, name: "E2E Assigned QR", scope: "assigned", permissions: ["assets.view"] } })).id;
        temp.userId = (
            await prisma.user.create({
                data: { companyId: imsId, roleId: temp.roleId, email: "e2e.assigned.qr@ims.qa", name: "E2E Assigned QR", passwordHash: await hash("Assigned@123", 10), status: "ACTIVE", buildings: { connect: [{ id: bld2 }] } },
            })
        ).id;
        assignedAdmin = await login("e2e.assigned.qr@ims.qa", "Assigned@123");

        // Temporary second company WITH maintenance and its own AST-00001
        const company = await prisma.company.create({ data: { code: E2E_COMPANY, name: "E2E QR", modules: { create: { module: "maintenance", enabled: true } } } });
        temp.companyId = company.id;
        const role = await prisma.role.create({ data: { companyId: company.id, name: "Full Access", scope: "all", permissions: ["*"] } });
        await prisma.user.create({ data: { companyId: company.id, roleId: role.id, email: "e2e.qr.admin@example.com", name: "E2E QR Admin", passwordHash: await hash("Other@1234", 10), status: "ACTIVE" } });
        const building = await prisma.building.create({ data: { companyId: company.id, code: "BLD-001", name: "E2E Tower", type: "residential" } });
        const category = await prisma.category.create({ data: { companyId: company.id, type: "ASSET", name: "E2E Pumps", code: "PMP" } });
        otherAssetId = (await prisma.asset.create({ data: { companyId: company.id, assetCode: "AST-00001", name: "E2E Pump", categoryId: category.id, buildingId: building.id } })).id;
        otherAdmin = await login("e2e.qr.admin@example.com", "Other@1234");
    });

    afterAll(async () => {
        // Temporary company: its asset first (NoAction relations), then the company (cascade: roles, users, modules…)
        if (temp.companyId) {
            await prisma.asset.deleteMany({ where: { companyId: temp.companyId } });
            await prisma.auditLog.deleteMany({ where: { companyId: temp.companyId } });
            await prisma.company.delete({ where: { id: temp.companyId } });
        }
        await prisma.user.deleteMany({ where: { id: temp.userId } });
        await prisma.role.deleteMany({ where: { id: temp.roleId } });
        await app.close();
    });

    it("by-code: own company → its asset; lower-case works; unknown / junk → 404", async () => {
        const res = await api().get(`/assets/by-code/${imsAsset1.assetCode}`).set(as(admin)).expect(200);
        expect(res.body).toEqual({ id: imsAsset1.id });
        await api().get(`/assets/by-code/${imsAsset1.assetCode.toLowerCase()}`).set(as(admin)).expect(200);
        await api().get("/assets/by-code/AST-99999").set(as(admin)).expect(404);
        await api().get("/assets/by-code/not-a-code").set(as(admin)).expect(404);
        await api().get(`/assets/by-code/${encodeURIComponent("//evil.com")}`).set(as(admin)).expect(404);
    });

    it("by-code: another company's code → 404; the same code in two companies → each its own asset", async () => {
        // IMS has it, the temporary company doesn't → 404 (nothing tells it exists elsewhere)
        const other = await api().get(`/assets/by-code/${imsOnlyCode}`).set(as(otherAdmin)).expect(404);
        expect(other.body.message).toBe("Asset not found");
        // AST-00001 exists in both → each company gets its own record
        const mine = await api().get("/assets/by-code/AST-00001").set(as(otherAdmin)).expect(200);
        expect(mine.body).toEqual({ id: otherAssetId });
        const ims = await api().get("/assets/by-code/AST-00001").set(as(admin)).expect(200);
        expect(ims.body.id).not.toBe(otherAssetId);
    });

    it("by-code: data scope — 'assigned' outside its buildings → 404, technician (own) → 200, resident → 403", async () => {
        await api().get(`/assets/by-code/${bld1Asset.assetCode}`).set(as(assignedAdmin)).expect(404);
        await api().get(`/assets/by-code/${bld1Asset.assetCode}`).set(as(tech)).expect(200);
        await api().get(`/assets/by-code/${bld1Asset.assetCode}`).set(as(resident)).expect(403); // no assets.view
    });

    it("labels: order kept, codes outside the scope skipped (count only), > 200 → 400, resident → 403", async () => {
        const codes = [bld1Asset.assetCode, imsAsset1.assetCode, "AST-99999"];
        const res = await api().get("/assets/labels").query({ codes: codes.join(",") }).set(as(admin)).expect(200);
        expect(res.body.labels.map((l: { assetCode: string }) => l.assetCode)).toEqual([...new Set(codes.slice(0, 2))]);
        expect(res.body.skipped).toBe(1);
        expect(JSON.stringify(res.body)).not.toContain("AST-99999");
        expect(res.body.labels[0]).not.toHaveProperty("purchaseCost"); // no cost on labels

        // The assigned admin doesn't see BLD-001 assets → skipped
        const scoped = await api().get("/assets/labels").query({ codes: bld1Asset.assetCode }).set(as(assignedAdmin)).expect(200);
        expect(scoped.body).toEqual({ labels: [], skipped: 1 });

        const many = Array.from({ length: 201 }, (_, i) => `AST-${String(i + 1).padStart(5, "0")}`).join(",");
        await api().get("/assets/labels").query({ codes: many }).set(as(admin)).expect(400);
        await api().get("/assets/labels").set(as(admin)).expect(400);
        await api().get("/assets/labels").query({ codes: imsAsset1.assetCode }).set(as(resident)).expect(403);
    });

    it("costs: admin gets the numbers, technician (own) gets null, another company's asset → 404", async () => {
        const res = await api().get(`/assets/${imsAsset1.id}/costs`).set(as(admin)).expect(200);
        expect(res.body.costs).toMatchObject({ laborCost: expect.any(Number), partsCost: expect.any(Number), maintenanceCost: expect.any(Number), workOrders: expect.any(Number) });
        expect(res.body.costs.maintenanceCost).toBeCloseTo(res.body.costs.laborCost + res.body.costs.partsCost, 2);
        const techRes = await api().get(`/assets/${imsAsset1.id}/costs`).set(as(tech)).expect(200);
        expect(techRes.body).toEqual({ costs: null });
        await api().get(`/assets/${otherAssetId}/costs`).set(as(admin)).expect(404);
    });
});
