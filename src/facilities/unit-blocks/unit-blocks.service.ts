/**
 * File: src/facilities/unit-blocks/unit-blocks.service.ts
 * Purpose: "Bookings blocked" per unit (requirement #11) — the facilities side of the core UnitRestriction rows (kind
 *          FACILITY_BOOKING, Step 40). booking-rules.ts refuses new bookings of a blocked unit; existing bookings stay.
 *          - MANUAL: set and removed here by the office (reason shown to the resident)
 *          - ARREARS: set and cleared only by the rent arrears rule of Leasing — listed here, never removed by hand (409)
 *          Only units of category UNIT of the company; "assigned" scope = my buildings (400 / 404). One manual block per
 *          unit (409). Audit: CREATE / DELETE, place = the unit.
 */
import { BadRequestException, ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import type { Prisma } from "../../generated/prisma/client.js";
import { AuditService } from "../../audit/audit.service.js";
import { AUDIT_ENTITY } from "../../audit/audit.types.js";
import { allowsBuilding, DataScopeService, type DataScope } from "../../auth/data-scope.js";
import { UnitRestrictionsService } from "../../locations/restrictions/unit-restrictions.service.js";
import { PrismaService } from "../../prisma/prisma.service.js";
import type { UnitBlockDto, UnitBlockFilterDto } from "./unit-block.schema.js";

const KIND = "FACILITY_BOOKING" as const;

// ONE "where" for the Blocked units tab and the dashboard
export const unitBlockWhere = (filter: UnitBlockFilterDto, scope: DataScope): Prisma.UnitRestrictionWhereInput => ({
    ...(filter.source ? { source: filter.source } : {}),
    ...(scope.kind === "assigned" ? { unit: { is: { buildingId: { in: scope.buildingIds } } } } : {}),
});

@Injectable()
export class UnitBlocksService {
    constructor(
        private readonly prisma: PrismaService,
        private readonly scopes: DataScopeService, // core: data scope
        private readonly audit: AuditService, // core audit log
        private readonly restrictions: UnitRestrictionsService, // core: the rows
    ) { }

    // Blocked units in scope (a unit blocked by hand AND for arrears has two rows)
    async findAll(companyCode: string, userId: string, filter: UnitBlockFilterDto = {}) {
        const actor = await this.scopes.actor(userId);
        const rows = await this.restrictions.list(companyCode, KIND, unitBlockWhere(filter, actor.scope));
        return rows.map(({ unit, since, createdByName, ...b }) => ({
            ...b,
            blockedByName: createdByName,
            createdAt: since,
            unitId: unit.id,
            unitNumber: unit.number,
            buildingId: unit.buildingId,
            buildingCode: unit.building.code,
            buildingName: unit.building.name,
        }));
    }

    // Dashboard: units blocked for rent arrears (= the tab with ?source=ARREARS)
    countArrears(companyCode: string, scope: DataScope) {
        return this.restrictions.count(companyCode, KIND, unitBlockWhere({ source: "ARREARS" }, scope));
    }

    async create(companyCode: string, userId: string, dto: UnitBlockDto) {
        const actor = await this.scopes.actor(userId);
        const unit = await this.prisma.unit.findFirst({ where: { id: dto.unitId, company: { code: companyCode } }, select: { id: true, companyId: true, number: true, buildingId: true, category: true } });
        if (!unit || !allowsBuilding(actor.scope, unit.buildingId)) throw new BadRequestException("Unit not found in your buildings");
        if (unit.category !== "UNIT") throw new BadRequestException("Only units (not common areas) can be blocked");

        return this.prisma.$transaction(async (tx) => {
            const id = await this.restrictions.set(tx, { companyId: unit.companyId, unitId: unit.id, kind: KIND, source: "MANUAL", reason: dto.reason, createdById: actor.userId, createdByName: actor.name });
            if (!id) throw new ConflictException(`${unit.number} is already blocked`);
            await this.audit.log(tx, {
                action: "CREATE",
                entityType: AUDIT_ENTITY.facilityUnitBlock,
                entityId: id,
                entityCode: unit.number,
                summary: `Blocked facility bookings for ${unit.number}: ${dto.reason}`,
                changes: { bookingsBlocked: { from: null, to: dto.reason } },
                places: [{ buildingId: unit.buildingId, unitId: unit.id }],
            });
            return { ok: true, id };
        });
    }

    async remove(companyCode: string, userId: string, id: string) {
        const actor = await this.scopes.actor(userId);
        const block = await this.restrictions.find(companyCode, id);
        if (!block || !allowsBuilding(actor.scope, block.unit.buildingId)) throw new NotFoundException("Block not found");
        if (block.source === "ARREARS") throw new ConflictException(`${block.unit.number} is blocked for overdue rent — the block goes away when the rent is paid`);
        await this.prisma.$transaction(async (tx) => {
            const reason = await this.restrictions.clear(tx, { unitId: block.unit.id, kind: KIND, source: "MANUAL" });
            if (reason === null) throw new NotFoundException("Block not found");
            await this.audit.log(tx, {
                action: "DELETE",
                entityType: AUDIT_ENTITY.facilityUnitBlock,
                entityId: id,
                entityCode: block.unit.number,
                summary: `Allowed facility bookings for ${block.unit.number} again`,
                changes: { bookingsBlocked: { from: reason, to: null } },
                places: [{ buildingId: block.unit.buildingId, unitId: block.unit.id }],
            });
        });
        return { ok: true };
    }
}
