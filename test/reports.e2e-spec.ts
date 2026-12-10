/**
 * File: test/reports.e2e-spec.ts
 * Purpose: End-to-end tests of the Maintenance reports against the SEEDED dev database (run `npx prisma db seed` first).
 *          Covers: all 6 reports answer with KPIs / bars / tables, the work-order total matches the database for the
 *          same period, filter rules (end before start, more than 366 days, unknown report or status → 400),
 *          permissions (technician without reports.view → 403, export needs reports.export), the module (TNT-0002 has no
 *          Asset & Maintenance → 403), and the Excel export (an .xlsx + an EXPORT audit row, removed at the end).
 *          Run: npm run test:e2e
 */
import "dotenv/config";
import { Test } from "@nestjs/testing";
import type { INestApplication } from "@nestjs/common";
import request from "supertest";
import type { App } from "supertest/types.js";
import { AppModule } from "../src/app.module.js";
import { zonedDayRange } from "../src/common/time-zone.js";
import { PrismaService } from "../src/prisma/prisma.service.js";

describe("Reports (e2e)", () => {
    let app: INestApplication<App>;
    let prisma: PrismaService;
    let admin: string; // tokens
    let tech: string;
    let demo: string;
    let imsId: string;
    const startedAt = new Date();
    const exportRows: string[] = []; // EXPORT audit rows written by this test

    // The last 365 days, as the company sees them (Qatar)
    const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Qatar" }).format(new Date());
    const yearAgo = new Date(`${today}T00:00:00Z`);
    yearAgo.setUTCDate(yearAgo.getUTCDate() - 364);
    const range = { from: yearAgo.toISOString().slice(0, 10), to: today };

    const as = (token: string) => ({ authorization: `Bearer ${token}` });
    const api = () => request(app.getHttpServer());
    const login = async (email: string, password: string) => (await api().post("/auth/login").send({ email, password }).expect(200)).body.accessToken as string;

    beforeAll(async () => {
        const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
        app = moduleRef.createNestApplication();
        await app.init();
        prisma = app.get(PrismaService);
        admin = await login("admin@ims.qa", "Admin@123");
        tech = await login("rajesh.kumar@ims.qa", "Tech@1234");
        demo = await login("admin@demo.qa", "Admin@123");
        imsId = (await prisma.company.findUniqueOrThrow({ where: { code: "TNT-0001" }, select: { id: true } })).id;
    });

    afterAll(async () => {
        // Only this test's EXPORT row (never by time — other e2e files use the same database)
        await prisma.auditLog.deleteMany({ where: { id: { in: exportRows } } });
        await app.close();
    });

    it("answers all 6 reports with KPIs, bars and tables", async () => {
        for (const key of ["work-orders", "technicians", "ppm", "assets", "parts", "work-requests"]) {
            const res = await api().get(`/reports/${key}`).query(range).set(as(admin)).expect(200);
            expect(res.body).toMatchObject({ key, timeZone: "Asia/Qatar" });
            expect(res.body.kpis.length).toBeGreaterThan(0);
            expect(Array.isArray(res.body.bars)).toBe(true);
            expect(res.body.tables.length).toBeGreaterThan(0);
        }
    });

    it("counts the same work orders as the database for the period", async () => {
        const res = await api().get("/reports/work-orders").query(range).set(as(admin)).expect(200);
        const expected = await prisma.workOrder.count({ where: { companyId: imsId, createdAt: zonedDayRange(range.from, range.to, "Asia/Qatar") } });
        expect(res.body.kpis[0]).toMatchObject({ label: "Work orders", value: expected });
        const byStatus = res.body.bars.find((b: { title: string }) => b.title === "By status");
        expect(byStatus.items.reduce((s: number, i: { value: number }) => s + i.value, 0)).toBe(expected);
    });

    it("lists the seeded low / out-of-stock parts", async () => {
        const res = await api().get("/reports/parts").query(range).set(as(admin)).expect(200);
        const low = res.body.tables.find((t: { title: string }) => t.title.startsWith("Low stock"));
        expect(low.rows.length).toBeGreaterThan(0);
        expect(low.rows.every((r: { stock: string }) => r.stock === "Low stock" || r.stock === "Out of stock")).toBe(true);
    });

    it("checks the filters", async () => {
        await api().get("/reports/work-orders").query({ from: "2026-12-09", to: "2026-12-01" }).set(as(admin)).expect(400);
        await api().get("/reports/work-orders").query({ from: "2025-01-01", to: "2026-12-31" }).set(as(admin)).expect(400); // > 366 days
        await api().get("/reports/work-orders").set(as(admin)).expect(400); // dates required
        await api().get("/reports/unknown").query(range).set(as(admin)).expect(400);
        await api().get("/reports/work-orders").query({ ...range, status: "CONVERTED" }).set(as(admin)).expect(400);
        await api().get("/reports/work-requests").query({ ...range, status: "CONVERTED" }).set(as(admin)).expect(200);
    });

    it("needs reports.view and the Asset & Maintenance module", async () => {
        await api().get("/reports/work-orders").query(range).set(as(tech)).expect(403); // Technician role: no reports.view
        await api().get("/reports/form-options").set(as(tech)).expect(403);
        const res = await api().get("/reports/work-orders").query(range).set(as(demo)).expect(403); // TNT-0002: no maintenance
        expect(res.body.message).toMatch(/subscription/);
    });

    it("exports Excel and logs the export", async () => {
        const res = await api().get("/reports/ppm/export").query(range).set(as(admin)).expect(200);
        expect(res.headers["content-type"]).toContain("spreadsheetml");
        const row = await prisma.auditLog.findFirst({ where: { companyId: imsId, action: "EXPORT", entityType: "report", entityCode: "ppm", createdAt: { gte: startedAt } }, orderBy: { createdAt: "desc" } });
        if (row) exportRows.push(row.id);
        expect(row?.summary).toMatch(/^Exported the PPM Compliance report/);
        await api().get("/reports/ppm/export").query(range).set(as(tech)).expect(403);
    });

    it("gives the filter lists", async () => {
        const res = await api().get("/reports/form-options").set(as(admin)).expect(200);
        expect(res.body.buildings.length).toBeGreaterThan(0);
        expect(res.body.technicians.length).toBeGreaterThan(0);
        expect(res.body.categories.some((c: { type: string }) => c.type === "PM")).toBe(true);
    });
});
