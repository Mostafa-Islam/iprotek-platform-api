/**
 * File: src/facilities/unit-blocks/unit-blocks.service.ts
 * Purpose: "Bookings blocked" per unit (Step 37) — the hook for defaulters (requirement #11, Phase 2). The office sets
 *          it by hand now (reason shown to the resident); booking-rules.ts refuses new bookings of a blocked unit.
 *          Existing bookings stay. Only units of category UNIT of the company; "assigned" scope = my buildings (400 / 404).
 *          One block per unit (database unique → 409). Audit: CREATE / DELETE, place = the unit.
 */
import { BadRequestException, ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import { AuditService } from "../../audit/audit.service.js";
import { AUDIT_ENTITY } from "../../audit/audit.types.js";
import { allowsBuilding, DataScopeService } from "../../auth/data-scope.js";
import { withUniqueCheck } from "../../common/prisma-errors.js";
import { PrismaService } from "../../prisma/prisma.service.js";
import type { UnitBlockDto } from "./unit-block.schema.js";

const BLOCK_SELECT = {
    id: true,
    reason: true,
    blockedByName: true,
    createdAt: true,
    unit: { select: { id: true, number: true, buildingId: true, building: { select: { code: true, name: true } } } },
} as const;

@Injectable()
export class UnitBlocksService {
    constructor(
        private readonly prisma: PrismaService,
        private readonly scopes: DataScopeService, // core: data scope
        private readonly audit: AuditService, // core audit log
    ) { }

    // Blocked units in scope
    async findAll(companyCode: string, userId: string) {
        const actor = await this.scopes.actor(userId);
        const rows = await this.prisma.facilityUnitBlock.findMany({
            where: { company: { code: companyCode }, ...(actor.scope.kind === "assigned" ? { unit: { is: { buildingId: { in: actor.scope.buildingIds } } } } : {}) },
            orderBy: { createdAt: "desc" },
            select: BLOCK_SELECT,
        });
        return rows.map(({ unit, ...b }) => ({ ...b, unitId: unit.id, unitNumber: unit.number, buildingId: unit.buildingId, buildingCode: unit.building.code, buildingName: unit.building.name }));
    }

    async create(companyCode: string, userId: string, dto: UnitBlockDto) {
        const actor = await this.scopes.actor(userId);
        const unit = await this.prisma.unit.findFirst({ where: { id: dto.unitId, company: { code: companyCode } }, select: { id: true, companyId: true, number: true, buildingId: true, category: true } });
        if (!unit || !allowsBuilding(actor.scope, unit.buildingId)) throw new BadRequestException("Unit not found in your buildings");
        if (unit.category !== "UNIT") throw new BadRequestException("Only units (not common areas) can be blocked");
        if (await this.prisma.facilityUnitBlock.findUnique({ where: { unitId: unit.id }, select: { id: true } })) throw new ConflictException(`${unit.number} is already blocked`);

        return withUniqueCheck(
            () =>
                this.prisma.$transaction(async (tx) => {
                    const block = await tx.facilityUnitBlock.create({ data: { companyId: unit.companyId, unitId: unit.id, reason: dto.reason, blockedById: actor.userId, blockedByName: actor.name }, select: { id: true } });
                    await this.audit.log(tx, {
                        action: "CREATE",
                        entityType: AUDIT_ENTITY.facilityUnitBlock,
                        entityId: block.id,
                        entityCode: unit.number,
                        summary: `Blocked facility bookings for ${unit.number}: ${dto.reason}`,
                        changes: { bookingsBlocked: { from: null, to: dto.reason } },
                        places: [{ buildingId: unit.buildingId, unitId: unit.id }],
                    });
                    return { ok: true, id: block.id };
                }),
            `${unit.number} is already blocked`,
        );
    }

    async remove(companyCode: string, userId: string, id: string) {
        const actor = await this.scopes.actor(userId);
        const block = await this.prisma.facilityUnitBlock.findFirst({ where: { id, company: { code: companyCode } }, select: BLOCK_SELECT });
        if (!block || !allowsBuilding(actor.scope, block.unit.buildingId)) throw new NotFoundException("Block not found");
        await this.prisma.$transaction(async (tx) => {
            await tx.facilityUnitBlock.delete({ where: { id } });
            await this.audit.log(tx, {
                action: "DELETE",
                entityType: AUDIT_ENTITY.facilityUnitBlock,
                entityId: id,
                entityCode: block.unit.number,
                summary: `Allowed facility bookings for ${block.unit.number} again`,
                changes: { bookingsBlocked: { from: block.reason, to: null } },
                places: [{ buildingId: block.unit.buildingId, unitId: block.unit.id }],
            });
        });
        return { ok: true };
    }
}
