/**
 * File: src/locations/buildings/buildings.service.ts
 * Purpose: Reads buildings from the database.
 *          Every query is filtered by company, so a company only sees its own data.
 */
import { Injectable, NotFoundException } from "@nestjs/common";
import { PrismaService } from "../../prisma/prisma.service.js";

@Injectable()
export class BuildingsService {
    constructor(private readonly prisma: PrismaService) { }

    // List of buildings with level/unit counts and occupancy
    async findAll(companyCode: string) {
        // Buildings of this company + how many levels and units each has
        const buildings = await this.prisma.building.findMany({
            where: { company: { code: companyCode } },
            orderBy: { code: "asc" },
            // Count levels, and only rentable units (not lobby, gym…)
            include: { _count: { select: { levels: true, units: { where: { category: "UNIT" } } } } },
        });

        // Occupied units per building, in one query
        const occupied = await this.prisma.unit.groupBy({
            by: ["buildingId"],
            where: { company: { code: companyCode }, occupied: true },
            _count: { _all: true },
        });

        // Lookup: buildingId → occupied count
        const occupiedMap = new Map(occupied.map((o) => [o.buildingId, o._count._all]));

        // Flat shape that the front-end table can use directly
        return buildings.map(({ _count, ...b }) => {
            const occupiedUnits = occupiedMap.get(b.id) ?? 0;
            return {
                ...b,
                levelsCount: _count.levels,
                unitsCount: _count.units,
                occupiedUnits,
                occupancyRate: _count.units ? Math.round((occupiedUnits / _count.units) * 100) : 0,
            };
        });
    }

    // One building with its levels (top floor first) and their units
    async findOne(companyCode: string, id: string) {
        const building = await this.prisma.building.findFirst({
            // id + company: another company's building returns 404
            where: { id, company: { code: companyCode } },
            include: {
                levels: {
                    orderBy: { sortOrder: "desc" },
                    include: { units: { orderBy: { number: "asc" } } },
                },
            },
        });

        if (!building) {
            throw new NotFoundException("Building not found");
        }

        return building;
    }
}