/**
 * File: src/residents/residents.service.ts
 * Purpose: Residents (owners, members, tenants) of the company's units.
 *          Rules:
 *          - only real units (category UNIT) of this company; the building comes from the unit
 *          - one current Unit Owner and one current Master Tenant per unit
 *          - a Unit Member needs a current Owner, a Tenant Member a current Master Tenant
 *          - an Owner / Master Tenant can't leave (delete, deactivate, move) while members remain
 *          Every change refreshes unit.occupied in the same transaction (UnitsService.refreshOccupancy).
 */
import { BadRequestException, ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import type { Prisma, RecordStatus, ResidentType } from "../generated/prisma/client.js";
import { withUniqueCheck } from "../common/prisma-errors.js";
import { UnitsService } from "../locations/units/units.service.js";
import { PrismaService } from "../prisma/prisma.service.js";
import { TENANT_TYPES, type ResidentDto } from "./resident.schema.js";

// "Current" = still living there. PENDING (invited to the app) counts; INACTIVE = moved out.
const CURRENT: RecordStatus[] = ["ACTIVE", "PENDING"];

// Member type → the primary it needs, and the other way round
const PRIMARY_OF: Partial<Record<ResidentType, ResidentType>> = { member: "owner", tenant_member: "master_tenant" };
const MEMBERS_OF: Partial<Record<ResidentType, ResidentType>> = { owner: "member", master_tenant: "tenant_member" };

// Labels used in error messages
const LABEL: Record<ResidentType, string> = {
    owner: "Unit Owner",
    member: "Unit Member",
    master_tenant: "Master Tenant",
    tenant_member: "Tenant Member",
};

// "2026-03-01" → Date; empty → null
const toDate = (d?: string | null) => (d ? new Date(d) : null);

// Fields read back for list and detail (with building, level and unit names)
const LIST_INCLUDE = {
    building: { select: { name: true } },
    unit: { select: { number: true, levelId: true, level: { select: { name: true } } } },
} satisfies Prisma.ResidentInclude;

// The resident as it is now (for the rules)
type CurrentResident = { id: string; name: string; type: ResidentType; status: RecordStatus; unitId: string; unitNumber: string };

@Injectable()
export class ResidentsService {
    constructor(
        private readonly prisma: PrismaService,
        private readonly units: UnitsService,
    ) { }

    // Residents of the company, optionally of one building or one unit
    async findAll(companyCode: string, filter: { buildingId?: string; unitId?: string }) {
        const rows = await this.prisma.resident.findMany({
            where: {
                company: { code: companyCode },
                ...(filter.buildingId ? { buildingId: filter.buildingId } : {}),
                ...(filter.unitId ? { unitId: filter.unitId } : {}),
            },
            orderBy: [{ building: { code: "asc" } }, { unit: { number: "asc" } }, { name: "asc" }],
            include: LIST_INCLUDE,
        });
        return rows.map(flatten);
    }

    // One resident; 404 if missing or another company's
    async findOne(companyCode: string, id: string) {
        const row = await this.prisma.resident.findFirst({ where: { id, company: { code: companyCode } }, include: LIST_INCLUDE });
        if (!row) throw new NotFoundException("Resident not found");
        return flatten(row);
    }

    // Adds a resident (ACTIVE) and marks the unit as occupied
    async create(companyCode: string, dto: ResidentDto) {
        const unit = await this.findUnit(companyCode, dto.unitId);
        await this.assertEmailFree(unit.companyId, dto.email);
        await this.assertRules(unit, dto.type);

        return withUniqueCheck(
            () =>
                this.prisma.$transaction(async (tx) => {
                    const resident = await tx.resident.create({
                        data: { ...toData(dto), companyId: unit.companyId, buildingId: unit.buildingId, unitId: unit.id },
                    });
                    await this.units.refreshOccupancy(tx, [unit.id]);
                    return resident;
                }),
            "This email is already used by another resident",
        );
    }

    // Edits a resident. The type can't change; the unit can (both units' occupancy is refreshed).
    async update(companyCode: string, id: string, dto: ResidentDto) {
        const current = await this.findInCompany(companyCode, id);
        if (dto.type !== current.type) {
            throw new BadRequestException("The resident type can't be changed — delete and add the resident again");
        }

        const unit = await this.findUnit(companyCode, dto.unitId);
        await this.assertEmailFree(unit.companyId, dto.email, id);

        // Rules only matter while the resident is current (an INACTIVE one has moved out)
        if (CURRENT.includes(current.status)) {
            if (unit.id !== current.unitId) await this.assertNoMembersLeft(current); // moving away
            await this.assertRules(unit, dto.type, id);
        }

        return withUniqueCheck(
            () =>
                this.prisma.$transaction(async (tx) => {
                    const resident = await tx.resident.update({
                        where: { id },
                        data: { ...toData(dto), buildingId: unit.buildingId, unitId: unit.id },
                    });
                    await this.units.refreshOccupancy(tx, [current.unitId, unit.id]);
                    return resident;
                }),
            "This email is already used by another resident",
        );
    }

    // Activate / deactivate (moved out). The unit's occupancy follows.
    async setStatus(companyCode: string, id: string, status: "ACTIVE" | "INACTIVE") {
        const current = await this.findInCompany(companyCode, id);

        if (status === "INACTIVE") await this.assertNoMembersLeft(current);
        if (status === "ACTIVE" && current.status === "INACTIVE") {
            // Coming back: the same rules as adding (e.g. the unit may have a new owner now)
            const unit = await this.findUnit(companyCode, current.unitId);
            await this.assertRules(unit, current.type, id);
        }

        return this.prisma.$transaction(async (tx) => {
            const resident = await tx.resident.update({ where: { id }, data: { status } });
            await this.units.refreshOccupancy(tx, [current.unitId]);
            return resident;
        });
    }

    // Deletes a resident (not an Owner / Master Tenant who still has members)
    async remove(companyCode: string, id: string) {
        const current = await this.findInCompany(companyCode, id);
        await this.assertNoMembersLeft(current);

        await this.prisma.$transaction(async (tx) => {
            await tx.resident.delete({ where: { id } });
            await this.units.refreshOccupancy(tx, [current.unitId]);
        });
        return { ok: true };
    }

    // ---------- Private helpers ----------

    // Resident of this company by id (from the URL) → 404 if missing
    private async findInCompany(companyCode: string, id: string): Promise<CurrentResident> {
        const r = await this.prisma.resident.findFirst({
            where: { id, company: { code: companyCode } },
            select: { id: true, name: true, type: true, status: true, unitId: true, unit: { select: { number: true } } },
        });
        if (!r) throw new NotFoundException("Resident not found");
        return { id: r.id, name: r.name, type: r.type, status: r.status, unitId: r.unitId, unitNumber: r.unit.number };
    }

    // Unit from the BODY: must be in this company (400) and a real unit, not a common area (400)
    private async findUnit(companyCode: string, unitId: string) {
        const unit = await this.prisma.unit.findFirst({
            where: { id: unitId, company: { code: companyCode } },
            select: { id: true, number: true, category: true, buildingId: true, companyId: true },
        });
        if (!unit) throw new BadRequestException("Unit not found in your company");
        if (unit.category !== "UNIT") {
            throw new BadRequestException(`${unit.number} is a common area — residents can only be added to units`);
        }
        return unit;
    }

    // One current Owner / Master Tenant per unit; members need their current primary
    private async assertRules(unit: { id: string; number: string }, type: ResidentType, exceptId?: string) {
        const notMe = exceptId ? { id: { not: exceptId } } : {};

        // Primary types: only one current holder per unit
        if (MEMBERS_OF[type]) {
            const existing = await this.prisma.resident.findFirst({
                where: { unitId: unit.id, type, status: { in: CURRENT }, ...notMe },
                select: { name: true },
            });
            if (existing) throw new ConflictException(`${unit.number} already has a ${LABEL[type]} (${existing.name})`);
        }

        // Member types: the matching primary must live there
        const primary = PRIMARY_OF[type];
        if (primary) {
            const found = await this.prisma.resident.count({ where: { unitId: unit.id, type: primary, status: { in: CURRENT } } });
            if (found === 0) throw new BadRequestException(`Add an active ${LABEL[primary]} to ${unit.number} first`);
        }
    }

    // An Owner / Master Tenant can't leave while their members are still current on the unit
    private async assertNoMembersLeft(resident: CurrentResident) {
        const memberType = MEMBERS_OF[resident.type];
        if (!memberType || !CURRENT.includes(resident.status)) return;

        const members = await this.prisma.resident.count({
            where: { unitId: resident.unitId, type: memberType, status: { in: CURRENT } },
        });
        if (members > 0) {
            throw new ConflictException(
                `${resident.name} still has ${members} ${LABEL[memberType].toLowerCase()}(s) on ${resident.unitNumber} — move or delete them first`,
            );
        }
    }

    // Email is unique per company when given (except this resident when editing)
    private async assertEmailFree(companyId: string, email?: string | null, exceptId?: string) {
        if (!email) return;
        const taken = await this.prisma.resident.findFirst({
            where: { companyId, email: email.toLowerCase(), ...(exceptId ? { id: { not: exceptId } } : {}) },
            select: { id: true },
        });
        if (taken) throw new ConflictException(`Email "${email}" is already used by another resident`);
    }
}

// Body → database fields (empty → null; lease dates only for tenants)
function toData(dto: ResidentDto) {
    const isTenant = TENANT_TYPES.includes(dto.type);
    return {
        type: dto.type,
        name: dto.name,
        email: dto.email ? dto.email.toLowerCase() : null,
        phone: dto.phone,
        idType: dto.idType || null,
        idNumber: dto.idNumber || null,
        tags: dto.tags,
        appMember: dto.appMember,
        moveInDate: toDate(dto.moveInDate),
        leaseStart: isTenant ? toDate(dto.leaseStart) : null,
        leaseEnd: isTenant ? toDate(dto.leaseEnd) : null,
    };
}

// Flat shape for the front end: names next to the resident fields
function flatten({ building, unit, ...r }: Prisma.ResidentGetPayload<{ include: typeof LIST_INCLUDE }>) {
    return {
        ...r,
        buildingName: building.name,
        unitNumber: unit.number,
        levelId: unit.levelId,
        levelName: unit.level.name,
    };
}
