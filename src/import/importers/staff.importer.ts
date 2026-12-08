/**
 * File: src/import/importers/staff.importer.ts
 * Purpose: Bulk import of staff (core, staff.create). Same rules as the Add Staff form, from StaffService.create
 *          + staffSchema: email unique, buildings of the company, skills from STAFF_SKILLS, QID = 11 digits.
 *          Employee IDs (EMP-0001) are generated on import. Building codes must be in the user's data scope.
 *          No logins are created (portal access stays a separate action).
 */
import { Injectable, type OnModuleInit } from "@nestjs/common";
import type { Actor } from "../../auth/data-scope.js";
import { PrismaService } from "../../prisma/prisma.service.js";
import { STAFF_SKILLS, staffSchema, type StaffDto } from "../../staff/staff.schema.js";
import { StaffService } from "../../staff/staff.service.js";
import { ImportRegistry } from "../import-registry.js";
import type { ImportColumn, ImportContext, Importer, RowCells } from "../import.types.js";
import { buildingCodes, findBuilding } from "../lookups.js";
import { ID_TYPES, RowReader, sameText, zodIssues } from "../row-helpers.js";

const COLUMNS: ImportColumn[] = [
    { key: "name", header: "Name", required: true, example: "Rajesh Kumar", help: "2 to 100 characters." },
    { key: "jobTitle", header: "Job title", required: true, example: "HVAC Technician", help: "2 to 60 characters." },
    { key: "department", header: "Department", required: true, example: "Maintenance", help: "2 to 60 characters." },
    { key: "phone", header: "Phone", required: true, example: "+974 55123456", help: "+974 and 8 digits. Without a + the number is taken as Qatar (+974).", text: true },
    { key: "email", header: "Email", example: "rajesh@example.com", help: "Optional; unique among the staff (needed later for portal access)." },
    { key: "idType", header: "ID type", example: "QID", help: ID_TYPES.join(", ") + ". Type and number go together.", list: "idTypes" },
    { key: "idNumber", header: "ID number", example: "28563412345", help: "QID = 11 digits.", text: true },
    { key: "skills", header: "Skills", example: "HVAC, Electrical", help: `Separated by commas: ${STAFF_SKILLS.join(", ")}.`, list: "skills", multi: true },
    { key: "buildingCodes", header: "Building codes", example: "BLD-001", help: 'Where they work, separated by commas (optional; see the "Lists" sheet).', list: "buildings", multi: true, text: true },
];

@Injectable()
export class StaffImporter implements Importer<StaffDto>, OnModuleInit {
    readonly key = "staff" as const;
    readonly label = "Staff";
    readonly permission = "staff.create";
    readonly columns = COLUMNS;
    readonly unique = [{ columns: ["email"], label: "email" }];

    constructor(
        private readonly prisma: PrismaService,
        private readonly registry: ImportRegistry,
        private readonly staff: StaffService,
    ) { }

    onModuleInit() {
        this.registry.register(this);
    }

    async lists(companyId: string, actor: Actor) {
        return { idTypes: [...ID_TYPES], skills: [...STAFF_SKILLS], buildings: await buildingCodes({ tx: this.prisma }, companyId, actor) };
    }

    async parse(cells: RowCells, ctx: ImportContext) {
        const r = new RowReader(cells);
        const id = r.idFields("idType", "idNumber");

        // Skills: the fixed list, any case
        const skills: StaffDto["skills"] = [];
        for (const text of r.list("skills")) {
            const skill = STAFF_SKILLS.find((s) => sameText(s, text));
            if (skill) skills.push(skill);
            else r.add("skills", `Unknown skill "${text}" — use: ${STAFF_SKILLS.join(", ")}`);
        }

        // Buildings by code, inside the user's scope
        const buildingIds: string[] = [];
        for (const code of r.list("buildingCodes")) {
            const building = await findBuilding(ctx, r, "buildingCodes", code);
            if (building) buildingIds.push(building.id);
        }

        // The form's rules (staffSchema)
        const checked = staffSchema.safeParse({
            name: r.text("name") ?? "",
            jobTitle: r.text("jobTitle") ?? "",
            department: r.text("department") ?? "",
            phone: r.phone("phone") ?? "",
            email: r.text("email"),
            idType: id.idType,
            idNumber: id.idNumber,
            skills: [...new Set(skills)],
            buildingIds: [...new Set(buildingIds)],
        });
        if (!checked.success) r.issues.push(...zodIssues(checked.error, COLUMNS.map((c) => c.key), { buildingIds: "buildingCodes" }));
        if (!checked.success) return r.failed();
        return r.result(checked.data);
    }

    async create(dto: StaffDto, ctx: ImportContext) {
        const staff = await this.staff.create(ctx.companyCode, dto, ctx.tx);
        return staff.employeeId;
    }
}
