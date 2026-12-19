/**
 * File: src/locations/units/units.service.ts
 * Purpose: Reads, creates (bulk), edits and deletes units and common areas, always filtered by company.
 *          Also holds the shared unit rules used by other services
 *          (LevelsService, BuildingsService, ResidentsService):
 *          findBuilding, assertNumbersFree, assertNoResidents, refreshOccupancy,
 *          assertPlace, assertNoAssets, assertNoWorkOrders, assertNoPpmPlans, assertNoStores and assertNoDlp
 *          (Maintenance module tables, read only), assertNoFacilities (Facility Booking tables, read only — Step 37),
 *          assertNoServices (Resident Services tables, read only — Step 43), assertNoClasses (Privileges, read only — Step 44),
 *          assertNoLeasing (Leasing tables, read only — Step 38; no module code is imported, CLAUDE.md §3.1-3).
 *          create / findBuilding / assertNumbersFree / assertPlace take an optional `db` (a caller's transaction,
 *          used by bulk import — src/common/db.ts).
 *          Create (one audit row per unit) / edit / delete write audit rows with the same transaction (AuditService).
 */
import { BadRequestException, ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import type { Prisma } from "../../generated/prisma/client.js";
import { diffChanges } from "../../audit/audit-redact.js";
import { AuditService } from "../../audit/audit.service.js";
import { AUDIT_ENTITY } from "../../audit/audit.types.js";
import { inTransaction, type Db } from "../../common/db.js";
import { withUniqueCheck } from "../../common/prisma-errors.js";
import { PrismaService } from "../../prisma/prisma.service.js";
import type { CreateUnitsDto, UpdateUnitDto } from "./unit.schema.js";

// "U-0301, U-0302, U-0303…" — at most `max` numbers, then "…"
const listNumbers = (numbers: string[], max: number) => numbers.slice(0, max).join(", ") + (numbers.length > max ? "…" : "");

@Injectable()
export class UnitsService {
    constructor(
        private readonly prisma: PrismaService,
        private readonly audit: AuditService, // core audit log
    ) { }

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

    // Creates many units on one or more levels of one building (one insert = all or nothing).
    // db = a caller's transaction (bulk import); default = the shared client.
    async create(companyCode: string, dto: CreateUnitsDto, db: Db = this.prisma) {
        const building = await this.findBuilding(companyCode, dto.buildingId, db);

        // Every levelId must be a level of THIS building (so also of this company)
        const levelIds = [...new Set(dto.units.map((u) => u.levelId))];
        const levels = await db.level.findMany({
            where: { id: { in: levelIds }, buildingId: building.id },
            select: { id: true },
        });
        if (levels.length !== levelIds.length) {
            throw new BadRequestException("One or more levels are not in this building");
        }

        await this.assertNumbersFree(building.id, dto.units.map((u) => u.number), undefined, db);

        // Same company + building on every row; one audit row per unit (its history starts here)
        const created = await withUniqueCheck(
            () =>
                inTransaction(db, async (tx) => {
                    const rows = await tx.unit.createManyAndReturn({
                        data: dto.units.map((u) => ({ ...u, companyId: building.companyId, buildingId: building.id })),
                        select: { id: true, number: true, buildingId: true },
                    });
                    await this.audit.logMany(
                        tx,
                        rows.map((u) => ({
                            companyId: building.companyId,
                            action: "CREATE" as const,
                            entityType: AUDIT_ENTITY.unit,
                            entityId: u.id,
                            entityCode: u.number,
                            summary: `Added unit ${u.number} to ${building.code}`,
                            places: [{ buildingId: u.buildingId, unitId: u.id }],
                        })),
                    );
                    return rows;
                }),
            "Some unit numbers were just used by someone else — reload and try again",
        );
        return { count: created.length };
    }

    // Edits number, type, category and area (the unit stays on its level)
    async update(companyCode: string, id: string, dto: UpdateUnitDto) {
        const unit = await this.findInCompany(companyCode, id);

        // Only real units can have residents → can't turn a lived-in unit into a common area
        if (dto.category === "AREA") await this.assertNoResidents({ id: unit.id });
        // A facility lives in a common area → it can't become a normal unit while one is there
        if (dto.category === "UNIT") await this.assertNoFacilities({ unitId: unit.id }, { id: { in: [] } });
        // A leasable or leased unit stays a unit (Step 38)
        if (dto.category === "AREA") await this.assertNoLeasing({ unitId: unit.id }, { asArea: true });

        // Number must stay unique in the building (except this unit itself)
        await this.assertNumbersFree(unit.buildingId, [dto.number], id);

        const changes = diffChanges(unit, dto);
        return withUniqueCheck(
            () =>
                this.prisma.$transaction(async (tx) => {
                    const updated = await tx.unit.update({ where: { id }, data: dto });
                    if (Object.keys(changes).length) {
                        await this.audit.log(tx, { action: "UPDATE", entityType: AUDIT_ENTITY.unit, entityId: id, entityCode: dto.number, summary: `Edited unit ${unit.number}`, changes, places: [{ buildingId: unit.buildingId, unitId: id }] });
                    }
                    return updated;
                }),
            `Unit number "${dto.number}" is already used in this building`,
        );
    }

    // Deletes one unit; not while it has residents or assets
    async remove(companyCode: string, id: string) {
        const unit = await this.findInCompany(companyCode, id);
        await this.assertNoResidents({ id: unit.id });
        await this.assertNoAssets({ unitId: unit.id });
        await this.assertNoWorkOrders({ unitId: unit.id });
        await this.assertNoPpmPlans({ unitId: unit.id });
        await this.assertNoStores({ unitId: unit.id });
        await this.assertNoDlp({ unitId: unit.id }, { units: { some: { id: unit.id } } });
        await this.assertNoFacilities({ unitId: unit.id }, { unitId: unit.id });
        await this.assertNoLeasing({ unitId: unit.id });
        await this.assertNoServices({ id: unit.id });
        await this.prisma.$transaction(async (tx) => {
            await tx.unit.delete({ where: { id } });
            await this.audit.log(tx, { action: "DELETE", entityType: AUDIT_ENTITY.unit, entityId: id, entityCode: unit.number, summary: `Deleted unit ${unit.number}`, places: [{ buildingId: unit.buildingId, unitId: id }] });
        });
        return { ok: true };
    }

    // ---------- Shared rules (also used by LevelsService) ----------

    // Building of this company, by id. Used for ids coming in the BODY → 400 (not 404)
    async findBuilding(companyCode: string, buildingId: string, db: Db = this.prisma) {
        const building = await db.building.findFirst({
            where: { id: buildingId, company: { code: companyCode } },
            select: { id: true, companyId: true, code: true },
        });
        if (!building) throw new BadRequestException("Building not found in your company");
        return building;
    }

    // Unit numbers are unique per building: checks duplicates inside the list AND in the database.
    // exceptId = the unit being edited (it may keep its own number)
    async assertNumbersFree(buildingId: string, numbers: string[], exceptId?: string, db: Db = this.prisma) {
        // Same number twice in the request (a number whose first position isn't this one)
        const repeated = [...new Set(numbers.filter((n, i) => numbers.indexOf(n) !== i))];
        if (repeated.length > 0) {
            throw new ConflictException(`Unit numbers repeated in the request: ${listNumbers(repeated, 10)}`);
        }

        // Numbers already in the building
        const used = await db.unit.findMany({
            where: { buildingId, number: { in: numbers }, ...(exceptId ? { id: { not: exceptId } } : {}) },
            select: { number: true },
            orderBy: { number: "asc" },
        });
        if (used.length > 0) {
            throw new ConflictException(`Unit numbers already used: ${listNumbers(used.map((u) => u.number), 10)}`);
        }
    }

    // Units with residents (any status) can't be deleted or turned into common areas:
    // the database would refuse (Resident → Unit is NoAction) and the people would be lost.
    // Message: "3 units still have residents (U-0301, U-0302, U-0303…) — move or delete them first"
    async assertNoResidents(where: Prisma.UnitWhereInput) {
        const withResidents = await this.prisma.unit.findMany({
            where: { ...where, residents: { some: {} } },
            select: { number: true },
            orderBy: { number: "asc" },
        });
        if (withResidents.length > 0) {
            const label = withResidents.length === 1 ? "unit still has" : "units still have";
            throw new ConflictException(
                `${withResidents.length} ${label} residents (${listNumbers(withResidents.map((u) => u.number), 3)}) — move or delete them first`,
            );
        }
    }

    // Occupancy is real: a unit is occupied when it has at least one ACTIVE resident.
    // Call it inside the same transaction as every resident change (old and new unit).
    async refreshOccupancy(tx: Prisma.TransactionClient, unitIds: string[]) {
        for (const unitId of new Set(unitIds)) {
            const active = await tx.resident.count({ where: { unitId, status: "ACTIVE" } });
            await tx.unit.update({ where: { id: unitId }, data: { occupied: active > 0 } });
        }
    }

    // A place from the BODY (asset location): building of this company, optional level in that
    // building, optional unit on that level (a common area is fine). Anything else → 400.
    async assertPlace(companyCode: string, place: { buildingId: string; levelId?: string | null; unitId?: string | null }, db: Db = this.prisma) {
        const building = await this.findBuilding(companyCode, place.buildingId, db);

        if (place.unitId && !place.levelId) throw new BadRequestException("Select the level of the unit");

        if (place.levelId) {
            const level = await db.level.findFirst({ where: { id: place.levelId, buildingId: building.id }, select: { id: true } });
            if (!level) throw new BadRequestException("Level not found in this building");
        }

        if (place.unitId) {
            const unit = await db.unit.findFirst({ where: { id: place.unitId, levelId: place.levelId ?? undefined }, select: { id: true } });
            if (!unit) throw new BadRequestException("Unit not found on this level");
        }

        return { companyId: building.companyId, buildingId: building.id, levelId: place.levelId ?? null, unitId: place.unitId ?? null };
    }

    // Places with assets can't be deleted (Asset → Building / Level / Unit is NoAction).
    // Core only READS the module's table here, it imports no Maintenance code.
    // Message: "3 assets are installed here (AST-00001, AST-00002, AST-00003…) — move or delete them first"
    async assertNoAssets(where: Prisma.AssetWhereInput) {
        const assets = await this.prisma.asset.findMany({ where, select: { assetCode: true }, orderBy: { assetCode: "asc" } });
        if (assets.length > 0) {
            const label = assets.length === 1 ? "asset is" : "assets are";
            throw new ConflictException(
                `${assets.length} ${label} installed here (${listNumbers(assets.map((a) => a.assetCode), 3)}) — move or delete them first`,
            );
        }
    }

    // Places with work orders can't be deleted (WorkOrder → Building / Level / Unit is NoAction).
    // Message: "2 work orders are linked here (WO-000003, WO-000007) — delete or move them first"
    async assertNoWorkOrders(where: Prisma.WorkOrderWhereInput) {
        const orders = await this.prisma.workOrder.findMany({ where, select: { woNumber: true }, orderBy: { woNumber: "asc" } });
        if (orders.length > 0) {
            const label = orders.length === 1 ? "work order is" : "work orders are";
            throw new ConflictException(
                `${orders.length} ${label} linked here (${listNumbers(orders.map((o) => o.woNumber), 3)}) — delete or move them first`,
            );
        }
    }

    // Places with PPM plans can't be deleted (PpmPlan → Building / Level / Unit is NoAction).
    // Message: "2 PPM plans are linked here (PPM-0001, PPM-0004) — delete or move them first"
    async assertNoPpmPlans(where: Prisma.PpmPlanWhereInput) {
        const plans = await this.prisma.ppmPlan.findMany({ where, select: { planNumber: true }, orderBy: { planNumber: "asc" } });
        if (plans.length > 0) {
            const label = plans.length === 1 ? "PPM plan is" : "PPM plans are";
            throw new ConflictException(
                `${plans.length} ${label} linked here (${listNumbers(plans.map((p) => p.planNumber), 3)}) — delete or move them first`,
            );
        }
    }

    // Places holding a parts store can't be deleted (Store → Building / Level / Unit is NoAction).
    // Message: "1 store is here (Main Store) — move or delete it first"
    async assertNoStores(where: Prisma.StoreWhereInput) {
        const stores = await this.prisma.store.findMany({ where, select: { name: true }, orderBy: { name: "asc" } });
        if (stores.length > 0) {
            const label = stores.length === 1 ? "store is" : "stores are";
            throw new ConflictException(`${stores.length} ${label} here (${listNumbers(stores.map((s) => s.name), 3)}) — move or delete ${stores.length === 1 ? "it" : "them"} first`);
        }
    }

    // Places with defects or DLP periods can't be deleted (Defect / DlpPeriod → Building / Level / Unit is NoAction;
    // a period narrowed to this level / unit would silently lose it). Step 36. Core only READS the module's tables.
    // Message: "2 defects are recorded here (DEF-000001, DEF-000004) — delete them first" /
    //          "1 DLP period covers this place (DLP-0001) — edit or delete it first"
    // Facility Booking (Step 37, read only — no module code): a place holding a facility, or units with facility bookings
    // (FacilityBooking → Facility / Unit / Building are NoAction) → 409
    async assertNoFacilities(facilities: Prisma.FacilityWhereInput, bookings: Prisma.FacilityBookingWhereInput) {
        const found = await this.prisma.facility.findMany({ where: facilities, select: { code: true }, orderBy: { code: "asc" } });
        if (found.length > 0) {
            const label = found.length === 1 ? "facility is" : "facilities are";
            throw new ConflictException(`${found.length} ${label} here (${listNumbers(found.map((f) => f.code), 3)}) — move or delete ${found.length === 1 ? "it" : "them"} first`);
        }
        const booked = await this.prisma.facilityBooking.count({ where: bookings });
        if (booked > 0) throw new ConflictException(`${booked} facility booking(s) were made from here — they are kept as history, so this place can't be deleted`);
    }

    // Leasing (Step 38, read only): places with enquiries, viewings, offers or contracts can't be deleted — they are kept as
    // history (the leasing data of a unit itself, LeasableUnit, goes with it). asArea: a unit becoming a common area must
    // not be leasable or under a contract / open offer either.
    // A building is checked by its own id (whole-building management agreements, enquiries); a level / unit through its units.
    async assertNoLeasing(place: { buildingId?: string; levelId?: string; unitId?: string }, opts: { asArea?: boolean } = {}) {
        const units: Prisma.UnitWhereInput = place.unitId ? { id: place.unitId } : place.levelId ? { levelId: place.levelId } : { buildingId: place.buildingId };
        const byBuilding = place.buildingId && !place.levelId && !place.unitId ? place.buildingId : null;

        const contracts = await this.prisma.contract.findMany({
            where: byBuilding ? { buildingId: byBuilding } : { units: { some: { unit: { is: units } } } },
            select: { code: true },
            orderBy: { code: "asc" },
        });
        const offers = await this.prisma.leaseOffer.findMany({ where: { unit: { is: units } }, select: { code: true }, orderBy: { code: "asc" } });
        const enquiries = await this.prisma.leaseEnquiry.findMany({
            where: byBuilding ? { buildingId: byBuilding } : { OR: [{ units: { some: units } }, { viewings: { some: { unit: { is: units } } } }] },
            select: { code: true },
            orderBy: { code: "asc" },
        });
        const codes = [...contracts, ...offers, ...enquiries].map((r) => r.code);
        if (codes.length > 0) {
            const what = opts.asArea ? "this unit can't become a common area" : "this place can't be deleted";
            throw new ConflictException(`${codes.length} leasing record(s) are linked here (${listNumbers(codes, 3)}) — they are kept as history, so ${what}`);
        }
        if (opts.asArea) {
            const leasable = await this.prisma.leasableUnit.count({ where: { unit: { is: units }, leasable: true } });
            if (leasable > 0) throw new ConflictException("This unit is marked as leasable — turn that off in Leasing first");
        }
    }

    // Service requests and move-in / move-out forms are history (Resident Services tables, read only) → 409
    async assertNoServices(units: Prisma.UnitWhereInput) {
        const requests = await this.prisma.serviceRequest.count({ where: { unit: { is: units } } });
        const forms = await this.prisma.inspection.count({ where: { unit: { is: units } } });
        if (requests + forms > 0) throw new ConflictException(`${requests} service request(s) and ${forms} move-in / move-out form(s) belong here — they are kept as history, so this place can't be deleted`);
    }

    // A class of one building would be shown to every building without it (Step 44)
    async assertNoClasses(buildingId: string) {
        const classes = await this.prisma.communityClass.findMany({ where: { buildingId }, select: { code: true }, orderBy: { code: "asc" } });
        if (classes.length > 0) throw new ConflictException(`${classes.length} class(es) belong to this building (${listNumbers(classes.map((c) => c.code), 3)}) — delete them or change their building first`);
    }

    async assertNoDlp(defects: Prisma.DefectWhereInput, periods: Prisma.DlpPeriodWhereInput) {
        const found = await this.prisma.defect.findMany({ where: defects, select: { defectNumber: true }, orderBy: { defectNumber: "asc" } });
        if (found.length > 0) {
            const label = found.length === 1 ? "defect is" : "defects are";
            throw new ConflictException(`${found.length} ${label} recorded here (${listNumbers(found.map((d) => d.defectNumber), 3)}) — delete them first`);
        }
        const covering = await this.prisma.dlpPeriod.findMany({ where: periods, select: { code: true }, orderBy: { code: "asc" } });
        if (covering.length > 0) {
            const label = covering.length === 1 ? "DLP period covers" : "DLP periods cover";
            throw new ConflictException(`${covering.length} ${label} this place (${listNumbers(covering.map((p) => p.code), 3)}) — edit or delete ${covering.length === 1 ? "it" : "them"} first`);
        }
    }

    // ---------- Private helpers ----------

    // Unit of this company by id (from the URL) → 404 if missing or another company's
    private async findInCompany(companyCode: string, id: string) {
        const unit = await this.prisma.unit.findFirst({ where: { id, company: { code: companyCode } } });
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
