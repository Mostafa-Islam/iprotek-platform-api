/**
 * File: src/locations/units/units.service.ts
 * Purpose: Reads units and common areas, always filtered by company.
 */
import { Injectable, NotFoundException } from "@nestjs/common";
import type { Prisma } from "../../generated/prisma/client.js";
import { PrismaService } from "../../prisma/prisma.service.js";

@Injectable()
export class UnitsService {
    constructor(private readonly prisma: PrismaService) { }

    // All units (optionally one building's)
    findAll(companyCode: string, buildingId?: string) {
        return this.find({ company: { code: companyCode }, ...(buildingId ? { buildingId } : {}) });
    }

    // One unit; 404 if missing or belongs to another company
    async findOne(companyCode: string, id: string) {
        const [unit] = await this.find({ id, company: { code: companyCode } });
        if (!unit) throw new NotFoundException("Unit not found");
        return unit;
    }

    // Shared query: same includes and output shape for list and detail
    private async find(where: Prisma.UnitWhereInput) {
        const units = await this.prisma.unit.findMany({
            where,
            // By building, then top floor first, then unit number
            orderBy: [{ building: { code: "asc" } }, { level: { sortOrder: "desc" } }, { number: "asc" }],
            include: {
                building: { select: { name: true } },
                level: { select: { name: true } },
            },
        });

        // Flat shape: building and level names next to the unit fields
        return units.map(({ building, level, ...unit }) => ({
            ...unit,
            buildingName: building.name,
            levelName: level.name,
        }));
    }
}