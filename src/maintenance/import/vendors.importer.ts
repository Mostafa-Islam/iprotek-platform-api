/**
 * File: src/maintenance/import/vendors.importer.ts
 * Purpose: Bulk import of vendors (module "maintenance", vendors.create), registered in the core ImportRegistry.
 *          Same rules as the Add Vendor form, from VendorsService.create + vendorSchema: name and email unique
 *          (any case), +974 = 8 digits, CR number digits (optionally "/branch"), services = WORK_ORDER categories.
 *          Vendor codes (VEN-0001) are generated on import.
 */
import { Injectable, type OnModuleInit } from "@nestjs/common";
import { ImportRegistry } from "../../import/import-registry.js";
import type { ImportColumn, ImportContext, Importer, RowCells } from "../../import/import.types.js";
import { categoryCodes, findCategory } from "../../import/lookups.js";
import { RowReader, zodIssues } from "../../import/row-helpers.js";
import { PrismaService } from "../../prisma/prisma.service.js";
import { vendorSchema, type VendorDto } from "../vendors/vendor.schema.js";
import { VendorsService } from "../vendors/vendors.service.js";

const COLUMNS: ImportColumn[] = [
    { key: "name", header: "Name", required: true, example: "Gulf Cooling Services", help: "2 to 100 characters; unique (any case)." },
    { key: "contactPerson", header: "Contact person", example: "Omar Haddad", help: "Optional." },
    { key: "phone", header: "Phone", required: true, example: "+974 44123456", help: "+974 and 8 digits. Without a + the number is taken as Qatar (+974).", text: true },
    { key: "email", header: "Email", example: "info@gulfcooling.qa", help: "Optional; unique among the vendors." },
    { key: "crNumber", header: "CR number", example: "123456", help: "Commercial Registration: digits, optionally with a branch (123456/1).", text: true },
    { key: "services", header: "Services", example: "", help: 'Work-order category codes, separated by commas (see the "Lists" sheet).', list: "services", multi: true, text: true },
    { key: "address", header: "Address", example: "Zone 45, Street 310, Building 12, Doha", help: "Optional, up to 300 characters." },
    { key: "notes", header: "Notes", example: "", help: "Optional, up to 1000 characters." },
];

@Injectable()
export class VendorsImporter implements Importer<VendorDto>, OnModuleInit {
    readonly key = "vendors" as const;
    readonly label = "Vendors";
    readonly permission = "vendors.create";
    readonly module = "maintenance"; // hidden / refused (403) when the company's subscription doesn't include it
    readonly columns = COLUMNS;
    readonly unique = [
        { columns: ["name"], label: "name" },
        { columns: ["email"], label: "email" },
    ];

    constructor(
        private readonly prisma: PrismaService,
        private readonly registry: ImportRegistry,
        private readonly vendors: VendorsService,
    ) { }

    onModuleInit() {
        this.registry.register(this);
    }

    // Services: several per cell → listed on the "Lists" sheet (no dropdown)
    async lists(companyId: string) {
        return { services: await categoryCodes({ tx: this.prisma }, companyId, "WORK_ORDER") };
    }

    async parse(cells: RowCells, ctx: ImportContext) {
        const r = new RowReader(cells);

        // Services: work-order category codes (or names)
        const serviceIds: string[] = [];
        for (const code of r.list("services")) {
            const category = await findCategory(ctx, r, "services", "WORK_ORDER", "work-order", code);
            if (category) serviceIds.push(category.id);
        }

        // The form's rules (vendorSchema)
        const checked = vendorSchema.safeParse({
            name: r.text("name") ?? "",
            contactPerson: r.text("contactPerson"),
            phone: r.phone("phone") ?? "",
            email: r.text("email"),
            crNumber: r.text("crNumber"),
            serviceIds: [...new Set(serviceIds)],
            address: r.text("address"),
            notes: r.text("notes"),
        });
        if (!checked.success) r.issues.push(...zodIssues(checked.error, COLUMNS.map((c) => c.key), { serviceIds: "services" }));
        if (!checked.success) return r.failed();
        return r.result(checked.data);
    }

    async create(dto: VendorDto, ctx: ImportContext) {
        const vendor = await this.vendors.create(ctx.companyCode, dto, ctx.tx);
        return vendor.vendorCode;
    }
}
