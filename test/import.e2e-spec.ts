/**
 * File: test/import.e2e-spec.ts
 * Purpose: End-to-end tests of bulk import against the SEEDED dev database (run `npx prisma db seed` first;
 *          Docker + .env needed). Everything the test creates is removed at the end BY ID / by the codes its own
 *          commits returned — never by a name pattern (other e2e files use the same database).
 *          Covers: savepoints (a failed row — even a database error — leaves nothing behind and the next row
 *          still works), template download (dropdown lists from the company), preview of good + bad rows
 *          (counts, column errors, duplicates in the file, nothing saved), "all" refused while errors,
 *          commit valid-only → records exist with real codes, commit again → 409, units creating a new level,
 *          residents in file order (owner before member), parts with opening stock (RECEIVE "Opening stock"),
 *          not an .xlsx / too many rows → 400, over 5 MB → 413, technician without staff.create → 403.
 *          Run: npm run test:e2e
 */
import "dotenv/config";
import { Test } from "@nestjs/testing";
import { BadRequestException, type INestApplication } from "@nestjs/common";
import ExcelJS from "exceljs";
import request from "supertest";
import type { App } from "supertest/types.js";
import { AppModule } from "../src/app.module.js";
import { DataScopeService } from "../src/auth/data-scope.js";
import { rehearseRows } from "../src/import/import-engine.js";
import type { Importer } from "../src/import/import.types.js";
import { PrismaService } from "../src/prisma/prisma.service.js";

describe("Bulk import (e2e)", () => {
    let app: INestApplication<App>;
    let prisma: PrismaService;
    let admin: string; // tokens
    let rajesh: string;
    let adminUserId: string;
    let companyId: string;
    let buildingId: string; // BLD-001 Pearl Tower
    const NEW_LEVEL = "40"; // not in the seeded Pearl Tower (12 floors + roof)

    // What THIS test made, cleaned up by id / its own codes — never by a name pattern: other e2e files use the same
    // database (e.g. the parts test's "E2E filter" part, whose receipts its vendor guard needs)
    const made = { jobs: [] as string[], staffCodes: [] as string[], partCodes: [] as string[], unitNumbers: [] as string[], level: false };

    const as = (token: string) => ({ authorization: `Bearer ${token}` });
    const api = () => request(app.getHttpServer());

    async function login(email: string, password: string) {
        const res = await api().post("/auth/login").send({ email, password }).expect(200);
        return res.body.accessToken as string;
    }

    // Downloads an entity's template and fills its Data sheet from row 3 (the example row 2 stays → ignored)
    async function filledTemplate(entity: string, rows: Record<string, string>[]) {
        const res = await api().get(`/import/${entity}/template`).set(as(admin)).buffer(true).parse(binary).expect(200);
        const wb = new ExcelJS.Workbook();
        await wb.xlsx.load(res.body as ExcelJS.Buffer);
        const sheet = wb.getWorksheet("Data")!;
        const headers = (sheet.getRow(1).values as string[]).slice(1).map((h) => h.replace(" *", ""));
        rows.forEach((row) => sheet.addRow(headers.map((h) => row[h] ?? "")));
        return Buffer.from(await wb.xlsx.writeBuffer());
    }

    // supertest: keep the response as bytes (the response is a stream at run time)
    const binary: Parameters<request.Test["parse"]>[0] = (res, done: (err: Error | null, body: Buffer) => void) => {
        const stream = res as unknown as NodeJS.ReadableStream;
        const chunks: Buffer[] = [];
        stream.on("data", (c: Buffer) => chunks.push(c));
        stream.on("end", () => done(null, Buffer.concat(chunks)));
    };

    // POST …/preview expecting this status; the job id is recorded whenever a job was made (for the clean-up)
    async function preview(status: number, entity: string, file: Buffer, name = `e2e-import-${entity}.xlsx`) {
        const res = await api().post(`/import/${entity}/preview`).set(as(admin)).attach("file", file, name);
        if (typeof res.body?.id === "string") made.jobs.push(res.body.id);
        expect(res.status).toBe(status);
        return res;
    }

    beforeAll(async () => {
        const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
        app = moduleRef.createNestApplication();
        await app.init();
        prisma = app.get(PrismaService);

        admin = await login("admin@ims.qa", "Admin@123");
        rajesh = await login("rajesh.kumar@ims.qa", "Tech@1234");
        adminUserId = (await prisma.user.findFirstOrThrow({ where: { email: "admin@ims.qa" }, select: { id: true } })).id;
        const company = await prisma.company.findUniqueOrThrow({ where: { code: "TNT-0001" }, select: { id: true } });
        companyId = company.id;
        buildingId = (await prisma.building.findFirstOrThrow({ where: { companyId, code: "BLD-001" }, select: { id: true } })).id;
    });

    afterAll(async () => {
        // ONLY this test's records (codes from its own commits). Parts: movements first (NoAction), stock cascades
        const parts = await prisma.part.findMany({ where: { companyId, partCode: { in: made.partCodes } }, select: { id: true } });
        await prisma.partMovement.deleteMany({ where: { partId: { in: parts.map((p) => p.id) } } });
        await prisma.part.deleteMany({ where: { id: { in: parts.map((p) => p.id) } } });
        await prisma.staff.deleteMany({ where: { companyId, employeeId: { in: made.staffCodes } } });
        // Residents live only on this test's units (the import refused the seeded one) → remove them with the units
        const units = await prisma.unit.findMany({ where: { buildingId, number: { in: made.unitNumbers } }, select: { id: true } });
        await prisma.resident.deleteMany({ where: { unitId: { in: units.map((u) => u.id) } } });
        await prisma.unit.deleteMany({ where: { id: { in: units.map((u) => u.id) } } });
        if (made.level) await prisma.level.deleteMany({ where: { buildingId, code: NEW_LEVEL } });
        // Categories exist only inside the rolled-back savepoint test (safety net; "E2E-SP" codes are this file's own)
        await prisma.category.deleteMany({ where: { companyId, code: { startsWith: "E2E-SP" } } });
        await prisma.importJob.deleteMany({ where: { id: { in: made.jobs } } });
        await app.close();
    });

    it("savepoints: a failed row leaves nothing behind and the next row still works", async () => {
        const actor = await app.get(DataScopeService).actor(adminUserId);
        // A test importer: each row adds a category; row "BAD" then breaks a unique index (a real database error,
        // which aborts the whole PostgreSQL transaction unless the savepoint is rolled back)
        const importer: Importer<string> = {
            key: "units",
            label: "Savepoint test",
            permission: "*",
            columns: [{ key: "code", header: "Code", required: true, example: "", help: "" }],
            lists: async () => ({}),
            parse: async (cells) => ({ ok: true, dto: cells.code }),
            create: async (code, ctx) => {
                await ctx.tx.category.create({ data: { companyId, type: "PART", code, name: code, color: "teal" } });
                if (code.endsWith("BAD")) await ctx.tx.category.create({ data: { companyId, type: "PART", code: "E2E-SP-1", name: "Duplicate", color: "teal" } });
                if (code.endsWith("RULE")) throw new BadRequestException("Rule broken");
                return code;
            },
        };
        const rows = ["E2E-SP-1", "E2E-SP-BAD", "E2E-SP-RULE", "E2E-SP-2"].map((code, i) => ({ row: i + 2, cells: { code } }));

        let inside: string[] = [];
        await prisma
            .$transaction(async (tx) => {
                const outcomes = await rehearseRows(importer, rows, { companyCode: "TNT-0001", companyId, actor, tx });
                expect(outcomes.map((o) => o.issues.length)).toEqual([0, 1, 1, 0]);
                expect(outcomes[2].issues[0].message).toBe("Rule broken");
                inside = (await tx.category.findMany({ where: { companyId, code: { startsWith: "E2E-SP" } }, select: { code: true } })).map((c) => c.code).sort();
                throw new Error("roll back");
            })
            .catch((e: Error) => expect(e.message).toBe("roll back"));

        // Inside: only the good rows (the failed rows' inserts were undone); outside: nothing at all
        expect(inside).toEqual(["E2E-SP-1", "E2E-SP-2"]);
        expect(await prisma.category.count({ where: { companyId, code: { startsWith: "E2E-SP" } } })).toBe(0);
    });

    it("template: Data / Lists / Instructions with the company's codes", async () => {
        const res = await api().get("/import/units/template").set(as(admin)).buffer(true).parse(binary).expect(200);
        expect(res.headers["content-type"]).toContain("spreadsheetml");
        const wb = new ExcelJS.Workbook();
        await wb.xlsx.load(res.body as ExcelJS.Buffer);
        expect(wb.worksheets.map((w) => w.name)).toEqual(["Data", "Lists", "Instructions"]);
        expect(wb.getWorksheet("Data")!.getRow(1).getCell(1).value).toBe("Building code *");
        const listed = (wb.getWorksheet("Lists")!.getColumn(1).values as string[]).filter(Boolean);
        expect(listed).toEqual(expect.arrayContaining(["BLD-001", "BLD-004"]));
    });

    it("staff: preview good + bad rows (nothing saved), commit valid-only, commit again 409", async () => {
        const file = await filledTemplate("staff", [
            { Name: "E2E Import One", "Job title": "Technician", Department: "Maintenance", Phone: "55001001", Email: "e2e-import-1@ims.qa", Skills: "HVAC, electrical", "Building codes": "BLD-001" },
            { Name: "E2E Import Two", "Job title": "Technician", Department: "Maintenance", Phone: "+974 55001002", Email: "e2e-import-2@ims.qa" },
            { Name: "E2E Bad Phone", "Job title": "Technician", Department: "Maintenance", Phone: "+974 1234", Email: "e2e-import-3@ims.qa" },
            { Name: "E2E Same Email", "Job title": "Technician", Department: "Maintenance", Phone: "55001004", Email: "E2E-IMPORT-1@ims.qa" },
            { Name: "E2E Bad Skill", "Job title": "Technician", Department: "Maintenance", Phone: "55001005", Skills: "Welding", "Building codes": "BLD-999" },
            { Name: "", "Job title": "Technician", Department: "Maintenance", Phone: "55001006" },
        ]);

        const job = (await preview(201, "staff", file)).body;
        expect(job).toMatchObject({ status: "PREVIEW", totalRows: 6, validRows: 2, errorRows: 4 });
        const issues = (row: number) => job.rows.find((r: { row: number }) => r.row === row).issues;
        expect(issues(5)).toEqual([{ column: "phone", message: "Qatar numbers have 8 digits" }]);
        expect(issues(6)).toEqual([{ column: "email", message: "Same email as row 3" }]);
        expect(issues(7).map((i: { column: string }) => i.column)).toEqual(["skills", "buildingCodes"]);
        expect(issues(8)).toEqual([{ column: "name", message: "Required" }]);
        expect(await prisma.staff.count({ where: { companyId, email: { startsWith: "e2e-import" } } })).toBe(0);

        // "Import all" is refused while rows have errors
        await api().post(`/import/jobs/${job.id}/commit`).set(as(admin)).send({ mode: "all" }).expect(400);

        const done = (await api().post(`/import/jobs/${job.id}/commit`).set(as(admin)).send({ mode: "valid-only" }).expect(200)).body;
        expect(done).toMatchObject({ status: "IMPORTED", createdCount: 2, skippedCount: 4, rows: [] });
        expect(done.createdCodes).toHaveLength(2);
        made.staffCodes.push(...done.createdCodes);
        expect(done.createdCodes[0]).toMatch(/^EMP-\d{4}$/);

        const one = await prisma.staff.findFirstOrThrow({ where: { companyId, email: "e2e-import-1@ims.qa" }, include: { buildings: { select: { code: true } } } });
        expect(one).toMatchObject({ phone: "+974 55001001", skills: ["HVAC", "Electrical"], employeeId: done.createdCodes[0] });
        expect(one.buildings.map((b) => b.code)).toEqual(["BLD-001"]);

        // Twice → 409; the stored rows are gone
        await api().post(`/import/jobs/${job.id}/commit`).set(as(admin)).send({ mode: "valid-only" }).expect(409);
        expect((await prisma.importJob.findUniqueOrThrow({ where: { id: job.id } })).rows).toBeNull();

        // History lists it
        const history = (await api().get("/import/jobs").set(as(admin)).expect(200)).body;
        expect(history[0]).toMatchObject({ id: job.id, entity: "staff", status: "IMPORTED", createdCount: 2 });
    });

    it("units: a new level is made only on import; a failed row doesn't keep its level", async () => {
        const file = await filledTemplate("units", [
            // Fails AFTER its new level was made in the rehearsal (U-0301 exists) → the level must be undone too
            { "Building code": "BLD-001", "Level code": NEW_LEVEL, "Unit number": "U-0301", Category: "Unit", Type: "Apartment" },
            { "Building code": "BLD-001", "Level code": NEW_LEVEL, "Level name": "E2E Level", "Unit number": "E2E-4001", Category: "Unit", Type: "Office", "Area (m²)": "80" },
            { "Building code": "bld-001", "Level code": NEW_LEVEL, "Unit number": "E2E-4002", Category: "Common Area", Type: "Plant Room" },
            { "Building code": "BLD-001", "Level code": NEW_LEVEL, "Unit number": "e2e-4001", Category: "Unit", Type: "Apartment" },
        ]);
        const job = (await preview(201, "units", file)).body;
        expect(job).toMatchObject({ validRows: 2, errorRows: 2 });
        expect(job.rows[0].issues[0].message).toMatch(/already used: U-0301/);
        expect(job.rows[3].issues[0].message).toBe("Same building and unit number as row 4");
        expect(await prisma.level.count({ where: { buildingId, code: NEW_LEVEL } })).toBe(0);

        const done = (await api().post(`/import/jobs/${job.id}/commit`).set(as(admin)).send({ mode: "valid-only" }).expect(200)).body;
        made.level = true; // the commit made level NEW_LEVEL
        made.unitNumbers.push(...done.createdCodes.map((c: string) => c.split(" ")[1]));
        expect(done.createdCodes).toEqual(["BLD-001 E2E-4001", "BLD-001 E2E-4002"]);
        const level = await prisma.level.findFirstOrThrow({ where: { buildingId, code: NEW_LEVEL }, include: { units: { orderBy: { number: "asc" } } } });
        expect(level).toMatchObject({ name: "E2E Level", sortOrder: 40 });
        expect(level.units.map((u) => [u.number, u.category, u.type])).toEqual([
            ["E2E-4001", "UNIT", "office"],
            ["E2E-4002", "AREA", "plant-room"],
        ]);
    });

    it("residents: rows in file order (an owner earlier counts for a member later)", async () => {
        // Two empty units made by the previous test's level? No — use the new E2E unit (office) and a seeded empty unit
        const empty = await prisma.unit.findFirstOrThrow({ where: { buildingId, category: "UNIT", residents: { none: {} }, number: { not: { startsWith: "E2E-" } } }, select: { number: true } });
        const file = await filledTemplate("residents", [
            { "Building code": "BLD-001", "Unit number": "E2E-4001", Type: "Unit Owner", Name: "E2E Owner", Phone: "55002001" },
            { "Building code": "BLD-001", "Unit number": "E2E-4001", Type: "Unit Member", Name: "E2E Member", Phone: "55002002", "App member": "Yes" },
            { "Building code": "BLD-001", "Unit number": empty.number, Type: "Unit Member", Name: "E2E Lonely Member", Phone: "55002003" },
            { "Building code": "BLD-001", "Unit number": "E2E-4002", Type: "Unit Owner", Name: "E2E Area Owner", Phone: "55002004" },
            { "Building code": "BLD-001", "Unit number": "E2E-4001", Type: "Unit Owner", Name: "E2E Second Owner", Phone: "55002005", "Lease start": "2026-01-01" },
        ]);
        const job = (await preview(201, "residents", file)).body;
        expect(job).toMatchObject({ validRows: 2, errorRows: 3 });
        expect(job.rows[2].issues[0].message).toBe(`Add an active Unit Owner to ${empty.number} first`);
        expect(job.rows[3].issues[0].message).toMatch(/common area/);
        const lease = job.rows[4].issues.map((i: { message: string }) => i.message);
        expect(lease).toEqual(["Lease dates are only for tenants"]); // checked before the "second owner" rule

        await api().post(`/import/jobs/${job.id}/commit`).set(as(admin)).send({ mode: "valid-only" }).expect(200);
        const unit = await prisma.unit.findFirstOrThrow({ where: { buildingId, number: "E2E-4001" }, include: { residents: { orderBy: { name: "asc" } } } });
        expect(unit.occupied).toBe(true);
        expect(unit.residents.map((r) => [r.name, r.type, r.appMember])).toEqual([
            ["E2E Member", "member", true],
            ["E2E Owner", "owner", false],
        ]);
    });

    it("parts: opening stock = a RECEIVE 'Opening stock' at the unit cost", async () => {
        const category = await prisma.category.findFirstOrThrow({ where: { companyId, type: "PART" }, select: { code: true } });
        const file = await filledTemplate("parts", [
            { Name: "E2E Import Part", "Category code": category.code, Unit: "Pcs", "Unit cost (QAR)": "12.5", "Reorder level": "2", "Opening stock store": "Main Store", "Opening stock quantity": "6" },
            { Name: "E2E Half Pcs", "Category code": category.code, Unit: "Pcs", "Unit cost (QAR)": "3", "Opening stock store": "Main Store", "Opening stock quantity": "1.5" },
            { Name: "E2E No Store", "Category code": category.code, Unit: "Kg", "Unit cost (QAR)": "3", "Opening stock quantity": "4" },
        ]);
        const job = (await preview(201, "parts", file)).body;
        expect(job).toMatchObject({ validRows: 1, errorRows: 2 });
        expect(job.rows[1].issues[0].message).toMatch(/whole numbers/);
        expect(job.rows[2].issues).toEqual([{ column: "openingStore", message: "Enter the store for the opening stock" }]);

        const done = (await api().post(`/import/jobs/${job.id}/commit`).set(as(admin)).send({ mode: "valid-only" }).expect(200)).body;
        made.partCodes.push(...done.createdCodes);
        const part = await prisma.part.findFirstOrThrow({ where: { companyId, partCode: done.createdCodes[0] }, include: { stock: true, movements: true } });
        expect(Number(part.stock[0].quantity)).toBe(6);
        expect(part.movements[0]).toMatchObject({ type: "RECEIVE", reference: "Opening stock" });
        expect(Number(part.movements[0].unitCost)).toBe(12.5);
    });

    it("refuses files that aren't .xlsx (400), too many rows (400), over 5 MB (413)", async () => {
        await preview(400, "staff", Buffer.from("Name,Phone\nA,55001001"), "e2e-import-fake.xlsx");

        const wb = new ExcelJS.Workbook();
        const sheet = wb.addWorksheet("Data");
        sheet.addRow(["Name", "Job title", "Department", "Phone"]);
        for (let i = 0; i < 2001; i++) sheet.addRow([`E2E Person ${i}`, "Tech", "Ops", "55001001"]);
        const res = await preview(400, "staff", Buffer.from(await wb.xlsx.writeBuffer()), "e2e-import-big.xlsx");
        expect(res.body.message).toMatch(/more than 2,000 rows/);

        await preview(413, "staff", Buffer.alloc(5 * 1024 * 1024 + 10, 1), "e2e-import-huge.xlsx");
    });

    it("needs the entity's create permission (technician → 403)", async () => {
        await api().get("/import/staff/template").set(as(rajesh)).expect(403);
        await api().post("/import/staff/preview").set(as(rajesh)).attach("file", Buffer.from("x"), "e2e-import-x.xlsx").expect(403);
        expect((await api().get("/import/entities").set(as(rajesh)).expect(200)).body).toEqual([]);
    });
});
