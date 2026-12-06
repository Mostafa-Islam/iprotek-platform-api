/**
 * File: src/staff/staff.service.ts
 * Purpose: Staff (technicians, security, cleaners…) of the company — CORE, not inside a module:
 *          Maintenance assigns work orders to them, TimeTec TA will sync attendance later.
 *          Rules:
 *          - employee ID (EMP-0001) generated here, unique per company (one automatic retry on a race)
 *          - email unique per company when given
 *          - every building must belong to the company (400)
 */
import { BadRequestException, ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import type { Prisma } from "../generated/prisma/client.js";
import { nextCode, withCodeRetry } from "../common/codes.js";
import { withUniqueCheck } from "../common/prisma-errors.js";
import { PrismaService } from "../prisma/prisma.service.js";
import type { StaffDto, StaffFilterDto } from "./staff.schema.js";

// Buildings read back with each staff member (names for the list)
const LIST_INCLUDE = {
    buildings: { select: { id: true, code: true, name: true }, orderBy: { code: "asc" } },
} satisfies Prisma.StaffInclude;

@Injectable()
export class StaffService {
    constructor(private readonly prisma: PrismaService) { }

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
    async create(companyCode: string, dto: StaffDto) {
        await this.assertBuildings(companyCode, dto.buildingIds);
        await this.assertEmailFree(companyCode, dto.email);

        // The code is read again on the retry, so a double click gets EMP-0008 instead of an error
        return withCodeRetry(async () => {
            const used = await this.prisma.staff.findMany({ where: { company: { code: companyCode } }, select: { employeeId: true } });
            return this.prisma.staff.create({
                data: {
                    ...toData(dto),
                    employeeId: nextCode("EMP-", 4, used.map((s) => s.employeeId)),
                    company: { connect: { code: companyCode } },
                    buildings: { connect: dto.buildingIds.map((id) => ({ id })) },
                },
            });
        });
    }

    // Edits a staff member (the employee ID never changes); "set" replaces the building list
    async update(companyCode: string, id: string, dto: StaffDto) {
        await this.findInCompany(companyCode, id);
        await this.assertBuildings(companyCode, dto.buildingIds);
        await this.assertEmailFree(companyCode, dto.email, id);

        return withUniqueCheck(
            () =>
                this.prisma.staff.update({
                    where: { id },
                    data: { ...toData(dto), buildings: { set: dto.buildingIds.map((b) => ({ id: b })) } },
                }),
            "This email is already used by another staff member",
        );
    }

    // Activate / deactivate (e.g. left the company)
    async setStatus(companyCode: string, id: string, status: "ACTIVE" | "INACTIVE") {
        await this.findInCompany(companyCode, id);
        return this.prisma.staff.update({ where: { id }, data: { status } });
    }

    // Deletes a staff member
    async remove(companyCode: string, id: string) {
        await this.findInCompany(companyCode, id);
        // TODO (Step 21): block delete while the staff member has work orders (409) — deactivate instead
        await this.prisma.staff.delete({ where: { id } });
        return { ok: true };
    }

    // ---------- Private helpers ----------

    // Staff member of this company by id (from the URL) → 404 if missing
    private async findInCompany(companyCode: string, id: string) {
        const staff = await this.prisma.staff.findFirst({ where: { id, company: { code: companyCode } }, select: { id: true } });
        if (!staff) throw new NotFoundException("Staff member not found");
        return staff;
    }

    // Every building id from the BODY must belong to this company → 400
    private async assertBuildings(companyCode: string, buildingIds: string[]) {
        const ids = [...new Set(buildingIds)];
        if (ids.length === 0) return;
        const found = await this.prisma.building.count({ where: { id: { in: ids }, company: { code: companyCode } } });
        if (found !== ids.length) throw new BadRequestException("One or more buildings are not in your company");
    }

    // Email is unique per company when given (except this staff member when editing)
    private async assertEmailFree(companyCode: string, email?: string | null, exceptId?: string) {
        if (!email) return;
        const taken = await this.prisma.staff.findFirst({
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
