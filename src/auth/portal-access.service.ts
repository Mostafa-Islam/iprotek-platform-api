/**
 * File: src/auth/portal-access.service.ts
 * Purpose: Portal access (a login) for people who are not admins — staff and residents — in ONE place.
 *          The person record (Staff / Resident) keeps a unique userId; this service creates, re-activates,
 *          re-links and locks that User:
 *          - grant: new PENDING user + 7-day activation link (login = the person's email; none → 400,
 *            used → 409), or re-activate an INACTIVE login (ACTIVE when it has a password, else a new link);
 *            ACTIVE / PENDING login → 409
 *          - resendLink: new link for a login that was never activated (400 otherwise)
 *          - lock: INACTIVE + the unused link stops working (remove access, deactivate / delete the person)
 *          The callers (StaffService, ResidentsService) find the person and link the new user id.
 *          Grant / new link / remove write a PORTAL_ACCESS audit row on the person (never the link itself).
 */
import { BadRequestException, ConflictException, Injectable } from "@nestjs/common";
import type { Prisma } from "../generated/prisma/client.js";
import { withUniqueCheck } from "../common/prisma-errors.js";
import { AuditService } from "../audit/audit.service.js";
import { PrismaService } from "../prisma/prisma.service.js";
import { newActivation } from "./token.util.js";

// What the service needs to know about the person
export type PortalPerson = {
    label: string; // "staff member" / "resident" (used in messages)
    name: string;
    email: string | null;
    phone: string | null;
    jobTitle?: string | null;
    idType: string | null;
    idNumber: string | null;
    companyId: string;
    buildingIds: string[]; // copied to the login (for an "assigned" role)
    user: { id: string; status: string; passwordHash: string | null } | null; // current login, if any
};

// The person record the audit row is about ("staff" + id + EMP-0001, "resident" + id + name)
export type PortalAuditTarget = { entityType: string; entityId: string; entityCode: string | null; name: string };

@Injectable()
export class PortalAccessService {
    constructor(
        private readonly prisma: PrismaService,
        private readonly audit: AuditService, // core audit log
    ) { }

    // One PORTAL_ACCESS row on the person (inside the change's transaction)
    private logAccess(tx: Prisma.TransactionClient, target: PortalAuditTarget, summary: string) {
        return this.audit.log(tx, { action: "PORTAL_ACCESS", entityType: target.entityType, entityId: target.entityId, entityCode: target.entityCode, summary });
    }

    // Gives the person a login with this role. "link" stores the new user id on the person (same transaction).
    // Returns the activation token when a link is needed (null = re-activated, no link).
    async grant(
        companyCode: string,
        person: PortalPerson,
        roleId: string,
        link: (tx: Prisma.TransactionClient, userId: string) => Promise<unknown>,
        target: PortalAuditTarget,
    ) {
        const role = await this.prisma.role.findFirst({ where: { id: roleId, company: { code: companyCode } }, select: { id: true, name: true } });
        if (!role) throw new BadRequestException("Role not found in your company");

        // Already linked: only an INACTIVE login can be given back
        if (person.user) {
            if (person.user.status !== "INACTIVE") throw new ConflictException(`${person.name} already has portal access`);
            const activation = person.user.passwordHash ? null : newActivation();
            const userId = person.user.id;
            await this.prisma.$transaction(async (tx) => {
                await tx.user.update({
                    where: { id: userId },
                    data: {
                        roleId,
                        status: activation ? "PENDING" : "ACTIVE",
                        ...(activation ? { activationTokenHash: activation.activationTokenHash, activationExpiresAt: activation.activationExpiresAt } : {}),
                    },
                });
                await this.logAccess(tx, target, `Gave portal access back to ${target.name} (${role.name})${activation ? " — activation link created" : ""}`);
            });
            return { userId: person.user.id, activationToken: activation?.token ?? null };
        }

        // New login: the email is the login name (unique on the whole platform)
        if (!person.email) throw new BadRequestException(`Add an email to this ${person.label} first — it becomes the login name`);
        const email = person.email.toLowerCase();
        const taken = await this.prisma.user.findUnique({ where: { email }, select: { id: true } });
        if (taken) throw new ConflictException(`Email "${email}" is already used by another login`);

        const activation = newActivation();
        const user = await withUniqueCheck(
            () =>
                this.prisma.$transaction(async (tx) => {
                    const created = await tx.user.create({
                        data: {
                            companyId: person.companyId,
                            roleId,
                            email,
                            name: person.name,
                            jobTitle: person.jobTitle ?? null,
                            phone: person.phone,
                            idType: person.idType,
                            idNumber: person.idNumber,
                            status: "PENDING", // ACTIVE when they set a password
                            activationTokenHash: activation.activationTokenHash,
                            activationExpiresAt: activation.activationExpiresAt,
                            buildings: { connect: person.buildingIds.map((id) => ({ id })) },
                        },
                        select: { id: true },
                    });
                    await link(tx, created.id);
                    await this.logAccess(tx, target, `Gave portal access to ${target.name} (${role.name}, login ${email}) — activation link created`);
                    return created;
                }),
            `Email "${email}" is already used by another login`,
        );
        return { userId: user.id, activationToken: activation.token };
    }

    // New activation link for a login that was never activated (the old link stops working)
    async resendLink(userId: string | null, target: PortalAuditTarget) {
        const user = userId ? await this.prisma.user.findUnique({ where: { id: userId }, select: { status: true } }) : null;
        if (user?.status !== "PENDING") throw new BadRequestException("Only a login that is not activated yet needs a new link");
        const activation = newActivation();
        await this.prisma.$transaction(async (tx) => {
            await tx.user.update({
                where: { id: userId! },
                data: { activationTokenHash: activation.activationTokenHash, activationExpiresAt: activation.activationExpiresAt },
            });
            await this.logAccess(tx, target, `New portal activation link for ${target.name}`);
        });
        return { activationToken: activation.token };
    }

    // "Remove portal access": checks, then lock (the login stays linked so history keeps the name)
    async remove(person: { name: string; userId: string | null }, currentUserId: string, target: PortalAuditTarget) {
        if (!person.userId) throw new BadRequestException(`${person.name} has no portal access`);
        if (person.userId === currentUserId) throw new BadRequestException("You can't remove your own portal access");
        await this.prisma.$transaction(async (tx) => {
            await this.lock(tx, person.userId!);
            await this.logAccess(tx, target, `Removed portal access of ${target.name}`);
        });
        return { ok: true };
    }

    // Login can't be used any more (and an unused activation link stops working)
    lock(tx: Prisma.TransactionClient, userId: string) {
        return tx.user.update({ where: { id: userId }, data: { status: "INACTIVE", activationTokenHash: null, activationExpiresAt: null } });
    }
}
