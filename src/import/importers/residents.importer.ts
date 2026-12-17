/**
 * File: src/import/importers/residents.importer.ts
 * Purpose: Bulk import of residents (core, residents.create). Same rules as the Add Resident form, from
 *          ResidentsService.create + residentSchema: real units only, one current Unit Owner / Master Tenant per
 *          unit, members need their primary, email unique, QID = 11 digits, lease dates only for tenants.
 *          Rows run in file order inside one transaction → an owner earlier in the file counts for a member later.
 *          No logins are created (portal access stays a separate action).
 */
import { Injectable, type OnModuleInit } from "@nestjs/common";
import type { Actor } from "../../auth/data-scope.js";
import { PrismaService } from "../../prisma/prisma.service.js";
import { residentSchema, type ResidentDto } from "../../residents/resident.schema.js";
import { ResidentsService } from "../../residents/residents.service.js";
import { ImportRegistry } from "../import-registry.js";
import type { ImportColumn, ImportContext, Importer, RowCells } from "../import.types.js";
import { buildingCodes, findBuilding, findUnit } from "../lookups.js";
import { ID_TYPES, PLACEHOLDER_ID, RowReader, zodIssues, type Option } from "../row-helpers.js";

const TYPES: Option<ResidentDto["type"]>[] = [
    { value: "owner", label: "Unit Owner" },
    { value: "member", label: "Unit Member" },
    { value: "master_tenant", label: "Master Tenant" },
    { value: "tenant_member", label: "Tenant Member" },
];

const COLUMNS: ImportColumn[] = [
    { key: "buildingCode", header: "Building code", required: true, example: "BLD-001", help: "Code of an existing building.", list: "buildings", text: true },
    { key: "unitNumber", header: "Unit number", required: true, example: "U-0301", help: "A unit of that building (not a common area).", text: true },
    { key: "type", header: "Type", required: true, example: "Unit Owner", help: "Unit Owner, Unit Member, Master Tenant or Tenant Member. A member needs the unit's owner / master tenant (an earlier row of this file counts).", list: "types" },
    { key: "name", header: "Name", required: true, example: "Ahmed Al-Kuwari", help: "2 to 100 characters." },
    { key: "email", header: "Email", example: "ahmed@example.com", help: "Optional; unique among the residents." },
    { key: "phone", header: "Phone", required: true, example: "+974 55123456", help: "+974 and 8 digits. Without a + the number is taken as Qatar (+974).", text: true },
    { key: "idType", header: "ID type", example: "QID", help: ID_TYPES.join(", ") + ". Type and number go together.", list: "idTypes" },
    { key: "idNumber", header: "ID number", example: "28563412345", help: "QID = 11 digits.", text: true },
    { key: "appMember", header: "App member", example: "No", help: "Yes or No (empty = No).", list: "yesNo" },
    { key: "moveInDate", header: "Move-in date", example: "2026-01-15", help: "YYYY-MM-DD (optional)." },
    { key: "leaseStart", header: "Lease start", example: "", help: "Tenants only. YYYY-MM-DD." },
    { key: "leaseEnd", header: "Lease end", example: "", help: "Tenants only, after the lease start. YYYY-MM-DD." },
    { key: "tags", header: "Tags", example: "", help: "Optional, separated by commas (at most 10)." },
];

// Body field → column (for the schema's messages)
const FIELD_COLUMN = { unitId: "unitNumber" };

@Injectable()
export class ResidentsImporter implements Importer<ResidentDto>, OnModuleInit {
    readonly key = "residents" as const;
    readonly label = "Residents";
    readonly permission = "residents.create";
    readonly columns = COLUMNS;
    readonly unique = [{ columns: ["email"], label: "email" }];

    constructor(
        private readonly prisma: PrismaService,
        private readonly registry: ImportRegistry,
        private readonly residents: ResidentsService,
    ) { }

    onModuleInit() {
        this.registry.register(this);
    }

    async lists(companyId: string, actor: Actor) {
        return {
            buildings: await buildingCodes({ tx: this.prisma }, companyId, actor),
            types: TYPES.map((t) => t.label),
            idTypes: [...ID_TYPES],
            yesNo: ["Yes", "No"],
        };
    }

    async parse(cells: RowCells, ctx: ImportContext) {
        const r = new RowReader(cells);
        const building = await findBuilding(ctx, r, "buildingCode");
        const unit = building ? await findUnit(ctx, r, "unitNumber", building.id, building.code) : null;
        const type = r.option("type", TYPES);
        const id = r.idFields("idType", "idNumber");

        // Missing unit → placeholder id, so the other columns are still checked (the unit's problem is already listed)
        const body = {
            unitId: unit?.id ?? PLACEHOLDER_ID,
            type: type ?? "owner",
            name: r.text("name") ?? "",
            email: r.text("email"),
            phone: r.phone("phone") ?? "",
            idType: id.idType,
            idNumber: id.idNumber,
            tags: r.list("tags"),
            appMember: r.yesNo("appMember", false),
            moveInDate: r.date("moveInDate"),
            leaseStart: r.date("leaseStart"),
            leaseEnd: r.date("leaseEnd"),
        };

        // The form's rules (residentSchema): same messages as on the Add Resident form
        const checked = residentSchema.safeParse(body);
        if (!checked.success) r.issues.push(...zodIssues(checked.error, COLUMNS.map((c) => c.key), FIELD_COLUMN));
        if (!checked.success || !unit || !type) return r.failed();
        return r.result(checked.data);
    }

    async create(dto: ResidentDto, ctx: ImportContext) {
        const resident = await this.residents.create(ctx.companyCode, dto, ctx.tx, true);
        const unit = await ctx.tx.unit.findUniqueOrThrow({ where: { id: resident.unitId }, select: { number: true } });
        return `${resident.name} (${unit.number})`;
    }
}
