/**
 * File: src/maintenance/stores/stores.service.ts
 * Purpose: Stores = where spare parts are kept (Settings → Stores, Maintenance module).
 *          Rules:
 *          - name unique per company, any case (409)
 *          - optional place via UnitsService.assertPlace (building of the company, level, unit / common area → 400)
 *          - INACTIVE = no receipts, issues or transfers into it (StockService); counting / emptying still works
 *          - a store with stock movements can't be deleted (409 → deactivate)
 *          Stores belong to the whole company (no data scope), like categories.
 */
import { BadRequestException, ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import { withPlaceLabel } from "../../audit/audit-labels.js";
import { diffChanges } from "../../audit/audit-redact.js";
import { AuditService } from "../../audit/audit.service.js";
import { AUDIT_ENTITY } from "../../audit/audit.types.js";
import { withUniqueCheck } from "../../common/prisma-errors.js";
import { UnitsService } from "../../locations/units/units.service.js";
import { PrismaService } from "../../prisma/prisma.service.js";
import { round2 } from "../parts/stock-math.js";
import type { StoreDto } from "./store.schema.js";

@Injectable()
export class StoresService {
    constructor(
        private readonly prisma: PrismaService,
        private readonly units: UnitsService, // core: place rules
        private readonly audit: AuditService, // core audit log
    ) { }

    // Stores with their place names, how many parts they hold and the stock value (QAR)
    async findAll(companyCode: string) {
        const rows = await this.prisma.store.findMany({
            where: { company: { code: companyCode } },
            orderBy: { name: "asc" },
            include: {
                building: { select: { name: true } },
                level: { select: { name: true } },
                unit: { select: { number: true } },
                stock: { where: { quantity: { gt: 0 } }, select: { quantity: true, part: { select: { unitCost: true } } } },
                _count: { select: { movements: true } },
            },
        });
        return rows.map(({ building, level, unit, stock, _count, ...s }) => ({
            ...s,
            buildingName: building?.name ?? null,
            levelName: level?.name ?? null,
            unitNumber: unit?.number ?? null,
            partCount: stock.length,
            stockValue: round2(stock.reduce((sum, r) => sum + Number(r.quantity) * Number(r.part.unitCost), 0)),
            movementCount: _count.movements,
        }));
    }

    // Buildings, levels and units (incl. common areas) for the store's place picker
    async formOptions(companyCode: string) {
        const company = { company: { code: companyCode } };
        const [buildings, levels, units] = await Promise.all([
            this.prisma.building.findMany({ where: company, orderBy: { code: "asc" }, select: { id: true, code: true, name: true } }),
            this.prisma.level.findMany({ where: company, orderBy: { sortOrder: "desc" }, select: { id: true, buildingId: true, code: true, name: true, sortOrder: true } }),
            this.prisma.unit.findMany({ where: company, orderBy: { number: "asc" }, select: { id: true, buildingId: true, levelId: true, number: true, category: true, type: true } }),
        ]);
        return { buildings, levels, units };
    }

    async create(companyCode: string, dto: StoreDto) {
        const place = await this.placeOf(companyCode, dto);
        await this.assertNameFree(companyCode, dto.name);
        const company = await this.prisma.company.findUnique({ where: { code: companyCode }, select: { id: true } });
        if (!company) throw new NotFoundException("Company not found");
        return withUniqueCheck(
            () =>
                this.prisma.$transaction(async (tx) => {
                    const store = await tx.store.create({
                        data: { name: dto.name, notes: dto.notes || null, status: dto.status, ...place, companyId: company.id },
                        select: { id: true, name: true },
                    });
                    await this.audit.log(tx, { action: "CREATE", entityType: AUDIT_ENTITY.store, entityId: store.id, entityCode: store.name, summary: `Added store ${store.name}` });
                    return store;
                }),
            `A store named "${dto.name}" already exists`,
        );
    }

    async update(companyCode: string, id: string, dto: StoreDto) {
        const store = await this.findInCompany(companyCode, id);
        const place = await this.placeOf(companyCode, dto);
        await this.assertNameFree(companyCode, dto.name, id);
        const data = { name: dto.name, notes: dto.notes || null, status: dto.status, ...place };
        const changes = await withPlaceLabel(this.prisma, diffChanges(store, data), store, place);
        await withUniqueCheck(
            () =>
                this.prisma.$transaction(async (tx) => {
                    await tx.store.update({ where: { id }, data });
                    if (Object.keys(changes).length) {
                        await this.audit.log(tx, { action: "UPDATE", entityType: AUDIT_ENTITY.store, entityId: id, entityCode: dto.name, summary: `Edited store ${store.name}`, changes });
                    }
                }),
            `A store named "${dto.name}" already exists`,
        );
        return { ok: true };
    }

    // Only a store that never held stock (its history points at it)
    async remove(companyCode: string, id: string) {
        const store = await this.findInCompany(companyCode, id);
        const moves = await this.prisma.partMovement.count({ where: { OR: [{ storeId: id }, { toStoreId: id }] } });
        if (moves > 0) throw new ConflictException(`${store.name} has ${moves} stock movement(s) — deactivate it instead of deleting`);
        await this.prisma.$transaction(async (tx) => {
            await tx.store.delete({ where: { id } });
            await this.audit.log(tx, { action: "DELETE", entityType: AUDIT_ENTITY.store, entityId: id, entityCode: store.name, summary: `Deleted store ${store.name}` });
        });
        return { ok: true };
    }

    // ---------- Private helpers ----------

    // Store of this company by id (from the URL) → 404
    private async findInCompany(companyCode: string, id: string) {
        const store = await this.prisma.store.findFirst({ where: { id, company: { code: companyCode } } });
        if (!store) throw new NotFoundException("Store not found");
        return store;
    }

    // No building → no place at all; otherwise the shared place rule (400)
    private async placeOf(companyCode: string, dto: StoreDto) {
        if (!dto.buildingId) {
            if (dto.levelId || dto.unitId) throw new BadRequestException("Select the building first");
            return { buildingId: null, levelId: null, unitId: null };
        }
        const { buildingId, levelId, unitId } = await this.units.assertPlace(companyCode, { buildingId: dto.buildingId, levelId: dto.levelId, unitId: dto.unitId });
        return { buildingId, levelId, unitId };
    }

    // Name unique per company, ignoring upper / lower case (except this store when editing)
    private async assertNameFree(companyCode: string, name: string, exceptId?: string) {
        const taken = await this.prisma.store.findFirst({
            where: { company: { code: companyCode }, name: { equals: name, mode: "insensitive" }, ...(exceptId ? { id: { not: exceptId } } : {}) },
            select: { id: true },
        });
        if (taken) throw new ConflictException(`A store named "${name}" already exists`);
    }
}
