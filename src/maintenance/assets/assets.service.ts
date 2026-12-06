/**
 * File: src/maintenance/assets/assets.service.ts
 * Purpose: Assets (equipment) of the company.
 *          Rules:
 *          - asset code (AST-00001) generated here, unique per company (one automatic retry on a race)
 *          - category must be the company's AND of type ASSET (400)
 *          - location: building of the company, level in that building, unit on that level (400)
 *            → UnitsService.assertPlace (core rule, shared)
 *          - status is edited by hand for now.
 *            Step 21: UNDER_MAINTENANCE will be set/cleared automatically by work orders.
 */
import { BadRequestException, Injectable, NotFoundException } from "@nestjs/common";
import type { Prisma } from "../../generated/prisma/client.js";
import { nextCode, withCodeRetry } from "../../common/codes.js";
import { UnitsService } from "../../locations/units/units.service.js";
import { PrismaService } from "../../prisma/prisma.service.js";
import type { AssetDto, AssetFilterDto } from "./asset.schema.js";

// "2026-03-01" → Date; empty → null
const toDate = (d?: string | null) => (d ? new Date(d) : null);

// Names read back for list and detail (category, building, level, unit)
const LIST_INCLUDE = {
    category: { select: { name: true, code: true, color: true } },
    building: { select: { name: true, code: true } },
    level: { select: { name: true } },
    unit: { select: { number: true } },
} satisfies Prisma.AssetInclude;

@Injectable()
export class AssetsService {
    constructor(
        private readonly prisma: PrismaService,
        private readonly units: UnitsService, // core location rules
    ) { }

    // Assets of the company, with optional filters
    async findAll(companyCode: string, filter: AssetFilterDto) {
        const rows = await this.prisma.asset.findMany({
            where: { company: { code: companyCode }, ...filter },
            orderBy: { assetCode: "asc" },
            include: LIST_INCLUDE,
        });
        return rows.map(flatten);
    }

    // One asset; 404 if missing or another company's
    async findOne(companyCode: string, id: string) {
        const row = await this.prisma.asset.findFirst({ where: { id, company: { code: companyCode } }, include: LIST_INCLUDE });
        if (!row) throw new NotFoundException("Asset not found");
        return flatten(row);
    }

    // Adds an asset with the next free asset code
    async create(companyCode: string, dto: AssetDto) {
        const place = await this.units.assertPlace(companyCode, dto);
        await this.assertCategory(companyCode, dto.categoryId);

        // The code is read again on the retry, so a double click gets the next code instead of an error
        return withCodeRetry(async () => {
            const used = await this.prisma.asset.findMany({ where: { companyId: place.companyId }, select: { assetCode: true } });
            return this.prisma.asset.create({
                data: { ...toData(dto), ...place, assetCode: nextCode("AST-", 5, used.map((a) => a.assetCode)) },
            });
        });
    }

    // Edits an asset (the code never changes; it may move to another place)
    async update(companyCode: string, id: string, dto: AssetDto) {
        await this.findInCompany(companyCode, id);
        const { companyId: _companyId, ...place } = await this.units.assertPlace(companyCode, dto);
        await this.assertCategory(companyCode, dto.categoryId);
        return this.prisma.asset.update({ where: { id }, data: { ...toData(dto), ...place } });
    }

    // Deletes an asset
    async remove(companyCode: string, id: string) {
        await this.findInCompany(companyCode, id);
        // TODO (Step 21): block delete while the asset has work orders / PPM plans (409) — dispose instead
        await this.prisma.asset.delete({ where: { id } });
        return { ok: true };
    }

    // ---------- Private helpers ----------

    // Asset of this company by id (from the URL) → 404
    private async findInCompany(companyCode: string, id: string) {
        const asset = await this.prisma.asset.findFirst({ where: { id, company: { code: companyCode } }, select: { id: true } });
        if (!asset) throw new NotFoundException("Asset not found");
        return asset;
    }

    // Category from the BODY must be this company's (400) and an ASSET category (400)
    private async assertCategory(companyCode: string, categoryId: string) {
        const category = await this.prisma.category.findFirst({ where: { id: categoryId, company: { code: companyCode } }, select: { type: true } });
        if (!category) throw new BadRequestException("Category not found in your company");
        if (category.type !== "ASSET") throw new BadRequestException("Select an asset category");
    }
}

// Body → database fields (empty → null; location ids are added from assertPlace)
function toData(dto: AssetDto) {
    return {
        name: dto.name,
        categoryId: dto.categoryId,
        brand: dto.brand || null,
        model: dto.model || null,
        serialNumber: dto.serialNumber || null,
        supplier: dto.supplier || null,
        purchaseDate: toDate(dto.purchaseDate),
        purchaseCost: dto.purchaseCost ?? null,
        installDate: toDate(dto.installDate),
        warrantyExpiry: toDate(dto.warrantyExpiry),
        status: dto.status,
        criticality: dto.criticality,
        notes: dto.notes || null,
    };
}

// Flat shape for the front end: names next to the asset fields
function flatten({ category, building, level, unit, ...a }: Prisma.AssetGetPayload<{ include: typeof LIST_INCLUDE }>) {
    return {
        ...a,
        categoryName: category.name,
        categoryCode: category.code,
        categoryColor: category.color,
        buildingName: building.name,
        buildingCode: building.code,
        levelName: level?.name ?? null,
        unitNumber: unit?.number ?? null,
    };
}
