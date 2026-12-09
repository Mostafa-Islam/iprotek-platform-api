/**
 * File: src/staff/staff.service.ts
 * Purpose: Staff (technicians, security, cleaners…) of the company — CORE, not inside a module:
 *          Maintenance assigns work orders to them, TimeTec TA will sync attendance later.
 *          Rules:
 *          - employee ID (EMP-0001) generated here, unique per company (one automatic retry on a race)
 *          - email unique per company when given
 *          - every building must belong to the company (400)
 *          - portal access = a User (login) linked by Staff.userId (one staff ↔ one user), rules in
 *            PortalAccessService (shared with residents): give / resend link / remove (login INACTIVE, kept)
 *          - deactivating staff also deactivates their login
 *          - staff with ANY work order can't be deleted (409 → deactivate instead);
 *            deleting staff with a login deactivates the login in the same transaction
 *          Core reads the work-order table through Prisma only for that guard (CLAUDE.md §3.1).
 *          create takes an optional `db` (a caller's transaction, used by bulk import); it never touches logins.
 *          Every change writes an audit row in the same transaction (AuditService; ID numbers masked).
 */
import { BadRequestException, ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import type { Prisma } from "../generated/prisma/client.js";
import { diffChanges } from "../audit/audit-redact.js";
import { AuditService } from "../audit/audit.service.js";
import { AUDIT_ENTITY } from "../audit/audit.types.js";
import { nextCode, withCodeRetry } from "../common/codes.js";
import { inTransaction, isTransaction, type Db } from "../common/db.js";
import { withUniqueCheck } from "../common/prisma-errors.js";
import { PortalAccessService } from "../auth/portal-access.service.js";
import { PrismaService } from "../prisma/prisma.service.js";
import type { StaffDto, StaffFilterDto } from "./staff.schema.js";

// Buildings read back with each staff member (names for the list) + the login status ("Portal" badge)
const LIST_INCLUDE = {
    buildings: { select: { id: true, code: true, name: true }, orderBy: { code: "asc" } },
    user: { select: { status: true } },
} satisfies Prisma.StaffInclude;

@Injectable()
export class StaffService {
    constructor(
        private readonly prisma: PrismaService,
        private readonly portal: PortalAccessService, // core: login rules shared with residents
        private readonly audit: AuditService, // core audit log
    ) { }

    // Staff of the company, optionally working in one building / with one skill / one status
    findAll(companyCode: string, filter: StaffFilterDto) {
        return this.prisma.staff.findMany({
            where: {
                company: { code: companyCode },
                ...(filter.buildingId ? { buildings: { some: { id: filter.buildingId } } } : {}),
                ...(filter.skill ? { skills: { has: filter.skill } } : {}),
                ...(filter.status ? { status: filter.status } : {}),
            },
            orderBy: { employeeId: "asc" },
            include: LIST_INCLUDE,
        });
    }

    // One staff member; 404 if missing or another company's
    async findOne(companyCode: string, id: string) {
        const staff = await this.prisma.staff.findFirst({ where: { id, company: { code: companyCode } }, include: LIST_INCLUDE });
        if (!staff) throw new NotFoundException("Staff member not found");
        return staff;
    }

    // Adds a staff member (ACTIVE) with the next free employee ID
    // db = a caller's transaction (bulk import); default = the shared client
    async create(companyCode: string, dto: StaffDto, db: Db = this.prisma) {
        await this.assertBuildings(companyCode, dto.buildingIds, db);
        await this.assertEmailFree(companyCode, dto.email, undefined, db);

        // The code is read again on the retry, so a double click gets EMP-0008 instead of an error
        return withCodeRetry(async () => {
            const used = await db.staff.findMany({ where: { company: { code: companyCode } }, select: { employeeId: true } });
            return inTransaction(db, async (tx) => {
                const staff = await tx.staff.create({
                    data: {
                        ...toData(dto),
                        employeeId: nextCode("EMP-", 4, used.map((s) => s.employeeId)),
                        company: { connect: { code: companyCode } },
                        buildings: { connect: dto.buildingIds.map((id) => ({ id })) },
                    },
                });
                await this.audit.log(tx, {
                    companyId: staff.companyId,
                    action: "CREATE",
                    entityType: AUDIT_ENTITY.staff,
                    entityId: staff.id,
                    entityCode: staff.employeeId,
                    summary: `Added staff member ${staff.name} (${staff.employeeId})`,
                });
                return staff;
            });
        }, undefined, !isTransaction(db));
    }

    // Edits a staff member (the employee ID never changes); "set" replaces the building list
    async update(companyCode: string, id: string, dto: StaffDto) {
        const current = await this.findInCompany(companyCode, id);
        await this.assertBuildings(companyCode, dto.buildingIds);
        await this.assertEmailFree(companyCode, dto.email, id);

        // What changed (buildings by code; ID numbers are masked by the audit redact list)
        const before = await this.prisma.staff.findUnique({ where: { id }, include: { buildings: { select: { id: true, code: true } } } });
        const changes = diffChanges(before, toData(dto));
        const oldIds = (before?.buildings ?? []).map((b) => b.id).sort();
        if (oldIds.join() !== [...new Set(dto.buildingIds)].sort().join()) {
            const codes = await this.prisma.building.findMany({ where: { id: { in: dto.buildingIds } }, select: { code: true }, orderBy: { code: "asc" } });
            changes.buildings = { from: (before?.buildings ?? []).map((b) => b.code).sort(), to: codes.map((b) => b.code) };
        }

        return withUniqueCheck(
            () =>
                this.prisma.$transaction(async (tx) => {
                    const staff = await tx.staff.update({
                        where: { id },
                        data: { ...toData(dto), buildings: { set: dto.buildingIds.map((b) => ({ id: b })) } },
                    });
                    if (Object.keys(changes).length) {
                        await this.audit.log(tx, { action: "UPDATE", entityType: AUDIT_ENTITY.staff, entityId: id, entityCode: current.employeeId, summary: `Edited staff member ${staff.name}`, changes });
                    }
                    return staff;
                }),
            "This email is already used by another staff member",
        );
    }

    // Activate / deactivate (e.g. left the company). Deactivating also locks their login;
    // activating does NOT restore it ("Give portal access" does).
    async setStatus(companyCode: string, id: string, status: "ACTIVE" | "INACTIVE") {
        const staff = await this.findInCompany(companyCode, id);
        return this.prisma.$transaction(async (tx) => {
            if (status === "INACTIVE" && staff.userId) await this.portal.lock(tx, staff.userId);
            const updated = await tx.staff.update({ where: { id }, data: { status } });
            await this.audit.log(tx, {
                action: "STATUS_CHANGE",
                entityType: AUDIT_ENTITY.staff,
                entityId: id,
                entityCode: staff.employeeId,
                summary: `${status === "ACTIVE" ? "Activated" : "Deactivated"} staff member ${staff.name}${status === "INACTIVE" && staff.userId ? " — portal login locked" : ""}`,
                changes: { status: { from: staff.status, to: status } },
            });
            return updated;
        });
    }

    // Deletes a staff member — not while they have ANY work order (their name is in its history)
    async remove(companyCode: string, id: string) {
        const staff = await this.findInCompany(companyCode, id);
        const workOrders = await this.prisma.workOrder.count({ where: { assignees: { some: { id } } } });
        if (workOrders > 0) {
            throw new ConflictException(`${staff.name} has ${workOrders} work order(s) — deactivate instead of deleting`);
        }
        // Named on PPM plans (Maintenance table, read only — no module code imported)
        const plans = await this.prisma.ppmPlan.findMany({ where: { assignees: { some: { id } } }, select: { planNumber: true }, orderBy: { planNumber: "asc" } });
        if (plans.length > 0) {
            const list = plans.slice(0, 3).map((p) => p.planNumber).join(", ") + (plans.length > 3 ? "…" : "");
            throw new ConflictException(`${staff.name} is assigned to ${plans.length} PPM plan(s) (${list}) — remove them from the plans or deactivate instead`);
        }
        await this.prisma.$transaction(async (tx) => {
            if (staff.userId) await this.portal.lock(tx, staff.userId); // the login stays, inactive
            await tx.staff.delete({ where: { id } });
            await this.audit.log(tx, { action: "DELETE", entityType: AUDIT_ENTITY.staff, entityId: id, entityCode: staff.employeeId, summary: `Deleted staff member ${staff.name}` });
        });
        return { ok: true };
    }

    // ---------- Portal access (login) — rules live once in PortalAccessService ----------

    // Gives the staff member a login (staff must be ACTIVE). Returns the activation token, or null when re-activated.
    async grantPortalAccess(companyCode: string, id: string, roleId: string) {
        const staff = await this.prisma.staff.findFirst({
            where: { id, company: { code: companyCode } },
            select: {
                name: true, email: true, phone: true, jobTitle: true, idType: true, idNumber: true, status: true, companyId: true, employeeId: true,
                buildings: { select: { id: true } },
                user: { select: { id: true, status: true, passwordHash: true } },
            },
        });
        if (!staff) throw new NotFoundException("Staff member not found");
        if (staff.status !== "ACTIVE") throw new BadRequestException("Activate this staff member first");

        return this.portal.grant(
            companyCode,
            { ...staff, label: "staff member", buildingIds: staff.buildings.map((b) => b.id) },
            roleId,
            (tx, userId) => tx.staff.update({ where: { id }, data: { userId } }),
            { entityType: AUDIT_ENTITY.staff, entityId: id, entityCode: staff.employeeId, name: staff.name },
        );
    }

    // New activation link for a login that was never activated
    async resendPortalLink(companyCode: string, id: string) {
        const staff = await this.findInCompany(companyCode, id);
        return this.portal.resendLink(staff.userId, { entityType: AUDIT_ENTITY.staff, entityId: id, entityCode: staff.employeeId, name: staff.name });
    }

    // The login becomes INACTIVE and stays linked (its name stays on work orders and activity)
    async removePortalAccess(companyCode: string, currentUserId: string, id: string) {
        const staff = await this.findInCompany(companyCode, id);
        return this.portal.remove(staff, currentUserId, { entityType: AUDIT_ENTITY.staff, entityId: id, entityCode: staff.employeeId, name: staff.name });
    }

    // ---------- Private helpers ----------

    // Staff member of this company by id (from the URL) → 404 if missing
    private async findInCompany(companyCode: string, id: string) {
        const staff = await this.prisma.staff.findFirst({
            where: { id, company: { code: companyCode } },
            select: { id: true, name: true, userId: true, employeeId: true, status: true },
        });
        if (!staff) throw new NotFoundException("Staff member not found");
        return staff;
    }

    // Every building id from the BODY must belong to this company → 400
    private async assertBuildings(companyCode: string, buildingIds: string[], db: Db = this.prisma) {
        const ids = [...new Set(buildingIds)];
        if (ids.length === 0) return;
        const found = await db.building.count({ where: { id: { in: ids }, company: { code: companyCode } } });
        if (found !== ids.length) throw new BadRequestException("One or more buildings are not in your company");
    }

    // Email is unique per company when given (except this staff member when editing)
    private async assertEmailFree(companyCode: string, email?: string | null, exceptId?: string, db: Db = this.prisma) {
        if (!email) return;
        const taken = await db.staff.findFirst({
            where: { company: { code: companyCode }, email: email.toLowerCase(), ...(exceptId ? { id: { not: exceptId } } : {}) },
            select: { id: true },
        });
        if (taken) throw new ConflictException(`Email "${email}" is already used by another staff member`);
    }
}

// Body → database fields (empty → null, emails lower-case)
function toData(dto: StaffDto) {
    return {
        name: dto.name,
        jobTitle: dto.jobTitle,
        department: dto.department,
        phone: dto.phone,
        email: dto.email ? dto.email.toLowerCase() : null,
        idType: dto.idType || null,
        idNumber: dto.idNumber || null,
        skills: [...new Set(dto.skills)],
    };
}
