/**
 * File: src/maintenance/import/assets.importer.ts
 * Purpose: Bulk import of assets (module "maintenance", assets.create), registered in the core ImportRegistry.
 *          Same rules as the Add Asset form, from AssetsService.create + assetSchema: ASSET category, place via
 *          UnitsService.assertPlace (level in the building, unit on the level), Under Maintenance never by hand.
 *          A unit without a level takes the unit's level. Asset codes (AST-00001) are generated on import.
 */
import { Injectable, type OnModuleInit } from "@nestjs/common";
import type { Actor } from "../../auth/data-scope.js";
import { ImportRegistry } from "../../import/import-registry.js";
import type { ImportColumn, ImportContext, Importer, RowCells } from "../../import/import.types.js";
import { buildingCodes, categoryCodes, findBuilding, findCategory, findLevel, findUnit } from "../../import/lookups.js";
import { PLACEHOLDER_ID, RowReader, sameText, zodIssues, type Option } from "../../import/row-helpers.js";
import { PrismaService } from "../../prisma/prisma.service.js";
import { assetSchema, type AssetDto } from "../assets/asset.schema.js";
import { AssetsService } from "../assets/assets.service.js";

// Statuses set by hand (Under Maintenance comes from work orders)
const STATUSES: Option<AssetDto["status"]>[] = [
    { value: "ACTIVE", label: "Active" },
    { value: "OUT_OF_SERVICE", label: "Out of Service" },
    { value: "DISPOSED", label: "Disposed" },
];
const CRITICALITIES: Option<AssetDto["criticality"]>[] = [
    { value: "LOW", label: "Low" },
    { value: "MEDIUM", label: "Medium" },
    { value: "HIGH", label: "High" },
    { value: "CRITICAL", label: "Critical" },
];

const COLUMNS: ImportColumn[] = [
    { key: "name", header: "Name", required: true, example: "Split AC Unit 3A", help: "2 to 120 characters." },
    { key: "categoryCode", header: "Category code", required: true, example: "HVAC", help: "Code of an ASSET category (Settings → Categories).", list: "categories", text: true },
    { key: "buildingCode", header: "Building code", required: true, example: "BLD-001", help: "Code of an existing building.", list: "buildings", text: true },
    { key: "levelCode", header: "Level code", example: "03", help: "Optional: B1, G, 01 … R. Empty with a unit number → the unit's level.", text: true },
    { key: "unitNumber", header: "Unit number", example: "U-0301", help: "Optional: a unit or common area of that building (on that level).", text: true },
    { key: "brand", header: "Brand", example: "Daikin", help: "Optional, up to 100 characters." },
    { key: "model", header: "Model", example: "FTXM35", help: "Optional, up to 100 characters." },
    { key: "serialNumber", header: "Serial number", example: "SN-123456", help: "Optional, up to 100 characters.", text: true },
    { key: "supplier", header: "Supplier", example: "Gulf Cooling Co.", help: "Optional, up to 100 characters." },
    { key: "purchaseDate", header: "Purchase date", example: "2025-06-01", help: "YYYY-MM-DD (optional)." },
    { key: "purchaseCost", header: "Purchase cost (QAR)", example: "4500", help: "Number, 0 or more (optional)." },
    { key: "installDate", header: "Install date", example: "2025-06-10", help: "YYYY-MM-DD (optional)." },
    { key: "warrantyExpiry", header: "Warranty expiry", example: "2027-06-10", help: "YYYY-MM-DD (optional)." },
    { key: "status", header: "Status", example: "Active", help: "Active, Out of Service or Disposed (empty = Active). Under Maintenance is set by work orders.", list: "statuses" },
    { key: "criticality", header: "Criticality", example: "Medium", help: "Low, Medium, High or Critical (empty = Medium).", list: "criticalities" },
    { key: "notes", header: "Notes", example: "", help: "Optional, up to 1000 characters." },
];

@Injectable()
export class AssetsImporter implements Importer<AssetDto>, OnModuleInit {
    readonly key = "assets" as const;
    readonly label = "Assets";
    readonly permission = "assets.create";
    readonly module = "maintenance"; // hidden / refused (403) when the company's subscription doesn't include it
    readonly columns = COLUMNS;

    constructor(
        private readonly prisma: PrismaService,
        private readonly registry: ImportRegistry,
        private readonly assets: AssetsService,
    ) { }

    onModuleInit() {
        this.registry.register(this);
    }

    async lists(companyId: string, actor: Actor) {
        return {
            categories: await categoryCodes({ tx: this.prisma }, companyId, "ASSET"),
            buildings: await buildingCodes({ tx: this.prisma }, companyId, actor),
            statuses: STATUSES.map((s) => s.label),
            criticalities: CRITICALITIES.map((c) => c.label),
        };
    }

    async parse(cells: RowCells, ctx: ImportContext) {
        const r = new RowReader(cells);
        const category = await findCategory(ctx, r, "categoryCode", "ASSET", "asset");
        const building = await findBuilding(ctx, r, "buildingCode");
        const level = building ? await findLevel(ctx, r, "levelCode", building.id, building.code) : null;
        const unit = building ? await findUnit(ctx, r, "unitNumber", building.id, building.code) : null;
        if (unit && level && unit.levelId !== level.id) r.add("unitNumber", `${unit.number} is not on level ${level.code}`);

        // Under Maintenance can't be typed in (same message as the form)
        const statusText = r.text("status");
        if (statusText && sameText(statusText, "Under Maintenance")) r.add("status", "Under Maintenance is set automatically by work orders — use Active");
        const status = statusText && sameText(statusText, "Under Maintenance") ? "ACTIVE" : r.option("status", STATUSES, "ACTIVE");

        // The form's rules (assetSchema)
        const checked = assetSchema.safeParse({
            name: r.text("name") ?? "",
            categoryId: category?.id ?? PLACEHOLDER_ID,
            buildingId: building?.id ?? PLACEHOLDER_ID,
            levelId: level?.id ?? unit?.levelId ?? null,
            unitId: unit?.id ?? null,
            brand: r.text("brand"),
            model: r.text("model"),
            serialNumber: r.text("serialNumber"),
            supplier: r.text("supplier"),
            purchaseDate: r.date("purchaseDate"),
            purchaseCost: r.number("purchaseCost"),
            installDate: r.date("installDate"),
            warrantyExpiry: r.date("warrantyExpiry"),
            status: status ?? "ACTIVE",
            criticality: r.option("criticality", CRITICALITIES, "MEDIUM") ?? "MEDIUM",
            notes: r.text("notes"),
        });
        if (!checked.success) r.issues.push(...zodIssues(checked.error, COLUMNS.map((c) => c.key), { categoryId: "categoryCode", buildingId: "buildingCode" }));
        if (!checked.success || !category || !building) return r.failed();
        return r.result(checked.data);
    }

    async create(dto: AssetDto, ctx: ImportContext) {
        const asset = await this.assets.create(ctx.companyCode, dto, ctx.tx);
        return asset.assetCode;
    }
}
