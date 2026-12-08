/**
 * File: src/import/importers/units.importer.ts
 * Purpose: Bulk import of units and common areas into EXISTING buildings (core, units.create).
 *          A level code that doesn't exist yet in the building creates the level (name from the file, or
 *          "Level 3" / "Basement 1" / "Ground Floor" / "Roof"); that needs levels.create too.
 *          Rules come from the services: LevelsService.create (code unique per building) and
 *          UnitsService.create (number unique per building, level of that building) + unitItemSchema.
 */
import { Injectable, type OnModuleInit } from "@nestjs/common";
import { actorCan, type Actor } from "../../auth/data-scope.js";
import { createLevelSchema, unitItemSchema } from "../../locations/levels/level.schema.js";
import { levelName, levelOrder, normalizeLevelCode } from "../../locations/levels/level-code.js";
import { LevelsService } from "../../locations/levels/levels.service.js";
import { UnitsService } from "../../locations/units/units.service.js";
import { PrismaService } from "../../prisma/prisma.service.js";
import { ImportRegistry } from "../import-registry.js";
import type { ImportColumn, ImportContext, Importer, RowCells } from "../import.types.js";
import { buildingCodes, findBuilding } from "../lookups.js";
import { pickOption, RowReader, slug, zodIssues, type Option } from "../row-helpers.js";

// Unit types of the forms (common areas take any name: Lobby, Gym, Plant Room…)
const UNIT_TYPES: Option<string>[] = [
    { value: "apartment", label: "Apartment" },
    { value: "office", label: "Office" },
    { value: "retail", label: "Retail" },
    { value: "parcel", label: "Parcel" },
    { value: "parking", label: "Parking" },
];
const CATEGORIES: Option<"UNIT" | "AREA">[] = [
    { value: "UNIT", label: "Unit" },
    { value: "AREA", label: "Common Area" },
];

const COLUMNS: ImportColumn[] = [
    { key: "buildingCode", header: "Building code", required: true, example: "BLD-001", help: "Code of an existing building (see the dropdown).", list: "buildings", text: true },
    { key: "levelCode", header: "Level code", required: true, example: "03", help: "B2, B1, G, 01, 02 … R (roof). A code the building doesn't have yet creates the level.", text: true },
    { key: "levelName", header: "Level name", example: "Level 3", help: "Only used when the level is new. Empty → Level 3 / Basement 1 / Ground Floor / Roof." },
    { key: "unitNumber", header: "Unit number", required: true, example: "U-0310", help: "Unique in the building (e.g. U-0310, P-B101, A-G01).", text: true },
    { key: "category", header: "Category", required: true, example: "Unit", help: "Unit or Common Area.", list: "categories" },
    { key: "type", header: "Type", required: true, example: "Apartment", help: "Unit: Apartment, Office, Retail, Parcel or Parking. Common Area: any name (Lobby, Gym, Plant Room…).", list: "types" },
    { key: "areaSqm", header: "Area (m²)", example: "120", help: "Number, more than 0 (optional)." },
];

// The body for the services (+ what create() needs to find or make the level)
type UnitRow = {
    buildingId: string;
    buildingCode: string;
    levelCode: string;
    levelName: string;
    unit: { number: string; category: "UNIT" | "AREA"; type: string; areaSqm?: number };
};

@Injectable()
export class UnitsImporter implements Importer<UnitRow>, OnModuleInit {
    readonly key = "units" as const;
    readonly label = "Units";
    readonly permission = "units.create";
    readonly columns = COLUMNS;
    readonly unique = [{ columns: ["buildingCode", "unitNumber"], label: "building and unit number" }];

    constructor(
        private readonly prisma: PrismaService,
        private readonly registry: ImportRegistry,
        private readonly units: UnitsService,
        private readonly levels: LevelsService,
    ) { }

    onModuleInit() {
        this.registry.register(this);
    }

    async lists(companyId: string, actor: Actor) {
        return {
            buildings: await buildingCodes({ tx: this.prisma }, companyId, actor),
            categories: CATEGORIES.map((c) => c.label),
            types: UNIT_TYPES.map((t) => t.label),
        };
    }

    async parse(cells: RowCells, ctx: ImportContext) {
        const r = new RowReader(cells);
        const building = await findBuilding(ctx, r, "buildingCode");

        // Level: a valid code; a new one needs levels.create
        const levelText = r.text("levelCode") ?? "";
        const levelCode = normalizeLevelCode(levelText);
        if (!levelCode) r.add("levelCode", `"${levelText}" is not a level code — use B1, G, 01, 02 … or R`);
        const name = r.text("levelName") ?? (levelCode ? levelName(levelCode) : "");
        if (building && levelCode) {
            const exists = await ctx.tx.level.findFirst({ where: { buildingId: building.id, code: levelCode }, select: { id: true } });
            if (!exists) {
                if (!actorCan(ctx.actor, "levels.create")) r.add("levelCode", `Level ${levelCode} doesn't exist in ${building.code} — adding levels needs the levels.create permission`);
                const nameCheck = createLevelSchema.shape.name.safeParse(name);
                if (!nameCheck.success) r.add("levelName", "Level name: 1 to 60 characters");
            }
        }

        // Category + type (units: the 5 form types; common areas: any name, stored like "plant-room")
        const category = r.option("category", CATEGORIES);
        const typeText = r.text("type") ?? "";
        let type: string | null = null;
        if (category === "UNIT") {
            type = pickOption(typeText, UNIT_TYPES);
            if (!type) r.add("type", `"${typeText}" is not a unit type — use Apartment, Office, Retail, Parcel or Parking`);
        } else if (category === "AREA") {
            type = slug(typeText) || "common-area";
        }

        // The service's unit rules (number, type, area)
        const area = r.number("areaSqm");
        const item = unitItemSchema.safeParse({ number: r.text("unitNumber") ?? "", category: category ?? "UNIT", type: type ?? "x", areaSqm: area ?? undefined });
        if (!item.success) r.issues.push(...zodIssues(item.error, COLUMNS.map((c) => c.key), { number: "unitNumber" }));

        if (!building || !levelCode || !category || !type || !item.success) return r.failed();
        return r.result({ buildingId: building.id, buildingCode: building.code, levelCode, levelName: name, unit: { ...item.data, category, type } });
    }

    async create(row: UnitRow, ctx: ImportContext) {
        // The level: existing, or made now (also by an earlier row of this file)
        let level = await ctx.tx.level.findFirst({ where: { buildingId: row.buildingId, code: row.levelCode }, select: { id: true } });
        if (!level) {
            const orders = await ctx.tx.level.findMany({ where: { buildingId: row.buildingId }, select: { sortOrder: true } });
            level = await this.levels.create(
                ctx.companyCode,
                { buildingId: row.buildingId, code: row.levelCode, name: row.levelName, sortOrder: levelOrder(row.levelCode, orders.map((o) => o.sortOrder)), units: [] },
                ctx.tx,
            );
        }
        await this.units.create(ctx.companyCode, { buildingId: row.buildingId, units: [{ ...row.unit, levelId: level.id }] }, ctx.tx);
        return `${row.buildingCode} ${row.unit.number}`;
    }
}
