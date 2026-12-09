/**
 * File: src/roles/roles.service.ts
 * Purpose: Roles of the logged-in user's company: list, create, edit, delete.
 *          Locked (system) roles can't be changed; roles in use can't be deleted.
 *          Every change writes an audit row with the same transaction (AuditService; permissions diff).
 */
import { BadRequestException, ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import { diffChanges } from "../audit/audit-redact.js";
import { AuditService } from "../audit/audit.service.js";
import { AUDIT_ENTITY } from "../audit/audit.types.js";
import { PrismaService } from "../prisma/prisma.service.js";
import type { CreateRoleDto, UpdateRoleDto } from "./role.schema.js";

@Injectable()
export class RolesService {
    constructor(
        private readonly prisma: PrismaService,
        private readonly audit: AuditService, // core audit log
    ) { }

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
        await this.assertNameFree(companyCode, dto.name);

        return this.prisma.$transaction(async (tx) => {
            const role = await tx.role.create({
                // connect by the unique company code → no extra query for the company id
                data: { ...dto, company: { connect: { code: companyCode } } },
                select: { id: true },
            });
            await this.audit.log(tx, {
                action: "CREATE",
                entityType: AUDIT_ENTITY.role,
                entityId: role.id,
                entityCode: dto.name,
                summary: `Created role ${dto.name} (scope ${dto.scope}, ${dto.permissions.length} permission(s))`,
            });
            return role;
        });
    }

    // Edit any fields (Edit form) or only "enabled" (Enable / Disable menu)
    async update(companyCode: string, id: string, dto: UpdateRoleDto) {
        const role = await this.findEditable(companyCode, id);
        if (dto.name) await this.assertNameFree(companyCode, dto.name, id);

        // Readable summary: enable / disable, or what changed (+ permissions added / removed)
        const changes = diffChanges(role, dto);
        const added = dto.permissions?.filter((p) => !role.permissions.includes(p)) ?? [];
        const removed = dto.permissions ? role.permissions.filter((p) => !dto.permissions!.includes(p)) : [];
        const onlyEnabled = Object.keys(changes).length === 1 && "enabled" in changes;
        const summary = onlyEnabled
            ? `${dto.enabled ? "Enabled" : "Disabled"} role ${role.name}`
            : `Edited role ${role.name}${added.length || removed.length ? ` (+${added.length} / -${removed.length} permission(s))` : ""}`;

        await this.prisma.$transaction(async (tx) => {
            await tx.role.update({ where: { id }, data: dto });
            if (Object.keys(changes).length) {
                await this.audit.log(tx, {
                    action: onlyEnabled ? "STATUS_CHANGE" : "UPDATE",
                    entityType: AUDIT_ENTITY.role,
                    entityId: id,
                    entityCode: dto.name ?? role.name,
                    summary,
                    changes,
                });
            }
        });
        return { ok: true };
    }

    async remove(companyCode: string, id: string) {
        const role = await this.findEditable(companyCode, id);

        // Don't leave admins without a role by accident
        if (role._count.users > 0) {
            throw new ConflictException(`This role is used by ${role._count.users} admin(s) — move them to another role first`);
        }

        await this.prisma.$transaction(async (tx) => {
            await tx.role.delete({ where: { id } });
            await this.audit.log(tx, { action: "DELETE", entityType: AUDIT_ENTITY.role, entityId: id, entityCode: role.name, summary: `Deleted role ${role.name}` });
        });
        return { ok: true };
    }

    // Role of this company that isn't a locked system role (404 / 400 otherwise)
    private async findEditable(companyCode: string, id: string) {
        const role = await this.prisma.role.findFirst({
            where: { id, company: { code: companyCode } },
            select: {
                id: true, name: true, description: true, enabled: true, scope: true, permissions: true, locked: true,
                _count: { select: { users: true } },
            },
        });
        if (!role) throw new NotFoundException("Role not found");
        if (role.locked) throw new BadRequestException("System roles can't be changed");
        return role;
    }

    // Role names are unique per company (except this role when editing)
    private async assertNameFree(companyCode: string, name: string, exceptId?: string) {
        const other = await this.prisma.role.findFirst({
            where: { name, company: { code: companyCode }, ...(exceptId ? { NOT: { id: exceptId } } : {}) },
            select: { id: true },
        });
        if (other) throw new ConflictException(`Role "${name}" already exists`);
    }
}