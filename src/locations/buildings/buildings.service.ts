/**
 * File: src/locations/buildings/buildings.service.ts
 * Purpose: Reads and creates buildings in the database.
 *          Every query is filtered by company, so a company only sees its own data.
 *          Create / edit / delete write an audit row in the same transaction (AuditService).
 */
import { ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import { diffChanges } from "../../audit/audit-redact.js";
import { AuditService } from "../../audit/audit.service.js";
import { AUDIT_ENTITY } from "../../audit/audit.types.js";
import { PrismaService } from "../../prisma/prisma.service.js";
import { occupancyRate } from "../occupancy.js";
import { UnitsService } from "../units/units.service.js";
import type { CreateBuildingDto } from "./create-building.schema.js";
import type { UpdateBuildingDto } from "./update-building.schema.js";

@Injectable()
export class BuildingsService {
    constructor(
        private readonly prisma: PrismaService,
        private readonly units: UnitsService, // shared rules: no delete while residents / assets remain
        private readonly audit: AuditService, // core audit log
    ) { }

    // List of buildings with level/unit counts and occupancy
    async findAll(companyCode: string) {
        // Buildings of this company + how many levels and rentable units each has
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
                occupancyRate: occupancyRate(occupiedUnits, _count.units),
            };
        });
    }
    // Edits a building's info, status and address.
    // Code, levels and units are not part of the DTO, so they never change here.
    async update(companyCode: string, id: string, dto: UpdateBuildingDto) {
        // id + company: another company's building returns 404
        const building = await this.prisma.building.findFirst({ where: { id, company: { code: companyCode } } });
        if (!building) throw new NotFoundException("Building not found");

        // Empty Arabic name → null (cleared)
        const data = { ...dto, nameAr: dto.nameAr || null };
        const changes = diffChanges(building, data);

        return this.prisma.$transaction(async (tx) => {
            const updated = await tx.building.update({ where: { id }, data });
            if (Object.keys(changes).length) {
                await this.audit.log(tx, {
                    action: "UPDATE",
                    entityType: AUDIT_ENTITY.building,
                    entityId: id,
                    entityCode: building.code,
                    summary: `Edited building ${building.name}`,
                    places: [{ buildingId: id }],
                    changes,
                });
            }
            return updated;
        });
    }

    // Deletes a building; its levels and units go too (onDelete: Cascade in the schema).
    // Not while any unit has residents, or the building has assets / work orders (move or delete them first).
    async remove(companyCode: string, id: string) {
        const building = await this.prisma.building.findFirst({
            where: { id, company: { code: companyCode } },
            select: { id: true, code: true, name: true },
        });
        if (!building) throw new NotFoundException("Building not found");
        await this.units.assertNoResidents({ buildingId: building.id });
        await this.units.assertNoAssets({ buildingId: building.id });
        await this.units.assertNoWorkOrders({ buildingId: building.id });
        await this.units.assertNoPpmPlans({ buildingId: building.id });
        await this.units.assertNoStores({ buildingId: building.id });
        await this.units.assertNoDlp({ buildingId: building.id }, { buildingId: building.id });
        await this.units.assertNoFacilities({ buildingId: building.id }, { OR: [{ buildingId: building.id }, { unit: { is: { buildingId: building.id } } }] });
        await this.units.assertNoLeasing({ buildingId: building.id });
        await this.units.assertNoServices({ buildingId: building.id });
        await this.units.assertNoClasses(building.id);

        await this.prisma.$transaction(async (tx) => {
            await tx.building.delete({ where: { id } });
            await this.audit.log(tx, {
                action: "DELETE",
                entityType: AUDIT_ENTITY.building,
                entityId: id,
                entityCode: building.code,
                summary: `Deleted building ${building.name} with its levels and units`,
                places: [{ buildingId: id }],
            });
        });
        return { ok: true };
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

    // Creates a building with all its levels and units.
    // One transaction: if anything fails, nothing is saved.
    async create(companyCode: string, dto: CreateBuildingDto) {
        const company = await this.prisma.company.findUnique({ where: { code: companyCode } });
        if (!company) throw new NotFoundException("Company not found");

        // Building code must be unique inside the company
        const exists = await this.prisma.building.findFirst({
            where: { companyId: company.id, code: dto.code },
            select: { id: true },
        });
        if (exists) throw new ConflictException(`Building code "${dto.code}" is already used`);

        // Split the body: building fields vs. the levels list
        const { levels, ...buildingData } = dto;

        return this.prisma.$transaction(async (tx) => {
            // 1. The building
            const building = await tx.building.create({
                data: { ...buildingData, companyId: company.id },
            });

            // 2. Each level, then all its units in one insert
            for (const { units, ...levelData } of levels) {
                const level = await tx.level.create({
                    data: { ...levelData, companyId: company.id, buildingId: building.id },
                });

                if (units.length > 0) {
                    await tx.unit.createMany({
                        data: units.map((u) => ({
                            ...u,
                            companyId: company.id,
                            buildingId: building.id,
                            levelId: level.id,
                        })),
                    });
                }
            }

            const unitCount = levels.reduce((n, l) => n + l.units.length, 0);
            await this.audit.log(tx, {
                action: "CREATE",
                entityType: AUDIT_ENTITY.building,
                entityId: building.id,
                entityCode: building.code,
                summary: `Created building ${building.name} with ${levels.length} level(s) and ${unitCount} unit(s)`,
                places: [{ buildingId: building.id }],
            });
            return building;
        });
    }
}