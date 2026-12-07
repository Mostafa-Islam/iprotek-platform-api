/**
 * File: src/locations/levels/levels.service.ts
 * Purpose: Reads, creates, renames and deletes levels (floors), always filtered by company.
 *          Unit rules (building check, unique numbers, units with residents) come from UnitsService.
 */
import { ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import { withUniqueCheck } from "../../common/prisma-errors.js";
import { PrismaService } from "../../prisma/prisma.service.js";
import { UnitsService } from "../units/units.service.js";
import type { CreateLevelDto, UpdateLevelDto } from "./level.schema.js";

@Injectable()
export class LevelsService {
    constructor(
        private readonly prisma: PrismaService,
        private readonly units: UnitsService,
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
    async create(companyCode: string, dto: CreateLevelDto) {
        // Building from the body must be in this company → 400 otherwise
        const building = await this.units.findBuilding(companyCode, dto.buildingId);

        // Level code unique in the building, unit numbers unique in the building
        await this.assertCodeFree(building.id, dto.code);
        await this.units.assertNumbersFree(building.id, dto.units.map((u) => u.number));

        const { units, buildingId: _, ...levelData } = dto;

        return withUniqueCheck(
            () =>
                this.prisma.$transaction(async (tx) => {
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

                    return level;
                }),
            "This level or some unit numbers were just added by someone else — reload and try again",
        );
    }

    // Renames a level (code and sortOrder can't change: unit numbers and the stack depend on them)
    async update(companyCode: string, id: string, dto: UpdateLevelDto) {
        await this.findInCompany(companyCode, id);
        return this.prisma.level.update({ where: { id }, data: { name: dto.name } });
    }

    // Deletes a level and its units (cascade); not while it has residents, assets, work orders or PPM plans
    async remove(companyCode: string, id: string) {
        const level = await this.findInCompany(companyCode, id);
        await this.units.assertNoResidents({ levelId: level.id });
        await this.units.assertNoAssets({ levelId: level.id });
        await this.units.assertNoWorkOrders({ levelId: level.id });
        await this.units.assertNoPpmPlans({ levelId: level.id });
        await this.units.assertNoStores({ levelId: level.id });
        await this.prisma.level.delete({ where: { id } });
        return { ok: true };
    }

    // ---------- Private helpers ----------

    // Level of this company by id (from the URL) → 404 if missing or another company's
    private async findInCompany(companyCode: string, id: string) {
        const level = await this.prisma.level.findFirst({
            where: { id, company: { code: companyCode } },
            select: { id: true },
        });
        if (!level) throw new NotFoundException("Level not found");
        return level;
    }

    // Level code must be unique inside the building (B1, G, 03, R…)
    private async assertCodeFree(buildingId: string, code: string) {
        const exists = await this.prisma.level.findFirst({ where: { buildingId, code }, select: { id: true } });
        if (exists) throw new ConflictException(`Level code "${code}" already exists in this building`);
    }
}
