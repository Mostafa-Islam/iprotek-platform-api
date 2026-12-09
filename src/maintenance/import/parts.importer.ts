/**
 * File: src/maintenance/import/parts.importer.ts
 * Purpose: Bulk import of spare parts (module "maintenance", spare-parts.create), registered in the core ImportRegistry.
 *          Same rules as the Add Part form, from PartsService.create + partSchema: PART category, ACTIVE default vendor,
 *          whole numbers for pcs / box / set. Optional opening stock (store name + quantity) = a RECEIVE movement
 *          "Opening stock" at the part's unit cost, through StockService (ACTIVE store, CLAUDE.md §3.1-17).
 *          Part codes (PRT-00001) are generated on import.
 */
import { Injectable, type OnModuleInit } from "@nestjs/common";
import { ImportRegistry } from "../../import/import-registry.js";
import type { ImportColumn, ImportContext, Importer, RowCells } from "../../import/import.types.js";
import { categoryCodes, findCategory } from "../../import/lookups.js";
import { PLACEHOLDER_ID, RowReader, zodIssues, type Option } from "../../import/row-helpers.js";
import { PrismaService } from "../../prisma/prisma.service.js";
import { partSchema, type PartDto } from "../parts/part.schema.js";
import { PartsService } from "../parts/parts.service.js";
import { PART_UNITS, UNIT_LABEL, type PartUnit } from "../parts/stock-math.js";

// "Pcs", "Box"… (labels with a capital, values PCS, BOX…)
const UNITS: Option<PartUnit>[] = PART_UNITS.map((u) => ({ value: u, label: UNIT_LABEL[u][0].toUpperCase() + UNIT_LABEL[u].slice(1) }));

const COLUMNS: ImportColumn[] = [
    { key: "name", header: "Name", required: true, example: "Run capacitor 35µF", help: "2 to 120 characters." },
    { key: "categoryCode", header: "Category code", required: true, example: "HVACP", help: "Code of a PART category (Settings → Categories).", list: "categories", text: true },
    { key: "partNumber", header: "Part number", example: "CAP-35-440", help: "Manufacturer's number (optional).", text: true },
    { key: "brand", header: "Brand", example: "Daikin", help: "Optional, up to 60 characters." },
    { key: "unit", header: "Unit", required: true, example: "Pcs", help: `${UNITS.map((u) => u.label).join(", ")}. Pcs / Box / Set = whole numbers; the others up to 2 decimals.`, list: "units" },
    { key: "unitCost", header: "Unit cost (QAR)", required: true, example: "45", help: "Number, 0 or more, up to 2 decimals." },
    { key: "minQuantity", header: "Reorder level", example: "5", help: "Low stock at or below this quantity (empty = 0)." },
    { key: "defaultVendor", header: "Default vendor", example: "", help: "Vendor code (VEN-0001) or name; must be active (optional).", list: "vendors" },
    { key: "openingStore", header: "Opening stock store", example: "Main Store", help: "Store name for the opening stock (optional; must be active). Goes with the quantity.", list: "stores" },
    { key: "openingQuantity", header: "Opening stock quantity", example: "10", help: "Quantity in that store now → a receipt \"Opening stock\" at the unit cost." },
    { key: "notes", header: "Notes", example: "", help: "Optional, up to 1000 characters." },
];

// The service's body + the opening stock (done after the part exists)
type PartRow = { dto: PartDto; opening: { storeId: string; quantity: number } | null };

@Injectable()
export class PartsImporter implements Importer<PartRow>, OnModuleInit {
    readonly key = "parts" as const;
    readonly label = "Spare Parts";
    readonly permission = "spare-parts.create";
    readonly module = "maintenance"; // hidden / refused (403) when the company's subscription doesn't include it
    readonly columns = COLUMNS;

    constructor(
        private readonly prisma: PrismaService,
        private readonly registry: ImportRegistry,
        private readonly parts: PartsService,
    ) { }

    onModuleInit() {
        this.registry.register(this);
    }

    async lists(companyId: string) {
        const [vendors, stores] = await Promise.all([
            this.prisma.vendor.findMany({ where: { companyId, status: "ACTIVE" }, select: { name: true }, orderBy: { name: "asc" } }),
            this.prisma.store.findMany({ where: { companyId, status: "ACTIVE" }, select: { name: true }, orderBy: { name: "asc" } }),
        ]);
        return {
            categories: await categoryCodes({ tx: this.prisma }, companyId, "PART"),
            units: UNITS.map((u) => u.label),
            vendors: vendors.map((v) => v.name),
            stores: stores.map((s) => s.name),
        };
    }

    async parse(cells: RowCells, ctx: ImportContext) {
        const r = new RowReader(cells);
        const category = await findCategory(ctx, r, "categoryCode", "PART", "part");
        const unit = r.option("unit", UNITS);

        // Default vendor by code or name (the service checks it is ACTIVE)
        const vendorText = r.text("defaultVendor");
        let vendorId: string | null = null;
        if (vendorText) {
            const vendor = await ctx.tx.vendor.findFirst({
                where: { companyId: ctx.companyId, OR: [{ vendorCode: { equals: vendorText, mode: "insensitive" } }, { name: { equals: vendorText, mode: "insensitive" } }] },
                select: { id: true },
            });
            if (vendor) vendorId = vendor.id;
            else r.add("defaultVendor", `Vendor "${vendorText}" not found`);
        }

        // Opening stock: store + quantity go together
        const storeText = r.text("openingStore");
        const quantity = r.number("openingQuantity");
        let opening: PartRow["opening"] = null;
        if (storeText && quantity === null && !r.text("openingQuantity")) r.add("openingQuantity", "Enter the opening quantity for this store");
        if (!storeText && quantity !== null) r.add("openingStore", "Enter the store for the opening stock");
        if (storeText) {
            const store = await ctx.tx.store.findFirst({ where: { companyId: ctx.companyId, name: { equals: storeText, mode: "insensitive" } }, select: { id: true } });
            if (!store) r.add("openingStore", `Store "${storeText}" not found — see Settings → Stores`);
            else if (quantity !== null) opening = { storeId: store.id, quantity };
        }

        // The form's rules (partSchema); unit-specific quantity rules run in the service
        const checked = partSchema.safeParse({
            name: r.text("name") ?? "",
            categoryId: category?.id ?? PLACEHOLDER_ID,
            partNumber: r.text("partNumber"),
            brand: r.text("brand"),
            unit: unit ?? "PCS",
            unitCost: r.number("unitCost") ?? 0, // empty / not a number → already reported
            defaultVendorId: vendorId,
            minQuantity: r.number("minQuantity") ?? 0,
            compatibleAssetIds: [],
            notes: r.text("notes"),
        });
        if (!checked.success) r.issues.push(...zodIssues(checked.error, COLUMNS.map((c) => c.key), { categoryId: "categoryCode", defaultVendorId: "defaultVendor" }));
        if (!checked.success || !category || !unit) return r.failed();
        return r.result({ dto: checked.data, opening });
    }

    async create(row: PartRow, ctx: ImportContext) {
        const part = await this.parts.create(ctx.companyCode, row.dto, ctx.tx);
        if (row.opening) await this.parts.openingStock(ctx.tx, part.id, row.opening.storeId, row.opening.quantity, { userId: ctx.actor.userId, name: ctx.actor.name });
        return part.partCode;
    }
}
