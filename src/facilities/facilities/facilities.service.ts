/**
 * File: src/facilities/facilities/facilities.service.ts
 * Purpose: Facilities (Step 37, module "facilities"): the shared places residents book (gym, pool, BBQ area, hall…).
 *          Rules:
 *          - code FAC-0001 (withCodeRetry); building of the company and inside an "assigned" scope (400); optional level
 *            and a COMMON AREA (Unit of category AREA) on that level — at most one facility per common area (409)
 *          - booking rules per facility (hours, slots, notice, advance window, limits, who may book, approval, fee /
 *            deposit) — checked by booking-rules.ts; changing them never touches existing bookings
 *          - INACTIVE = no new bookings (existing ones stay)
 *          - delete only without bookings (409 → deactivate instead); photos / closures go with it, stored files after
 *            the commit
 *          - data scope: assigned = my buildings (outside → 404); all / own = every facility
 *          - audit (same transaction): create, edit (changed fields), delete — place = the building + its common area
 */
import { BadRequestException, ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import type { Prisma } from "../../generated/prisma/client.js";
import { withPlaceLabel } from "../../audit/audit-labels.js";
import { diffChanges } from "../../audit/audit-redact.js";
import { AuditService } from "../../audit/audit.service.js";
import { AUDIT_ENTITY } from "../../audit/audit.types.js";
import { allowsBuilding, DataScopeService, type Actor } from "../../auth/data-scope.js";
import { nextCode, withCodeRetry } from "../../common/codes.js";
import { withUniqueCheck } from "../../common/prisma-errors.js";
import { StorageService } from "../../common/storage/storage.service.js";
import { UnitsService } from "../../locations/units/units.service.js";
import { PrismaService } from "../../prisma/prisma.service.js";
import { SettingsService } from "../../settings/settings.service.js";
import type { FacilityRules, OpeningHours } from "../bookings/booking-rules.js";
import { OPEN_BOOKING_STATUSES } from "../bookings/booking-status.js";
import { facilityClock, facilityScopeFilter, toNum } from "../facility-scope.js";
import type { FacilityDto, FacilityFilterDto } from "./facility.schema.js";

// What lists and the detail page show
const FACILITY_INCLUDE = {
    building: { select: { id: true, code: true, name: true } },
    level: { select: { id: true, code: true, name: true } },
    unit: { select: { id: true, number: true } },
    photos: { where: { isMain: true }, select: { id: true } },
} satisfies Prisma.FacilityInclude;
type FacilityRow = Prisma.FacilityGetPayload<{ include: typeof FACILITY_INCLUDE }>;

// The fields an edit compares (audit "changes")
const AUDITED = [
    "name",
    "nameAr",
    "kind",
    "description",
    "rulesText",
    "capacity",
    "maxGuests",
    "mode",
    "slotMinutes",
    "minMinutes",
    "maxMinutes",
    "openingHours",
    "minNoticeHours",
    "maxAdvanceDays",
    "cancelCutoffHours",
    "maxPerDay",
    "maxPerWeek",
    "allowedTypes",
    "requiresApproval",
    "fee",
    "deposit",
    "status",
] as const;

// The visible facility as the booking code needs it
export type VisibleFacility = FacilityRow;

@Injectable()
export class FacilitiesService {
    constructor(
        private readonly prisma: PrismaService,
        private readonly units: UnitsService, // core: place rules
        private readonly scopes: DataScopeService, // core: data scope
        private readonly settings: SettingsService, // core: company clock
        private readonly storage: StorageService, // core: photos (removed after a delete)
        private readonly audit: AuditService, // core audit log
    ) { }

    // ---------- Read ----------

    // Facilities in scope + counts of bookings waiting for approval and coming up
    async findAll(companyCode: string, userId: string, filter: FacilityFilterDto) {
        const actor = await this.scopes.actor(userId);
        const contains = filter.search ? { contains: filter.search, mode: "insensitive" as const } : undefined;
        const rows = await this.prisma.facility.findMany({
            where: {
                AND: [
                    { company: { code: companyCode } },
                    facilityScopeFilter(actor.scope),
                    filter.buildingId ? { buildingId: filter.buildingId } : {},
                    filter.status ? { status: filter.status } : {},
                    filter.kind ? { kind: filter.kind } : {},
                    contains ? { OR: [{ code: contains }, { name: contains }, { building: { name: contains } }] } : {},
                ],
            },
            orderBy: [{ building: { code: "asc" } }, { name: "asc" }],
            include: FACILITY_INCLUDE,
        });
        const now = new Date();
        const ids = rows.map((r) => r.id);
        const [waiting, upcoming] = await Promise.all([
            this.prisma.facilityBooking.groupBy({ by: ["facilityId"], where: { facilityId: { in: ids }, status: "REQUESTED" }, _count: { _all: true } }),
            this.prisma.facilityBooking.groupBy({ by: ["facilityId"], where: { facilityId: { in: ids }, status: { in: OPEN_BOOKING_STATUSES }, startsAt: { gte: now } }, _count: { _all: true } }),
        ]);
        const count = (list: { facilityId: string; _count: { _all: number } }[], id: string) => list.find((x) => x.facilityId === id)?._count._all ?? 0;
        return rows.map((r) => ({ ...toFacility(r), toApprove: count(waiting, r.id), upcoming: count(upcoming, r.id) }));
    }

    // One facility (+ photos and closures that haven't ended)
    async findOne(companyCode: string, userId: string, id: string) {
        const actor = await this.scopes.actor(userId);
        const row = await this.findVisible(companyCode, actor, id);
        const now = new Date();
        const [photos, closures, bookings] = await Promise.all([
            this.prisma.facilityPhoto.findMany({ where: { facilityId: id }, orderBy: [{ isMain: "desc" }, { createdAt: "asc" }], select: { id: true, fileName: true, mimeType: true, size: true, isMain: true, uploadedById: true, uploadedByName: true, createdAt: true } }),
            this.prisma.facilityClosure.findMany({
                where: { OR: [{ facilityId: id }, { buildingId: row.buildingId }], endsAt: { gt: now } },
                orderBy: { startsAt: "asc" },
                select: { id: true, facilityId: true, buildingId: true, startsAt: true, endsAt: true, reason: true, createdByName: true, createdAt: true },
            }),
            this.prisma.facilityBooking.count({ where: { facilityId: id } }),
        ]);
        return { ...toFacility(row), photos, closures: closures.map((c) => ({ ...c, wholeBuilding: !!c.buildingId })), bookingCount: bookings };
    }

    // Form lists: buildings in scope, their levels, common areas (free ones + the facility's own), resident types
    // TODO: replace big lists in form-options with search endpoints (async pickers)
    async formOptions(companyCode: string, userId: string) {
        const actor = await this.scopes.actor(userId);
        const company = { company: { code: companyCode } };
        const allowed = actor.scope.kind === "assigned" ? actor.scope.buildingIds : null;
        const inBuildings = allowed ? { buildingId: { in: allowed } } : {};
        const [buildings, levels, areas] = await Promise.all([
            this.prisma.building.findMany({ where: { ...company, ...(allowed ? { id: { in: allowed } } : {}) }, orderBy: { code: "asc" }, select: { id: true, code: true, name: true } }),
            this.prisma.level.findMany({ where: { ...company, ...inBuildings }, orderBy: { sortOrder: "desc" }, select: { id: true, buildingId: true, code: true, name: true } }),
            this.prisma.unit.findMany({
                where: { ...company, ...inBuildings, category: "AREA" },
                orderBy: { number: "asc" },
                select: { id: true, buildingId: true, levelId: true, number: true, type: true, facility: { select: { id: true } } },
            }),
        ]);
        return { buildings, levels, areas: areas.map(({ facility, ...a }) => ({ ...a, facilityId: facility?.id ?? null })) };
    }

    // ---------- Write ----------

    async create(companyCode: string, userId: string, dto: FacilityDto) {
        const actor = await this.scopes.actor(userId);
        const place = await this.assertPlace(companyCode, actor, dto);
        await this.assertNameFree(place.companyId, place.buildingId, dto.name);

        return withUniqueCheck(
            () =>
                withCodeRetry(() =>
                    this.prisma.$transaction(async (tx) => {
                        const used = await tx.facility.findMany({ where: { companyId: place.companyId }, select: { code: true } });
                        const facility = await tx.facility.create({
                            data: { ...toData(dto), companyId: place.companyId, code: nextCode("FAC-", 4, used.map((f) => f.code)), ...placeData(place), createdById: actor.userId },
                            select: { id: true, code: true },
                        });
                        await this.audit.log(tx, {
                            companyId: place.companyId,
                            action: "CREATE",
                            entityType: AUDIT_ENTITY.facility,
                            entityId: facility.id,
                            entityCode: facility.code,
                            summary: `Added facility ${facility.code} ${dto.name} (${place.buildingCode}${place.unitNumber ? ` / ${place.unitNumber}` : ""})`,
                            places: [{ buildingId: place.buildingId, unitId: place.unitId }],
                        });
                        return facility;
                    }),
                ),
            "This common area already has a facility",
        );
    }

    async update(companyCode: string, userId: string, id: string, dto: FacilityDto) {
        const actor = await this.scopes.actor(userId);
        const current = await this.findVisible(companyCode, actor, id);
        const place = await this.assertPlace(companyCode, actor, dto);
        if (place.buildingId !== current.buildingId && (await this.prisma.facilityBooking.count({ where: { facilityId: id } })) > 0) {
            throw new ConflictException(`${current.code} has bookings — its building can't change`);
        }
        await this.assertNameFree(place.companyId, place.buildingId, dto.name, id);

        const data = toData(dto);
        const before = { ...auditView(current), buildingId: current.buildingId, levelId: current.levelId, unitId: current.unitId };
        const after = { ...auditView({ ...current, ...data }), ...placeData(place) };
        const changes = diffChanges(before, after);
        await withPlaceLabel(this.prisma, changes, current, place);

        await withUniqueCheck(
            () =>
                this.prisma.$transaction(async (tx) => {
                    await tx.facility.update({ where: { id }, data: { ...data, ...placeData(place) } });
                    if (Object.keys(changes).length) {
                        await this.audit.log(tx, {
                            action: "UPDATE",
                            entityType: AUDIT_ENTITY.facility,
                            entityId: id,
                            entityCode: current.code,
                            summary: `Edited facility ${current.code} ${dto.name}`,
                            changes,
                            places: [
                                { buildingId: current.buildingId, unitId: current.unitId },
                                { buildingId: place.buildingId, unitId: place.unitId },
                            ],
                        });
                    }
                }),
            "This common area already has a facility",
        );
        return { ok: true };
    }

    // Only without bookings (FacilityBooking → Facility is NoAction); photos and closures cascade
    async remove(companyCode: string, userId: string, id: string) {
        const actor = await this.scopes.actor(userId);
        const current = await this.findVisible(companyCode, actor, id);
        const bookings = await this.prisma.facilityBooking.count({ where: { facilityId: id } });
        if (bookings > 0) throw new ConflictException(`${current.code} has ${bookings} booking(s) — deactivate it instead of deleting`);
        const photos = await this.prisma.facilityPhoto.findMany({ where: { facilityId: id }, select: { storedName: true } });

        await this.prisma.$transaction(async (tx) => {
            await tx.facility.delete({ where: { id } });
            await this.audit.log(tx, {
                action: "DELETE",
                entityType: AUDIT_ENTITY.facility,
                entityId: id,
                entityCode: current.code,
                summary: `Deleted facility ${current.code} ${current.name} (${current.building.code})`,
                places: [{ buildingId: current.buildingId, unitId: current.unitId }],
            });
        });
        await this.storage.removeQuietly(photos.map((p) => p.storedName)); // after the commit
        return { ok: true };
    }

    // ---------- Shared with the bookings / closures / photos code (same module) ----------

    // Facility of this company inside the scope → 404
    async findVisible(companyCode: string, actor: Actor, id: string): Promise<VisibleFacility> {
        const row = await this.prisma.facility.findFirst({ where: { AND: [{ id, company: { code: companyCode } }, facilityScopeFilter(actor.scope)] }, include: FACILITY_INCLUDE });
        if (!row) throw new NotFoundException("Facility not found");
        return row;
    }

    // The company's clock (time zone, today, week start)
    clock(companyCode: string) {
        return facilityClock(this.settings, companyCode);
    }

    // ---------- Private helpers ----------

    // Building of the company and in scope (400); level in it; the unit must be a common area on that level (400)
    private async assertPlace(companyCode: string, actor: Actor, dto: FacilityDto) {
        const place = await this.units.assertPlace(companyCode, dto);
        if (!allowsBuilding(actor.scope, place.buildingId)) throw new BadRequestException("You can only use your own buildings");
        const building = await this.prisma.building.findUnique({ where: { id: place.buildingId }, select: { code: true } });
        let unitNumber: string | null = null;
        if (place.unitId) {
            const unit = await this.prisma.unit.findUnique({ where: { id: place.unitId }, select: { number: true, category: true } });
            if (unit?.category !== "AREA") throw new BadRequestException("A facility can only be in a common area, not in a unit");
            unitNumber = unit.number;
        }
        return { ...place, buildingCode: building?.code ?? "", unitNumber };
    }

    // Name unique per building (any case) → 409
    private async assertNameFree(companyId: string, buildingId: string, name: string, exceptId?: string) {
        const other = await this.prisma.facility.findFirst({
            where: { companyId, buildingId, name: { equals: name, mode: "insensitive" }, ...(exceptId ? { id: { not: exceptId } } : {}) },
            select: { code: true },
        });
        if (other) throw new ConflictException(`This building already has a facility named "${name}" (${other.code})`);
    }
}

// ---------- Mapping ----------

// Body → the facility's own columns (not the place)
function toData(dto: FacilityDto) {
    return {
        name: dto.name,
        nameAr: dto.nameAr || null,
        kind: dto.kind,
        description: dto.description || null,
        rulesText: dto.rulesText || null,
        capacity: dto.capacity,
        maxGuests: dto.maxGuests,
        mode: dto.mode,
        slotMinutes: dto.mode === "SLOTS" ? (dto.slotMinutes ?? null) : null,
        minMinutes: dto.mode === "SLOTS" ? (dto.slotMinutes ?? dto.minMinutes) : dto.minMinutes,
        maxMinutes: dto.maxMinutes,
        openingHours: dto.openingHours as Prisma.InputJsonValue,
        minNoticeHours: dto.minNoticeHours,
        maxAdvanceDays: dto.maxAdvanceDays,
        cancelCutoffHours: dto.cancelCutoffHours,
        maxPerDay: dto.maxPerDay ?? null,
        maxPerWeek: dto.maxPerWeek ?? null,
        allowedTypes: dto.allowedTypes,
        requiresApproval: dto.requiresApproval,
        fee: dto.fee ?? null,
        deposit: dto.deposit ?? null,
        status: dto.status,
    };
}

const placeData = (p: { buildingId: string; levelId: string | null; unitId: string | null }) => ({ buildingId: p.buildingId, levelId: p.levelId, unitId: p.unitId });

// Audited fields as plain values (money as numbers, hours as JSON text — easy to read in the drawer)
function auditView(f: Record<(typeof AUDITED)[number], unknown>) {
    const out: Record<string, unknown> = {};
    for (const k of AUDITED) out[k] = k === "fee" || k === "deposit" ? toNum(f[k] as never) : k === "openingHours" ? hoursText(f[k] as OpeningHours) : f[k];
    return out;
}

// "Sun 06:00–22:00, Mon 06:00–22:00, Fri closed…"
function hoursText(hours: OpeningHours): string {
    const names = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
    return (hours ?? []).map((d, i) => `${names[i]} ${d ? `${d.open}–${d.close}` : "closed"}`).join(", ");
}

// Row → API shape (flat place names, money as numbers, the main photo id)
export function toFacility({ building, level, unit, photos, fee, deposit, openingHours, ...f }: FacilityRow) {
    return {
        ...f,
        openingHours: openingHours as OpeningHours,
        fee: toNum(fee),
        deposit: toNum(deposit),
        buildingCode: building.code,
        buildingName: building.name,
        levelCode: level?.code ?? null,
        levelName: level?.name ?? null,
        unitNumber: unit?.number ?? null,
        mainPhotoId: photos[0]?.id ?? null,
    };
}

// Row → the rules as booking-rules.ts needs them
export function facilityRules(f: Pick<FacilityRow, "name" | "status" | "capacity" | "maxGuests" | "mode" | "slotMinutes" | "minMinutes" | "maxMinutes" | "openingHours" | "minNoticeHours" | "maxAdvanceDays" | "cancelCutoffHours" | "maxPerDay" | "maxPerWeek" | "allowedTypes">): FacilityRules {
    return { ...f, openingHours: f.openingHours as OpeningHours };
}
