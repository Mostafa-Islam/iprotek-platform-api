/**
 * File: src/locations/levels/levels.service.ts
 * Purpose: Reads levels (floors), filtered by company and optionally by building.
 */
import { Injectable } from "@nestjs/common";
import { PrismaService } from "../../prisma/prisma.service.js";

@Injectable()
export class LevelsService {
    constructor(private readonly prisma: PrismaService) { }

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
                occupiedUnits: rentable.filter((u) => u.occupied).length,
                // Distinct types on this level; common areas are reported as "area"
                unitTypes: [...new Set(units.map((u) => (u.category === "AREA" ? "area" : u.type)))],
            };
        });
    }
}