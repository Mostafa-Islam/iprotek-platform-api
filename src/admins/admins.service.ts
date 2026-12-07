/**
 * File: src/admins/admins.service.ts
 * Purpose: Admins (users) of the logged-in user's company:
 *          list, create (pending + activation link), edit, change status, resend link, delete.
 *          Never returns passwordHash.
 */
import { BadRequestException, ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import { ACTIVATION_LINK_MS, hashToken, newToken } from "../auth/token.util.js";
import { PrismaService } from "../prisma/prisma.service.js";
import type { AdminDto } from "./admin.schema.js";

@Injectable()
export class AdminsService {
    constructor(private readonly prisma: PrismaService) { }

    // ---------- Read ----------

    // Admins with their role id and building ids (select = only safe fields)
    findAll(companyCode: string) {
        return this.prisma.user.findMany({
            where: { company: { code: companyCode } },
            orderBy: { name: "asc" },
            select: {
                id: true,
                name: true,
                email: true,
                jobTitle: true,
                phone: true,
                idType: true,
                idNumber: true,
                roleId: true,
                tags: true,
                status: true,
                updatedAt: true,
                lastLoginAt: true,
                buildings: { select: { id: true } },
                staff: { select: { employeeId: true } }, // linked staff member → "Staff" badge
                resident: { select: { unit: { select: { number: true } } } }, // linked resident → "Resident" badge
            },
        });
    }

    // ---------- Create ----------

    async create(companyCode: string, dto: AdminDto) {
        const { roleId, buildingIds, ...data } = dto;
        const email = dto.email.toLowerCase();

        await this.assertEmailFree(email);
        await this.assertCompanyRelations(companyCode, roleId, buildingIds);

        // One-time activation link
        const token = newToken();

        const user = await this.prisma.user.create({
            data: {
                ...data,
                email,
                status: "PENDING", // becomes ACTIVE when they set a password
                activationTokenHash: hashToken(token),
                activationExpiresAt: new Date(Date.now() + ACTIVATION_LINK_MS),
                company: { connect: { code: companyCode } },
                role: { connect: { id: roleId } },
                buildings: { connect: buildingIds.map((id) => ({ id })) },
            },
            select: { id: true },
        });

        // The plain token is returned only this once (to build the link)
        return { id: user.id, activationToken: token };
    }

    // ---------- Edit ----------

    async update(companyCode: string, currentUserId: string, id: string, dto: AdminDto) {
        const admin = await this.findInCompany(companyCode, id);
        const { roleId, buildingIds, ...data } = dto;
        const email = dto.email.toLowerCase();

        // Changing your own role could remove your own access by mistake
        if (id === currentUserId && roleId !== admin.roleId) {
            throw new BadRequestException("You can't change your own role");
        }

        await this.assertEmailFree(email, id);
        await this.assertCompanyRelations(companyCode, roleId, buildingIds);

        await this.prisma.user.update({
            where: { id },
            data: {
                ...data,
                email,
                role: { connect: { id: roleId } },
                // "set" replaces the whole building list with the new one
                buildings: { set: buildingIds.map((buildingId) => ({ id: buildingId })) },
            },
        });

        return { ok: true };
    }

    // ---------- Row actions ----------

    // Activate / deactivate. You can't change yourself (avoids locking yourself out).
    async setStatus(companyCode: string, currentUserId: string, id: string, status: "ACTIVE" | "INACTIVE") {
        if (id === currentUserId) throw new BadRequestException("You can't change your own status");

        const admin = await this.findInCompany(companyCode, id);

        // Without a password the account can't be used → must activate through the link
        if (status === "ACTIVE" && !admin.passwordHash) {
            throw new BadRequestException("This admin hasn't set a password yet — resend the activation link");
        }

        await this.prisma.user.update({ where: { id }, data: { status } });
        return { ok: true };
    }

    // New link for a pending admin; the old link stops working (its hash is replaced)
    async resendActivation(companyCode: string, id: string) {
        const admin = await this.findInCompany(companyCode, id);
        if (admin.status !== "PENDING") throw new BadRequestException("Only pending admins need an activation link");

        const token = newToken();
        await this.prisma.user.update({
            where: { id },
            data: {
                activationTokenHash: hashToken(token),
                activationExpiresAt: new Date(Date.now() + ACTIVATION_LINK_MS),
            },
        });

        return { activationToken: token };
    }

    // Delete for good. You can't delete yourself.
    async remove(companyCode: string, currentUserId: string, id: string) {
        if (id === currentUserId) throw new BadRequestException("You can't delete your own account");

        await this.findInCompany(companyCode, id);
        await this.prisma.user.delete({ where: { id } });
        return { ok: true };
    }

    // ---------- Checks shared by create / edit ----------

    // 404 unless the admin exists AND belongs to this company
    private async findInCompany(companyCode: string, id: string) {
        const admin = await this.prisma.user.findFirst({
            where: { id, company: { code: companyCode } },
            select: { id: true, roleId: true, status: true, passwordHash: true },
        });
        if (!admin) throw new NotFoundException("Admin not found");
        return admin;
    }

    // Email is the login name → unique across the whole platform (except this admin when editing)
    private async assertEmailFree(email: string, exceptId?: string) {
        const other = await this.prisma.user.findUnique({ where: { email }, select: { id: true } });
        if (other && other.id !== exceptId) throw new ConflictException(`Email "${email}" is already used`);
    }

    // The role and every building must belong to this company
    private async assertCompanyRelations(companyCode: string, roleId: string, buildingIds: string[]) {
        const role = await this.prisma.role.findFirst({
            where: { id: roleId, company: { code: companyCode } },
            select: { id: true },
        });
        if (!role) throw new BadRequestException("Role not found");

        const owned = await this.prisma.building.count({
            where: { id: { in: buildingIds }, company: { code: companyCode } },
        });
        if (owned !== buildingIds.length) throw new BadRequestException("Unknown building selected");
    }
}