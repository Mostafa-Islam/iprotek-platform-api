/**
 * File: src/roles/roles.service.ts
 * Purpose: Roles of the logged-in user's company: list, create, enable/disable, delete.
 *          Locked (system) roles can't be changed; roles in use can't be deleted.
 */
import { BadRequestException, ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import { PrismaService } from "../prisma/prisma.service.js";
import type { CreateRoleDto } from "./role.schema.js";

@Injectable()
export class RolesService {
    constructor(private readonly prisma: PrismaService) { }

    // Roles with how many admins use each one; system roles first
    async findAll(companyCode: string) {
        const roles = await this.prisma.role.findMany({
            where: { company: { code: companyCode } },
            orderBy: [{ locked: "desc" }, { name: "asc" }],
            include: { _count: { select: { users: true } } },
        });

        return roles.map(({ _count, ...role }) => ({ ...role, adminCount: _count.users }));
    }

    async create(companyCode: string, dto: CreateRoleDto) {
        // Role names are unique per company
        const exists = await this.prisma.role.findFirst({
            where: { name: dto.name, company: { code: companyCode } },
            select: { id: true },
        });
        if (exists) throw new ConflictException(`Role "${dto.name}" already exists`);

        return this.prisma.role.create({
            // connect by the unique company code → no extra query for the company id
            data: { ...dto, company: { connect: { code: companyCode } } },
            select: { id: true },
        });
    }

    // Disabled role = its admins have no permissions (checked by PermissionsGuard)
    async setEnabled(companyCode: string, id: string, enabled: boolean) {
        await this.findEditable(companyCode, id);
        await this.prisma.role.update({ where: { id }, data: { enabled } });
        return { ok: true };
    }

    async remove(companyCode: string, id: string) {
        const role = await this.findEditable(companyCode, id);

        // Don't leave admins without a role by accident
        if (role._count.users > 0) {
            throw new ConflictException(`This role is used by ${role._count.users} admin(s) — move them to another role first`);
        }

        await this.prisma.role.delete({ where: { id } });
        return { ok: true };
    }

    // Role of this company that isn't a locked system role (404 / 400 otherwise)
    private async findEditable(companyCode: string, id: string) {
        const role = await this.prisma.role.findFirst({
            where: { id, company: { code: companyCode } },
            select: { id: true, locked: true, _count: { select: { users: true } } },
        });
        if (!role) throw new NotFoundException("Role not found");
        if (role.locked) throw new BadRequestException("System roles can't be changed");
        return role;
    }
}