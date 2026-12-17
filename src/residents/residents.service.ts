/**
 * File: src/residents/residents.service.ts
 * Purpose: Residents (owners, members, tenants) of the company's units.
 *          Rules:
 *          - only real units (category UNIT) of this company; the building comes from the unit
 *          - one current Unit Owner and one current Master Tenant per unit
 *          - a Unit Member needs a current Owner, a Tenant Member a current Master Tenant
 *          - an Owner / Master Tenant can't leave (delete, deactivate, move) while members remain
 *          Every change refreshes unit.occupied in the same transaction (UnitsService.refreshOccupancy).
 *          Portal access (login, Requester role) via PortalAccessService — same rules as staff;
 *          deactivating or deleting a resident locks their login.
 *          create takes an optional `db` (a caller's transaction, used by bulk import); it never touches logins.
 *          Every change writes an audit row in the same transaction (AuditService; ID numbers masked), with the
 *          unit(s) it touched (places → the unit / building history).
 *          Stays (Step 31, ResidentStay — written ONLY here, same transaction): create opens a stay; a move to another
 *          unit closes the old one and opens the new one on the move date (default today); INACTIVE closes it on the
 *          move-out date (default today); ACTIVE again opens a new one today; delete closes it today (the row keeps
 *          the name). Open stay = "current" resident (ACTIVE or PENDING). Date rules: stay-rules.ts.
 *          Documents (Step 34): list rows carry { total, expiring, expired } only for users with resident-documents.view
 *          (the ?documents= filter needs it too → 403); deleting a resident removes their stored files AFTER the commit.
 *          Leasing hand-off (Step 38): create, setStatus and setLeaseDates take an optional `db` (the caller's
 *          transaction) — a module's lease activation / termination runs THESE rules, never a copy of them. They have no
 *          side effects outside the database.
 */
import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from "@nestjs/common";
import type { Prisma, RecordStatus, ResidentType } from "../generated/prisma/client.js";
import { diffChanges } from "../audit/audit-redact.js";
import { AuditService } from "../audit/audit.service.js";
import { AUDIT_ENTITY } from "../audit/audit.types.js";
import { actorCan, DataScopeService } from "../auth/data-scope.js";
import { inTransaction, type Db } from "../common/db.js";
import { StorageService } from "../common/storage/storage.service.js";
import { withUniqueCheck } from "../common/prisma-errors.js";
import { UnitsService } from "../locations/units/units.service.js";
import { PortalAccessService } from "../auth/portal-access.service.js";
import { PrismaService } from "../prisma/prisma.service.js";
import { SettingsService } from "../settings/settings.service.js";
import type { DocumentAlertFilter } from "./documents/resident-document.schema.js";
import { ResidentDocumentsService } from "./documents/resident-documents.service.js";
import { TENANT_TYPES, type ResidentDto } from "./resident.schema.js";
import { StayEventRegistry } from "./stay-events.js";
import { fromPlainDate, newStayStart, stayDateProblem, toPlainDate, type StayDateKind } from "./stay-rules.js";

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
    user: { select: { status: true } }, // portal login → "Portal" badge
    // The last closed stay → moveOutDate of a moved-out resident (edit form, Step 31)
    stays: { where: { movedOutOn: { not: null } }, orderBy: { movedOutOn: "desc" }, take: 1, select: { movedOutOn: true } },
} satisfies Prisma.ResidentInclude;

// The resident as it is now (for the rules)
type CurrentResident = { id: string; name: string; type: ResidentType; status: RecordStatus; buildingId: string; unitId: string; unitNumber: string };

@Injectable()
export class ResidentsService {
    constructor(
        private readonly prisma: PrismaService,
        private readonly units: UnitsService,
        private readonly portal: PortalAccessService, // core: login rules shared with staff
        private readonly audit: AuditService, // core audit log
        private readonly settings: SettingsService, // core: company "today" (stay dates)
        private readonly scopes: DataScopeService, // core: may this user see document counts?
        private readonly documents: ResidentDocumentsService, // documents summary per row (the one expiry rule)
        private readonly storage: StorageService, // core: document files removed on delete
        private readonly stayEvents: StayEventRegistry, // core: tells the modules about move-ins / move-outs (same transaction)
    ) { }

    // Residents of the company, optionally of one building or one unit, or with an expiring / expired document
    async findAll(companyCode: string, userId: string, filter: { buildingId?: string; unitId?: string; status?: RecordStatus; documents?: DocumentAlertFilter }) {
        const canDocuments = actorCan(await this.scopes.actor(userId), "resident-documents.view");
        if (filter.documents && !canDocuments) throw new ForbiddenException("You don't have access to resident documents");

        const rows = await this.prisma.resident.findMany({
            where: {
                company: { code: companyCode },
                ...(filter.buildingId ? { buildingId: filter.buildingId } : {}),
                ...(filter.unitId ? { unitId: filter.unitId } : {}),
                ...(filter.status ? { status: filter.status } : {}),
            },
            orderBy: [{ building: { code: "asc" } }, { unit: { number: "asc" } }, { name: "asc" }],
            include: LIST_INCLUDE,
        });
        if (!canDocuments) return rows.map((r) => ({ ...flatten(r), documents: null }));

        // Documents: { total, expiring, expired } per row (document-rules.ts), then the optional ?documents= filter
        const summaries = await this.documents.summaries(rows, await this.settings.companyToday(companyCode));
        return rows
            .map((r) => ({ ...flatten(r), documents: summaries.get(r.id)! }))
            .filter((r) => !filter.documents || (filter.documents === "expired" ? r.documents.expired > 0 : r.documents.expiring > 0));
    }

    // One resident + all their stays (newest first); 404 if missing or another company's
    async findOne(companyCode: string, id: string) {
        const row = await this.prisma.resident.findFirst({ where: { id, company: { code: companyCode } }, include: LIST_INCLUDE });
        if (!row) throw new NotFoundException("Resident not found");
        const stays = await this.prisma.residentStay.findMany({
            where: { residentId: id },
            orderBy: [{ movedInOn: "desc" }, { createdAt: "desc" }],
            select: { id: true, movedInOn: true, movedOutOn: true, unit: { select: { id: true, number: true } }, building: { select: { name: true } } },
        });
        return {
            ...flatten(row),
            stays: stays.map((s) => ({
                id: s.id,
                movedInOn: fromPlainDate(s.movedInOn),
                movedOutOn: s.movedOutOn ? fromPlainDate(s.movedOutOn) : null,
                unitId: s.unit.id,
                unitNumber: s.unit.number,
                buildingName: s.building.name,
            })),
        };
    }

    // Adds a resident (ACTIVE) and marks the unit as occupied
    // db = a caller's transaction (bulk import: an owner earlier in the file counts for a member later)
    // bulk = an import of existing residents: no move-in form is made for them (stay-events.ts)
    async create(companyCode: string, dto: ResidentDto, db: Db = this.prisma, bulk = false) {
        const unit = await this.findUnit(companyCode, dto.unitId, db);
        await this.assertEmailFree(unit.companyId, dto.email, undefined, db);
        await this.assertRules(unit, dto.type, undefined, db);
        const today = await this.today(companyCode);

        return withUniqueCheck(
            () =>
                inTransaction(db, async (tx) => {
                    const resident = await tx.resident.create({
                        data: { ...toData(dto), companyId: unit.companyId, buildingId: unit.buildingId, unitId: unit.id },
                    });
                    // History: the first stay starts on the move-in date (else today)
                    const stay = await tx.residentStay.create({
                        data: { ...stayCopy(resident), companyId: unit.companyId, buildingId: unit.buildingId, unitId: unit.id, movedInOn: toPlainDate(newStayStart(dto.moveInDate, today)) },
                    });
                    await this.stayEvents.announce(tx, { kind: "moved-in", companyCode, stay, bulk });
                    await this.units.refreshOccupancy(tx, [unit.id]);
                    await this.audit.log(tx, {
                        companyId: unit.companyId,
                        action: "CREATE",
                        entityType: AUDIT_ENTITY.resident,
                        entityId: resident.id,
                        entityCode: resident.name,
                        summary: `Added ${LABEL[dto.type]} ${resident.name} to unit ${unit.number}`,
                        places: [{ buildingId: unit.buildingId, unitId: unit.id }],
                    });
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

        // Stays: a current resident moving to another unit closes the open stay and opens a new one on the move
        // date (default today; it also becomes the move-in date). An INACTIVE resident's move-out date can be corrected.
        const moving = unit.id !== current.unitId;
        const isCurrent = CURRENT.includes(current.status);
        if (dto.moveOutDate && current.status !== "INACTIVE") throw new BadRequestException("Only a moved-out (inactive) resident has a move-out date");
        const today = await this.today(companyCode);
        const openStay = isCurrent ? await this.openStay(id) : null;
        const moveDate = moving && isCurrent ? (dto.moveDate || today) : null;
        if (moveDate) this.assertStayDate(moveDate, "move", today, openStay);
        const lastStay = dto.moveOutDate ? await this.prisma.residentStay.findFirst({ where: { residentId: id, movedOutOn: { not: null } }, orderBy: { movedInOn: "desc" } }) : null;
        if (dto.moveOutDate && lastStay) this.assertStayDate(dto.moveOutDate, "move-out", today, lastStay);

        // What changed (the unit by number; ID numbers are masked by the audit redact list)
        const before = await this.prisma.resident.findUnique({ where: { id } });
        const data = { ...toData(dto), ...(moveDate ? { moveInDate: toPlainDate(moveDate) } : {}) };
        const changes = diffChanges(before, data);
        if (moving) changes.unit = { from: current.unitNumber, to: unit.number };
        if (lastStay && dto.moveOutDate && fromPlainDate(lastStay.movedOutOn!) !== dto.moveOutDate) {
            changes.moveOutDate = { from: fromPlainDate(lastStay.movedOutOn!), to: dto.moveOutDate };
        }

        return withUniqueCheck(
            () =>
                this.prisma.$transaction(async (tx) => {
                    const resident = await tx.resident.update({
                        where: { id },
                        data: { ...data, buildingId: unit.buildingId, unitId: unit.id },
                    });
                    // ---------- Stays (close before open: one open stay per resident is a database rule) ----------
                    if (moveDate) {
                        if (openStay) {
                            const left = await tx.residentStay.update({ where: { id: openStay.id }, data: { movedOutOn: toPlainDate(moveDate) } });
                            await this.stayEvents.announce(tx, { kind: "moved-out", companyCode, stay: left, bulk: false });
                        }
                        const stay = await tx.residentStay.create({
                            data: { ...stayCopy(resident), companyId: unit.companyId, buildingId: unit.buildingId, unitId: unit.id, movedInOn: toPlainDate(moveDate) },
                        });
                        await this.stayEvents.announce(tx, { kind: "moved-in", companyCode, stay, bulk: false });
                    } else if (openStay && data.moveInDate && data.moveInDate.getTime() !== openStay.movedInOn.getTime()) {
                        await tx.residentStay.update({ where: { id: openStay.id }, data: { movedInOn: data.moveInDate } }); // corrected move-in
                    }
                    if (lastStay && dto.moveOutDate) await tx.residentStay.update({ where: { id: lastStay.id }, data: { movedOutOn: toPlainDate(dto.moveOutDate) } });
                    // The name / type copies follow the person (a typo fix shows everywhere in the history)
                    if (before && (before.name !== resident.name)) await tx.residentStay.updateMany({ where: { residentId: id }, data: { residentName: resident.name } });

                    await this.units.refreshOccupancy(tx, [current.unitId, unit.id]);
                    if (Object.keys(changes).length) {
                        await this.audit.log(tx, {
                            action: "UPDATE",
                            entityType: AUDIT_ENTITY.resident,
                            entityId: id,
                            entityCode: resident.name,
                            summary: moving ? `Moved resident ${resident.name} from unit ${current.unitNumber} to ${unit.number}` : `Edited resident ${resident.name}`,
                            changes,
                            places: [current, { buildingId: unit.buildingId, unitId: unit.id }], // a move shows on both units
                        });
                    }
                    return resident;
                }),
            "This email is already used by another resident",
        );
    }

    // Activate / deactivate (moved out). The unit's occupancy follows.
    // Deactivating closes the open stay on moveOutDate (default today); activating a moved-out resident opens a new
    // stay today. PENDING → ACTIVE changes no stay (PENDING already counts as current).
    // db = a caller's transaction (Step 38: a lease termination moves the Master Tenant out in the same transaction)
    async setStatus(companyCode: string, id: string, status: "ACTIVE" | "INACTIVE", moveOutDate?: string, db: Db = this.prisma) {
        const current = await this.findInCompany(companyCode, id, db);
        const today = await this.today(companyCode);
        const openStay = await this.openStay(id, db);
        const closing = status === "INACTIVE" && openStay ? (moveOutDate || today) : null;
        if (closing) this.assertStayDate(closing, "move-out", today, openStay);
        const reopening = status === "ACTIVE" && current.status === "INACTIVE" && !openStay;

        if (status === "INACTIVE") await this.assertNoMembersLeft(current, db);
        if (status === "ACTIVE" && current.status === "INACTIVE") {
            // Coming back: the same rules as adding (e.g. the unit may have a new owner now)
            const unit = await this.findUnit(companyCode, current.unitId, db);
            await this.assertRules(unit, current.type, id, db);
        }

        return inTransaction(db, async (tx) => {
            const resident = await tx.resident.update({ where: { id }, data: { status } });
            if (closing) {
                const left = await tx.residentStay.update({ where: { id: openStay!.id }, data: { movedOutOn: toPlainDate(closing) } });
                await this.stayEvents.announce(tx, { kind: "moved-out", companyCode, stay: left, bulk: false });
            }
            if (reopening) {
                const stay = await tx.residentStay.create({
                    data: { ...stayCopy(resident), companyId: resident.companyId, buildingId: resident.buildingId, unitId: resident.unitId, movedInOn: toPlainDate(today) },
                });
                await this.stayEvents.announce(tx, { kind: "moved-in", companyCode, stay, bulk: false });
            }
            if (status === "INACTIVE" && resident.userId) await this.portal.lock(tx, resident.userId); // moved out → no login
            await this.units.refreshOccupancy(tx, [current.unitId]);
            await this.audit.log(tx, {
                action: "STATUS_CHANGE",
                entityType: AUDIT_ENTITY.resident,
                entityId: id,
                entityCode: current.name,
                summary: `${status === "ACTIVE" ? "Activated" : "Deactivated (moved out)"} resident ${current.name}${status === "INACTIVE" && resident.userId ? " — portal login locked" : ""}`,
                changes: { status: { from: current.status, to: status }, ...(closing ? { moveOutDate: { from: null, to: closing } } : {}) },
                places: [current],
            });
            return resident;
        });
    }

    // Sets a tenant's lease start / end (Step 38: a lease activated or renewed in the Leasing module). Same lease rules
    // as the resident form (tenant types only, end after start → 400); ONE audit UPDATE row on the resident with the
    // changed dates; nothing is written when both dates are already the same. `source` names the contract in the
    // summary ("from LSE-000004"). db = the caller's transaction.
    async setLeaseDates(companyCode: string, id: string, dates: { leaseStart: string; leaseEnd: string }, source?: string, db: Db = this.prisma) {
        const current = await this.findInCompany(companyCode, id, db);
        if (!TENANT_TYPES.includes(current.type)) throw new BadRequestException("Lease dates are only for tenants");
        if (dates.leaseEnd <= dates.leaseStart) throw new BadRequestException("Lease end must be after lease start");

        const before = await db.resident.findUnique({ where: { id }, select: { leaseStart: true, leaseEnd: true } });
        const changes = diffChanges(
            { leaseStart: before?.leaseStart ? fromPlainDate(before.leaseStart) : null, leaseEnd: before?.leaseEnd ? fromPlainDate(before.leaseEnd) : null },
            dates,
        );
        if (!Object.keys(changes).length) return { ok: true };

        return inTransaction(db, async (tx) => {
            await tx.resident.update({ where: { id }, data: { leaseStart: toPlainDate(dates.leaseStart), leaseEnd: toPlainDate(dates.leaseEnd) } });
            await this.audit.log(tx, {
                action: "UPDATE",
                entityType: AUDIT_ENTITY.resident,
                entityId: id,
                entityCode: current.name,
                summary: `Lease dates of ${current.name} set to ${dates.leaseStart} → ${dates.leaseEnd}${source ? ` (from ${source})` : ""}`,
                changes,
                places: [current],
            });
            return { ok: true };
        });
    }

    // Deletes a resident (not an Owner / Master Tenant who still has members)
    async remove(companyCode: string, id: string) {
        const current = await this.findInCompany(companyCode, id);
        await this.assertNoMembersLeft(current);

        // Requester of work orders (WorkOrder → Resident is NoAction) → keep them, deactivate instead
        const requested = await this.prisma.workOrder.count({ where: { requesterResidentId: id } });
        if (requested > 0) {
            throw new ConflictException(`${current.name} is the requester of ${requested} work order(s) — deactivate instead of deleting`);
        }

        const today = await this.today(companyCode);
        const storedNames = await this.documents.storedNamesOf(id); // the rows cascade; the files go after the commit
        await this.prisma.$transaction(async (tx) => {
            // The history keeps the stay (residentId becomes null, the name stays): a current resident leaves today
            await tx.residentStay.updateMany({ where: { residentId: id, movedOutOn: null }, data: { movedOutOn: toPlainDate(today) } });
            const { userId } = await tx.resident.delete({ where: { id } });
            if (userId) await this.portal.lock(tx, userId); // the login stays, inactive
            await this.units.refreshOccupancy(tx, [current.unitId]);
            await this.audit.log(tx, {
                action: "DELETE",
                entityType: AUDIT_ENTITY.resident,
                entityId: id,
                entityCode: current.name,
                summary: `Deleted ${LABEL[current.type]} ${current.name} (unit ${current.unitNumber})`,
                places: [current],
            });
        });
        await this.storage.removeQuietly(storedNames);
        return { ok: true };
    }

    // ---------- Portal access (login) — rules live once in PortalAccessService ----------

    // Gives the resident a login (resident must be ACTIVE). Returns the activation token, or null when re-activated.
    async grantPortalAccess(companyCode: string, id: string, roleId: string) {
        const resident = await this.prisma.resident.findFirst({
            where: { id, company: { code: companyCode } },
            select: {
                name: true, email: true, phone: true, idType: true, idNumber: true, status: true, companyId: true, buildingId: true,
                user: { select: { id: true, status: true, passwordHash: true } },
            },
        });
        if (!resident) throw new NotFoundException("Resident not found");
        if (resident.status !== "ACTIVE") throw new BadRequestException("Only active residents can get portal access");

        return this.portal.grant(
            companyCode,
            { ...resident, label: "resident", buildingIds: [resident.buildingId] },
            roleId,
            (tx, userId) => tx.resident.update({ where: { id }, data: { userId } }),
            { entityType: AUDIT_ENTITY.resident, entityId: id, entityCode: resident.name, name: resident.name },
        );
    }

    // New activation link for a login that was never activated
    async resendPortalLink(companyCode: string, id: string) {
        const resident = await this.findLogin(companyCode, id);
        return this.portal.resendLink(resident.userId, { entityType: AUDIT_ENTITY.resident, entityId: id, entityCode: resident.name, name: resident.name });
    }

    // The login becomes INACTIVE and stays linked (its name stays on requests and work orders)
    async removePortalAccess(companyCode: string, currentUserId: string, id: string) {
        const resident = await this.findLogin(companyCode, id);
        return this.portal.remove(resident, currentUserId, { entityType: AUDIT_ENTITY.resident, entityId: id, entityCode: resident.name, name: resident.name });
    }

    // ---------- Private helpers ----------

    // Resident name + login id (portal routes) → 404 if missing
    private async findLogin(companyCode: string, id: string) {
        const resident = await this.prisma.resident.findFirst({ where: { id, company: { code: companyCode } }, select: { name: true, userId: true } });
        if (!resident) throw new NotFoundException("Resident not found");
        return resident;
    }

    // Resident of this company by id (from the URL) → 404 if missing
    private async findInCompany(companyCode: string, id: string, db: Db = this.prisma): Promise<CurrentResident> {
        const r = await db.resident.findFirst({
            where: { id, company: { code: companyCode } },
            select: { id: true, name: true, type: true, status: true, buildingId: true, unitId: true, unit: { select: { number: true } } },
        });
        if (!r) throw new NotFoundException("Resident not found");
        return { id: r.id, name: r.name, type: r.type, status: r.status, buildingId: r.buildingId, unitId: r.unitId, unitNumber: r.unit.number };
    }

    // Unit from the BODY: must be in this company (400) and a real unit, not a common area (400)
    private async findUnit(companyCode: string, unitId: string, db: Db = this.prisma) {
        const unit = await db.unit.findFirst({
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
    private async assertRules(unit: { id: string; number: string }, type: ResidentType, exceptId?: string, db: Db = this.prisma) {
        const notMe = exceptId ? { id: { not: exceptId } } : {};

        // Primary types: only one current holder per unit
        if (MEMBERS_OF[type]) {
            const existing = await db.resident.findFirst({
                where: { unitId: unit.id, type, status: { in: CURRENT }, ...notMe },
                select: { name: true },
            });
            if (existing) throw new ConflictException(`${unit.number} already has a ${LABEL[type]} (${existing.name})`);
        }

        // Member types: the matching primary must live there
        const primary = PRIMARY_OF[type];
        if (primary) {
            const found = await db.resident.count({ where: { unitId: unit.id, type: primary, status: { in: CURRENT } } });
            if (found === 0) throw new BadRequestException(`Add an active ${LABEL[primary]} to ${unit.number} first`);
        }
    }

    // An Owner / Master Tenant can't leave while their members are still current on the unit
    private async assertNoMembersLeft(resident: CurrentResident, db: Db = this.prisma) {
        const memberType = MEMBERS_OF[resident.type];
        if (!memberType || !CURRENT.includes(resident.status)) return;

        const members = await db.resident.count({
            where: { unitId: resident.unitId, type: memberType, status: { in: CURRENT } },
        });
        if (members > 0) {
            throw new ConflictException(
                `${resident.name} still has ${members} ${LABEL[memberType].toLowerCase()}(s) on ${resident.unitNumber} — move or delete them first`,
            );
        }
    }

    // ---------- Stays ----------

    // The company's today as "YYYY-MM-DD"
    private async today(companyCode: string) {
        return fromPlainDate(await this.settings.companyToday(companyCode));
    }

    // The resident's open stay (at most one — database rule), or null
    private openStay(residentId: string, db: Db = this.prisma) {
        return db.residentStay.findFirst({ where: { residentId, movedOutOn: null } });
    }

    // A move / move-out date: not in the future, not before the stay's move-in → 400
    private assertStayDate(date: string, kind: StayDateKind, today: string, stay: { movedInOn: Date } | null) {
        const problem = stayDateProblem(date, kind, { today, movedInOn: stay ? fromPlainDate(stay.movedInOn) : null });
        if (problem) throw new BadRequestException(problem);
    }

    // Email is unique per company when given (except this resident when editing)
    private async assertEmailFree(companyId: string, email?: string | null, exceptId?: string, db: Db = this.prisma) {
        if (!email) return;
        const taken = await db.resident.findFirst({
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
function flatten({ building, unit, user, stays, ...r }: Prisma.ResidentGetPayload<{ include: typeof LIST_INCLUDE }>) {
    return {
        ...r,
        // Moved out (INACTIVE): the day they left, "YYYY-MM-DD"; current residents: null
        moveOutDate: r.status === "INACTIVE" && stays[0]?.movedOutOn ? fromPlainDate(stays[0].movedOutOn) : null,
        portalStatus: user?.status ?? null, // ACTIVE / PENDING / INACTIVE login, null = none
        buildingName: building.name,
        unitNumber: unit.number,
        levelId: unit.levelId,
        levelName: unit.level.name,
    };
}

// The resident fields copied onto a stay (kept when the resident is deleted)
const stayCopy = (r: { id: string; name: string; type: ResidentType }) => ({ residentId: r.id, residentName: r.name, type: r.type });
