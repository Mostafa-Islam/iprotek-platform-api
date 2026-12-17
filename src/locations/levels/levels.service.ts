/**
 * File: src/locations/levels/levels.service.ts
 * Purpose: Reads, creates, renames and deletes levels (floors), always filtered by company.
 *          Unit rules (building check, unique numbers, units with residents) come from UnitsService.
 *          create takes an optional `db` (a caller's transaction, used by bulk import).
 *          Create / rename / delete write an audit row with the same transaction (AuditService).
 */
import { ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import { inTransaction, type Db } from "../../common/db.js";
import { withUniqueCheck } from "../../common/prisma-errors.js";
import { AuditService } from "../../audit/audit.service.js";
import { AUDIT_ENTITY } from "../../audit/audit.types.js";
import { PrismaService } from "../../prisma/prisma.service.js";
import { UnitsService } from "../units/units.service.js";
import type { CreateLevelDto, UpdateLevelDto } from "./level.schema.js";

@Injectable()
export class LevelsService {
    constructor(
        private readonly prisma: PrismaService,
        private readonly units: UnitsService,
        private readonly audit: AuditService, // core audit log
    ) { }

    // Levels with their building name and unit counts
    async findAll(companyCode: string, buildingId?: string) {
        const levels = await this.prisma.level.findMany({
            // Company filter always; building filter only when given
            where: { company: { code: companyCode }, ...(buildingId ? { buildingId } : {}) },
            // Group by building, top floor first
            orderBy: [{ building: { code: "asc" } }, { sortOrder: "desc" }],
            include: {
                building: { select: { name: true } },
                units: { select: { type: true, category: true, occupied: true } },
            },
        });

        return levels.map(({ building, units, ...level }) => {
            // Only rentable units count for occupancy (not lobby, gym…)
            const rentable = units.filter((u) => u.category === "UNIT");
            return {
                ...level,
                buildingName: building.name,
                unitsCount: rentable.length,
                totalUnits: units.length, // units + common areas (shown when deleting the level)
                occupiedUnits: rentable.filter((u) => u.occupied).length,
                // Distinct types on this level; common areas are reported as "area"
                unitTypes: [...new Set(units.map((u) => (u.category === "AREA" ? "area" : u.type)))],
            };
        });
    }

    // Creates a level with its units. One transaction: if anything fails, nothing is saved.
    // db = a caller's transaction (bulk import); default = a new transaction.
    async create(companyCode: string, dto: CreateLevelDto, db: Db = this.prisma) {
        // Building from the body must be in this company → 400 otherwise
        const building = await this.units.findBuilding(companyCode, dto.buildingId, db);

        // Level code unique in the building, unit numbers unique in the building
        await this.assertCodeFree(building.id, dto.code, db);
        await this.units.assertNumbersFree(building.id, dto.units.map((u) => u.number), undefined, db);

        const { units, buildingId: _, ...levelData } = dto;

        return withUniqueCheck(
            () =>
                inTransaction(db, async (tx) => {
                    // 1. The level
                    const level = await tx.level.create({
                        data: { ...levelData, companyId: building.companyId, buildingId: building.id },
                    });

                    // 2. All its units in one insert
                    if (units.length > 0) {
                        await tx.unit.createMany({
                            data: units.map((u) => ({
                                ...u,
                                companyId: building.companyId,
                                buildingId: building.id,
                                levelId: level.id,
                            })),
                        });
                    }

                    await this.audit.log(tx, {
                        companyId: building.companyId,
                        action: "CREATE",
                        entityType: AUDIT_ENTITY.level,
                        entityId: level.id,
                        entityCode: `${building.code} / ${level.code}`,
                        summary: `Added level ${level.name} to ${building.code} with ${units.length} unit(s)`,
                        places: [{ buildingId: building.id }],
                    });
                    return level;
                }),
            "This level or some unit numbers were just added by someone else — reload and try again",
        );
    }

    // Renames a level (code and sortOrder can't change: unit numbers and the stack depend on them)
    async update(companyCode: string, id: string, dto: UpdateLevelDto) {
        const level = await this.findInCompany(companyCode, id);
        return this.prisma.$transaction(async (tx) => {
            const updated = await tx.level.update({ where: { id }, data: { name: dto.name } });
            if (level.name !== dto.name) {
                await this.audit.log(tx, {
                    action: "UPDATE",
                    entityType: AUDIT_ENTITY.level,
                    entityId: id,
                    entityCode: `${level.building.code} / ${level.code}`,
                    summary: `Renamed level ${level.code} of ${level.building.code}`,
                    places: [{ buildingId: level.buildingId }],
                    changes: { name: { from: level.name, to: dto.name } },
                });
            }
            return updated;
        });
    }

    // Deletes a level and its units (cascade); not while it has residents, assets, work orders or PPM plans
    async remove(companyCode: string, id: string) {
        const level = await this.findInCompany(companyCode, id);
        await this.units.assertNoResidents({ levelId: level.id });
        await this.units.assertNoAssets({ levelId: level.id });
        await this.units.assertNoWorkOrders({ levelId: level.id });
        await this.units.assertNoPpmPlans({ levelId: level.id });
        await this.units.assertNoStores({ levelId: level.id });
        await this.units.assertNoDlp({ levelId: level.id }, { OR: [{ levels: { some: { id: level.id } } }, { units: { some: { levelId: level.id } } }] });
        await this.units.assertNoFacilities({ OR: [{ levelId: level.id }, { unit: { is: { levelId: level.id } } }] }, { unit: { is: { levelId: level.id } } });
        await this.units.assertNoLeasing({ levelId: level.id });
        await this.units.assertNoServices({ levelId: level.id });
        await this.prisma.$transaction(async (tx) => {
            await tx.level.delete({ where: { id } });
            await this.audit.log(tx, {
                action: "DELETE",
                entityType: AUDIT_ENTITY.level,
                entityId: id,
                entityCode: `${level.building.code} / ${level.code}`,
                summary: `Deleted level ${level.name} of ${level.building.code} with its units`,
                places: [{ buildingId: level.buildingId }],
            });
        });
        return { ok: true };
    }

    // ---------- Private helpers ----------

    // Level of this company by id (from the URL) → 404 if missing or another company's
    private async findInCompany(companyCode: string, id: string) {
        const level = await this.prisma.level.findFirst({
            where: { id, company: { code: companyCode } },
            select: { id: true, code: true, name: true, buildingId: true, building: { select: { code: true } } },
        });
        if (!level) throw new NotFoundException("Level not found");
        return level;
    }

    // Level code must be unique inside the building (B1, G, 03, R…)
    private async assertCodeFree(buildingId: string, code: string, db: Db = this.prisma) {
        const exists = await db.level.findFirst({ where: { buildingId, code }, select: { id: true } });
        if (exists) throw new ConflictException(`Level code "${code}" already exists in this building`);
    }
}
