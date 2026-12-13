/**
 * File: src/leasing/units/leasable-units.service.ts
 * Purpose: Leasing data of the company's units (Step 38) — a module table (LeasableUnit), core Unit holds no module
 *          data (like FacilityUnitBlock) — and the leasing state of each unit, plus the form lists of the module.
 *          Rules:
 *          - only real units (category UNIT) of this company; buildings in scope ("assigned" outside → 404)
 *          - state: LEASED (an ACTIVE lease) > UNDER_OFFER (a submitted offer, or a draft / signed lease) > VACANT (marked
 *            leasable) / OFF_MARKET (not marked, or marked not leasable). The vacancy report counts only leasable units.
 *          - area = the core unit's areaSqm (not copied)
 *          - audit (same transaction): one UPDATE row per save (changed fields) with the unit as place
 *          - form options: buildings / units in scope, ACTIVE parties (names only — no ID numbers), leasing officers,
 *            current Master Tenants (to link an existing lease), the "leasing" settings defaults
 */
import { BadRequestException, Injectable, NotFoundException } from "@nestjs/common";
import type { Prisma } from "../../generated/prisma/client.js";
import { diffChanges } from "../../audit/audit-redact.js";
import { AuditService } from "../../audit/audit.service.js";
import { AUDIT_ENTITY } from "../../audit/audit.types.js";
import { allowsBuilding, DataScopeService } from "../../auth/data-scope.js";
import { PrismaService } from "../../prisma/prisma.service.js";
import { SettingsService } from "../../settings/settings.service.js";
import { HOLDING_CONTRACT_STATUSES, HOLDING_OFFER_STATUSES } from "../leasing-status.js";
import { plain, toNum } from "../leasing-scope.js";
import type { LeasableUnitDto, LeasableUnitFilterDto, UNIT_LEASING_STATES } from "./leasable-unit.schema.js";

type UnitState = (typeof UNIT_LEASING_STATES)[number];

// What the list reads per unit (the holders decide the state)
const UNIT_INCLUDE = {
    building: { select: { id: true, code: true, name: true } },
    level: { select: { code: true, name: true } },
    leasable: true,
    contractUnits: {
        where: { contract: { is: { kind: "TENANT_LEASE", status: { in: HOLDING_CONTRACT_STATUSES } } } },
        select: { contract: { select: { id: true, code: true, status: true, startDate: true, endDate: true, tenantParty: { select: { name: true } } } } },
    },
    leaseOffers: { where: { status: { in: HOLDING_OFFER_STATUSES } }, select: { id: true, code: true, status: true } },
} satisfies Prisma.UnitInclude;
type UnitRow = Prisma.UnitGetPayload<{ include: typeof UNIT_INCLUDE }>;

@Injectable()
export class LeasableUnitsService {
    constructor(
        private readonly prisma: PrismaService,
        private readonly audit: AuditService,
        private readonly scopes: DataScopeService,
        private readonly settings: SettingsService, // core: the "leasing" defaults for the forms
    ) { }

    // Units with their leasing data and state (filters: building, state, search)
    async findAll(companyCode: string, userId: string, filter: LeasableUnitFilterDto) {
        const actor = await this.scopes.actor(userId);
        const search = filter.search;
        const rows = await this.prisma.unit.findMany({
            where: {
                AND: [
                    { company: { code: companyCode }, category: "UNIT" },
                    actor.scope.kind === "assigned" ? { buildingId: { in: actor.scope.buildingIds } } : {},
                    filter.buildingId ? { buildingId: filter.buildingId } : {},
                    search ? { OR: [{ number: { contains: search, mode: "insensitive" } }, { type: { contains: search, mode: "insensitive" } }] } : {},
                ],
            },
            include: UNIT_INCLUDE,
            orderBy: [{ building: { code: "asc" } }, { level: { sortOrder: "desc" } }, { number: "asc" }],
        });
        const units = rows.map(toUnitRow);
        return filter.state ? units.filter((u) => u.state === filter.state) : units;
    }

    // Saves the leasing data of one unit (creates the row the first time)
    async save(companyCode: string, userId: string, unitId: string, dto: LeasableUnitDto) {
        const actor = await this.scopes.actor(userId);
        const unit = await this.prisma.unit.findFirst({
            where: { id: unitId, company: { code: companyCode } },
            select: { id: true, number: true, category: true, buildingId: true, companyId: true, leasable: true },
        });
        if (!unit || !allowsBuilding(actor.scope, unit.buildingId)) throw new NotFoundException("Unit not found");
        if (unit.category !== "UNIT") throw new BadRequestException(`${unit.number} is a common area — only units can be leased`);

        const data = {
            leasable: dto.leasable,
            askingRent: dto.askingRent ?? null,
            furnishing: dto.furnishing,
            parkingSpaces: dto.parkingSpaces,
            notes: dto.notes || null,
        };
        const before = unit.leasable ? { ...unit.leasable, askingRent: toNum(unit.leasable.askingRent) } : null;
        const changes = diffChanges(before ?? {}, data);
        if (before && !Object.keys(changes).length) return { ok: true };

        await this.prisma.$transaction(async (tx) => {
            await tx.leasableUnit.upsert({
                where: { unitId },
                create: { ...data, companyId: unit.companyId, unitId, updatedById: actor.userId, updatedByName: actor.name },
                update: { ...data, updatedById: actor.userId, updatedByName: actor.name },
            });
            await this.audit.log(tx, {
                action: "UPDATE",
                entityType: AUDIT_ENTITY.leasableUnit,
                entityId: unitId,
                entityCode: unit.number,
                summary: `Leasing data of unit ${unit.number}: ${dto.leasable ? "leasable" : "not leasable"}${dto.askingRent ? `, asking QAR ${dto.askingRent}/month` : ""}`,
                changes,
                places: [{ buildingId: unit.buildingId, unitId }],
            });
        });
        return { ok: true };
    }

    // Lists for the leasing forms (§3.1-11: scoped users can't use the core list routes)
    async formOptions(companyCode: string, userId: string) {
        const actor = await this.scopes.actor(userId);
        const inScope = actor.scope.kind === "assigned" ? { id: { in: actor.scope.buildingIds } } : {};
        const buildings = await this.prisma.building.findMany({
            where: { company: { code: companyCode }, status: "ACTIVE", ...inScope },
            select: { id: true, code: true, name: true },
            orderBy: { code: "asc" },
        });
        const buildingIds = buildings.map((b) => b.id);
        const units = await this.prisma.unit.findMany({
            where: { buildingId: { in: buildingIds }, category: "UNIT" },
            select: { id: true, number: true, type: true, areaSqm: true, buildingId: true, level: { select: { code: true, name: true, sortOrder: true } }, leasable: { select: { leasable: true, askingRent: true } } },
            orderBy: [{ buildingId: "asc" }, { number: "asc" }],
        });
        const parties = await this.prisma.leaseParty.findMany({
            where: { company: { code: companyCode }, status: "ACTIVE" },
            select: { id: true, code: true, name: true, type: true, phone: true, email: true },
            orderBy: { name: "asc" },
        });
        // Leasing officers: active users whose role can see leasing (or everything)
        const officers = await this.prisma.user.findMany({
            where: { company: { code: companyCode }, status: "ACTIVE", role: { is: { enabled: true, permissions: { hasSome: ["*", "leasing.view"] } } } },
            select: { id: true, name: true },
            orderBy: { name: "asc" },
        });
        // Current Master Tenants (to record a lease that already runs without adding a second one)
        const masterTenants = await this.prisma.resident.findMany({
            where: { buildingId: { in: buildingIds }, type: "master_tenant", status: { in: ["ACTIVE", "PENDING"] } },
            select: { id: true, name: true, unitId: true, leaseStart: true, leaseEnd: true },
            orderBy: { name: "asc" },
        });
        const defaults = await this.settings.getSetting(companyCode, "leasing");
        return {
            buildings,
            units: units.map((u) => ({
                id: u.id,
                number: u.number,
                type: u.type,
                areaSqm: toNum(u.areaSqm),
                buildingId: u.buildingId,
                levelCode: u.level.code,
                levelName: u.level.name,
                leasable: u.leasable?.leasable ?? false,
                askingRent: toNum(u.leasable?.askingRent),
            })),
            parties,
            officers,
            masterTenants: masterTenants.map((r) => ({ ...r, leaseStart: plain(r.leaseStart), leaseEnd: plain(r.leaseEnd) })),
            defaults,
        };
    }
}

// The leasing state of a unit (see the header)
function unitState(u: UnitRow): UnitState {
    if (u.contractUnits.some((c) => c.contract.status === "ACTIVE")) return "LEASED";
    if (u.contractUnits.length > 0 || u.leaseOffers.length > 0) return "UNDER_OFFER";
    return u.leasable?.leasable ? "VACANT" : "OFF_MARKET";
}

// Flat row for the front end
function toUnitRow(u: UnitRow) {
    const active = u.contractUnits.find((c) => c.contract.status === "ACTIVE")?.contract;
    const pending = u.contractUnits.find((c) => c.contract.status !== "ACTIVE")?.contract;
    return {
        id: u.id,
        number: u.number,
        type: u.type,
        areaSqm: toNum(u.areaSqm),
        occupied: u.occupied, // core: an ACTIVE resident lives here
        buildingId: u.building.id,
        buildingCode: u.building.code,
        buildingName: u.building.name,
        levelCode: u.level.code,
        levelName: u.level.name,
        leasable: u.leasable?.leasable ?? false,
        configured: !!u.leasable, // leasing data saved once
        askingRent: toNum(u.leasable?.askingRent),
        furnishing: u.leasable?.furnishing ?? null,
        parkingSpaces: u.leasable?.parkingSpaces ?? 0,
        notes: u.leasable?.notes ?? null,
        state: unitState(u),
        lease: active ? { id: active.id, code: active.code, tenantName: active.tenantParty?.name ?? null, startDate: plain(active.startDate), endDate: plain(active.endDate) } : null,
        pendingLease: pending ? { id: pending.id, code: pending.code, status: pending.status } : null,
        openOffers: u.leaseOffers.map((o) => ({ id: o.id, code: o.code, status: o.status })),
    };
}
