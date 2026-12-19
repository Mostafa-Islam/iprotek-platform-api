/**
 * File: src/platform/companies.service.ts
 * Purpose: Super Admin portal — companies (all of them; only platform users reach these routes):
 *          overview stats, list with filters, detail (profile, modules, usage, admins), create
 *          (code TNT-0002…, General setting with the time zone, the 5 default roles, the first admin as
 *          Full Access with a 7-day activation link, modules — ONE transaction), edit, suspend / activate,
 *          subscriptions (CompanyModule), and a new activation link for a pending admin.
 *          No hard delete (to-do).
 *          Every change is written into THAT company's audit log as PLATFORM ("<name> (iProtek)"), so the company
 *          sees who created / edited / suspended it or changed its modules (never activation links).
 */
import { BadRequestException, ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import { diffChanges } from "../audit/audit-redact.js";
import { AuditService } from "../audit/audit.service.js";
import { AUDIT_ENTITY } from "../audit/audit.types.js";
import { newActivation } from "../auth/token.util.js";
import { nextCode, withCodeRetry } from "../common/codes.js";
import type { Prisma } from "../generated/prisma/client.js";
import { PrismaService } from "../prisma/prisma.service.js";
import { createDefaultRoles } from "../roles/default-roles.js";
import { SETTINGS } from "../settings/settings.registry.js";
import { SettingsService } from "../settings/settings.service.js";
import { isModuleActive, moduleLabel, SELLABLE_MODULES } from "../subscriptions/module-list.js";
import { SubscriptionsService } from "../subscriptions/subscriptions.service.js";
import type { CompanyFilterDto, CompanyStatusDto, CreateCompanyDto, ModuleDto, UpdateCompanyDto } from "./platform.schema.js";

// "YYYY-MM-DD" → UTC-midnight date (Prisma @db.Date); null stays null
const toDate = (iso: string | null | undefined) => (iso ? new Date(`${iso}T00:00:00.000Z`) : null);

// Fields of a list row
const LIST_SELECT = {
    id: true,
    code: true,
    name: true,
    nameAr: true,
    status: true,
    createdAt: true,
    _count: { select: { users: true, buildings: true } },
} satisfies Prisma.CompanySelect;

// Also read by the Assistant module (assistant-chat.service.ts PLATFORM_KEY_SETTING): the Super Admin portal imports no module code
const ASSISTANT_KEY_SETTING = "platform.assistant";

@Injectable()
export class CompaniesService {
    constructor(
        private readonly prisma: PrismaService,
        private readonly settings: SettingsService, // time zone (General setting)
        private readonly subscriptions: SubscriptionsService, // active modules per company
        private readonly audit: AuditService, // core audit log (into the company's own log)
    ) { }

    // ---------- Read ----------

    // /platform overview: companies by status, companies per active module, logins, latest companies
    async overview() {
        const [companies, users] = await Promise.all([
            this.prisma.company.findMany({ orderBy: { createdAt: "desc" }, select: LIST_SELECT }),
            this.prisma.user.count({ where: { companyId: { not: null }, status: "ACTIVE" } }),
        ]);
        const rows = await this.withModules(companies);
        return {
            companies: { total: rows.length, active: rows.filter((c) => c.status === "ACTIVE").length, suspended: rows.filter((c) => c.status === "INACTIVE").length },
            modules: SELLABLE_MODULES.filter((m) => m.built).map((m) => ({ key: m.key, label: m.label, companies: rows.filter((c) => c.modules.includes(m.key)).length })),
            activeUsers: users,
            recent: rows.slice(0, 5),
        };
    }

    // All companies: search (code, name, Arabic name), status, active module
    async findAll(filter: CompanyFilterDto) {
        const search = filter.search;
        const companies = await this.prisma.company.findMany({
            where: {
                status: filter.status,
                ...(search && {
                    OR: [
                        { code: { contains: search, mode: "insensitive" } },
                        { name: { contains: search, mode: "insensitive" } },
                        { nameAr: { contains: search } },
                    ],
                }),
            },
            orderBy: { code: "asc" },
            select: LIST_SELECT,
        });
        const rows = await this.withModules(companies);
        return filter.module ? rows.filter((c) => c.modules.includes(filter.module!)) : rows;
    }

    // One company: profile, time zone, every sellable module (row + active today), usage, admins
    async findOne(id: string) {
        const company = await this.prisma.company.findUnique({
            where: { id },
            include: {
                modules: { include: { updatedBy: { select: { name: true } } } },
                _count: { select: { buildings: true, units: true, residents: true, staff: true, users: true, assets: true } },
            },
        });
        if (!company) throw new NotFoundException("Company not found");

        const [general, today, openWorkOrders, admins] = await Promise.all([
            this.settings.getSetting(company.code, "general"),
            this.settings.companyToday(company.code),
            this.prisma.workOrder.count({ where: { companyId: id, status: { in: ["OPEN", "IN_PROGRESS", "ON_HOLD"] } } }),
            // Admins = logins that aren't a staff member's or a resident's portal login
            this.prisma.user.findMany({
                where: { companyId: id, staff: null, resident: null },
                orderBy: { createdAt: "asc" },
                take: 50,
                select: { id: true, name: true, email: true, status: true, lastLoginAt: true, createdAt: true, role: { select: { name: true } } },
            }),
        ]);

        const { modules, _count, ...profile } = company;
        return {
            ...profile,
            timeZone: general.timezone,
            assistantKeyAllowed: await this.assistantKeyAllowed(id),
            modules: SELLABLE_MODULES.map((m) => {
                const row = modules.find((r) => r.module === m.key);
                return {
                    key: m.key,
                    label: m.label,
                    built: m.built,
                    enabled: row?.enabled ?? false,
                    startsAt: row?.startsAt ?? null,
                    expiresAt: row?.expiresAt ?? null,
                    notes: row?.notes ?? null,
                    updatedAt: row?.updatedAt ?? null,
                    updatedByName: row?.updatedBy?.name ?? null,
                    active: !!row && isModuleActive(row, today),
                };
            }),
            usage: { ..._count, openWorkOrders, portalLogins: _count.users - admins.length },
            admins: admins.map(({ role, ...a }) => ({ ...a, roleName: role?.name ?? null })),
        };
    }

    // ---------- Create ----------

    // Company + General setting (time zone) + default roles + first admin (PENDING, Full Access) + modules,
    // in ONE transaction. Returns the activation token once (the portal shows the link).
    async create(platformUserId: string, dto: CreateCompanyDto) {
        const { admin, modules, timeZone, ...profile } = dto;
        const email = admin.email.toLowerCase();
        this.assertSellable(modules);
        await this.assertEmailFree(email);
        const activation = newActivation();

        // withCodeRetry: a code race (two creates at once) is retried once with a fresh code
        const created = await withCodeRetry(() =>
            this.prisma.$transaction(async (tx) => {
                // TNT-0002… (read the highest code again on a retry)
                const codes = (await tx.company.findMany({ where: { code: { startsWith: "TNT-" } }, select: { code: true } })).map((c) => c.code);
                const company = await tx.company.create({
                    data: { ...profile, code: nextCode("TNT-", 4, codes), createdById: platformUserId },
                    select: { id: true, code: true },
                });

                // The whole General value (a partial one would be replaced by the defaults)
                await tx.companySetting.create({
                    data: { companyId: company.id, key: "general", value: { ...SETTINGS.general.defaults, timezone: timeZone } },
                });

                // 5 default roles; the first admin gets Full Access
                const fullAccess = await createDefaultRoles(tx, company.id);
                const user = await tx.user.create({
                    data: {
                        companyId: company.id,
                        roleId: fullAccess.id,
                        name: admin.name,
                        email,
                        status: "PENDING", // ACTIVE when they set a password
                        activationTokenHash: activation.activationTokenHash,
                        activationExpiresAt: activation.activationExpiresAt,
                    },
                    select: { id: true },
                });

                // Modules on from today, no end
                if (modules.length) {
                    await tx.companyModule.createMany({
                        data: modules.map((module) => ({ companyId: company.id, module, enabled: true, updatedById: platformUserId })),
                    });
                }
                await this.audit.log(tx, {
                    companyId: company.id,
                    action: "CREATE",
                    entityType: AUDIT_ENTITY.company,
                    entityId: company.id,
                    entityCode: company.code,
                    summary: `Created the company account ${profile.name} with first admin ${admin.name}${modules.length ? ` and ${modules.map(moduleLabel).join(", ")}` : ""}`,
                });
                return { ...company, adminId: user.id };
            }),
        );

        // The plain token is returned only this once (to build the link)
        return { ...created, activationToken: activation.token };
    }

    // ---------- Edit ----------

    async update(id: string, dto: UpdateCompanyDto) {
        const company = await this.findCompany(id);
        const before = await this.prisma.company.findUniqueOrThrow({ where: { id } });
        const changes = diffChanges(before, dto);
        await this.prisma.$transaction(async (tx) => {
            await tx.company.update({ where: { id }, data: dto });
            if (Object.keys(changes).length) {
                await this.audit.log(tx, { companyId: id, action: "UPDATE", entityType: AUDIT_ENTITY.company, entityId: id, entityCode: company.code, summary: "Edited the company profile", changes });
            }
        });
        return this.findOne(id);
    }

    // Suspend (reason required, checked by the schema) / activate. Suspended → its users can't log in and
    // their open sessions stop at the next request (PortalGuard).
    async setStatus(id: string, dto: CompanyStatusDto) {
        const company = await this.findCompany(id);
        if (company.status === dto.status) {
            throw new ConflictException(dto.status === "INACTIVE" ? "This company is already suspended" : "This company is already active");
        }
        await this.prisma.$transaction(async (tx) => {
            await tx.company.update({
                where: { id },
                data:
                    dto.status === "INACTIVE"
                        ? { status: "INACTIVE", suspendedAt: new Date(), suspendedReason: dto.reason }
                        : { status: "ACTIVE", suspendedAt: null, suspendedReason: null },
            });
            await this.audit.log(tx, {
                companyId: id,
                action: "STATUS_CHANGE",
                entityType: AUDIT_ENTITY.company,
                entityId: id,
                entityCode: company.code,
                summary: dto.status === "INACTIVE" ? `Suspended the company account — ${dto.reason}` : "Activated the company account again",
                changes: { status: { from: company.status, to: dto.status } },
            });
        });
        return this.findOne(id);
    }

    // Turn a sellable module on / off, with optional dates and notes. Off keeps every record and the role
    // permissions; on again restores them.
    // May this company's assistant answer with iProtek's own API key when it has none? (Step 44). Kept apart from the settings registry:
    // the company can neither see nor change it
    async setAssistantKey(platformUserId: string, id: string, allowed: boolean) {
        const company = await this.findCompany(id);
        const before = await this.assistantKeyAllowed(id);
        if (before !== allowed) {
            await this.prisma.$transaction(async (tx) => {
                await tx.companySetting.upsert({ where: { companyId_key: { companyId: id, key: ASSISTANT_KEY_SETTING } }, create: { companyId: id, key: ASSISTANT_KEY_SETTING, value: { allowed }, updatedById: platformUserId }, update: { value: { allowed }, updatedById: platformUserId } });
                await this.audit.log(tx, { companyId: id, action: "UPDATE", entityType: AUDIT_ENTITY.company, entityId: id, entityCode: company.code, summary: `iProtek's AI key is ${allowed ? "allowed" : "not allowed"} for the assistant`, changes: { assistantPlatformAccess: { from: before, to: allowed } } });
            });
        }
        return this.findOne(id);
    }

    private async assistantKeyAllowed(companyId: string): Promise<boolean> {
        const row = await this.prisma.companySetting.findUnique({ where: { companyId_key: { companyId, key: ASSISTANT_KEY_SETTING } }, select: { value: true } });
        return (row?.value as { allowed?: boolean } | undefined)?.allowed === true;
    }

    async setModule(platformUserId: string, id: string, module: string, dto: ModuleDto) {
        const company = await this.findCompany(id);
        this.assertSellable([module], dto.enabled);
        const data = {
            enabled: dto.enabled,
            startsAt: toDate(dto.startsAt),
            expiresAt: toDate(dto.expiresAt),
            notes: dto.notes,
            updatedById: platformUserId,
        };
        const before = await this.prisma.companyModule.findUnique({ where: { companyId_module: { companyId: id, module } } });
        const changes = diffChanges(before ?? { enabled: false, startsAt: null, expiresAt: null, notes: null }, { enabled: data.enabled, startsAt: data.startsAt, expiresAt: data.expiresAt, notes: data.notes ?? null });
        await this.prisma.$transaction(async (tx) => {
            await tx.companyModule.upsert({
                where: { companyId_module: { companyId: id, module } },
                create: { companyId: id, module, ...data },
                update: data,
            });
            if (Object.keys(changes).length) {
                await this.audit.log(tx, {
                    companyId: id,
                    action: "UPDATE",
                    entityType: AUDIT_ENTITY.company,
                    entityId: id,
                    entityCode: company.code,
                    summary: `${dto.enabled ? "Subscription updated" : "Turned off"}: ${moduleLabel(module)}`,
                    changes,
                });
            }
        });
        return this.findOne(id);
    }

    // New 7-day activation link for a PENDING admin of the company (no email sending yet)
    async newAdminLink(id: string, userId: string) {
        const user = await this.prisma.user.findFirst({ where: { id: userId, companyId: id }, select: { status: true, name: true, email: true } });
        if (!user) throw new NotFoundException("Admin not found");
        if (user.status !== "PENDING") throw new ConflictException("This admin has already activated their account");
        const activation = newActivation();
        await this.prisma.$transaction(async (tx) => {
            await tx.user.update({
                where: { id: userId },
                data: { activationTokenHash: activation.activationTokenHash, activationExpiresAt: activation.activationExpiresAt },
            });
            // The link itself is never logged
            await this.audit.log(tx, { companyId: id, action: "UPDATE", entityType: AUDIT_ENTITY.admin, entityId: userId, entityCode: user.email, summary: `New activation link for ${user.name}` });
        });
        return { activationToken: activation.token };
    }

    // ---------- Private helpers ----------

    private async findCompany(id: string) {
        const company = await this.prisma.company.findUnique({ where: { id }, select: { id: true, code: true, status: true } });
        if (!company) throw new NotFoundException("Company not found");
        return company;
    }

    // Module keys must be sellable (404 → 400 here: it comes from a form); turning ON needs a built module
    private assertSellable(keys: string[], turningOn = true) {
        for (const key of keys) {
            const module = SELLABLE_MODULES.find((m) => m.key === key);
            if (!module) throw new BadRequestException(`Unknown module: ${key}`);
            if (turningOn && !module.built) throw new BadRequestException(`${module.label} isn't available yet`);
        }
    }

    // Email is the login name → unique across the whole platform
    private async assertEmailFree(email: string) {
        const other = await this.prisma.user.findUnique({ where: { email }, select: { id: true } });
        if (other) throw new ConflictException("This email is already used by another account");
    }

    // List rows + the sellable modules active today (each company with its own time zone)
    private async withModules<T extends { code: string; _count: { users: number; buildings: number } }>(companies: T[]) {
        return Promise.all(
            companies.map(async ({ _count, ...c }) => ({
                ...c,
                usersCount: _count.users,
                buildingsCount: _count.buildings,
                modules: await this.subscriptions.activeModules(c.code),
            })),
        );
    }
}
