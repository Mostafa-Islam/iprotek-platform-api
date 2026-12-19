/**
 * File: src/auth/auth.service.ts
 * Purpose: Login (email + password → JWT), current user profile (with the company time zone from
 *          General settings — every role needs it to show times, even without settings.view — and the
 *          company's modules), and account activation for new admins / portal logins (set password from a
 *          one-time link).
 *          Three kinds of user in /auth/me: company user, platform user (Super Admin portal) and a platform
 *          user inside a company (support visit).
 *          Audit: a SUCCESSFUL login of a company user writes a LOGIN row (failed logins are never logged — the typed
 *          email / password stay out of the log); setting the password through the activation link writes an UPDATE
 *          row without any value. Platform logins have no company log (platform audit log: to-do).
 */
import { ForbiddenException, Injectable, NotFoundException, UnauthorizedException } from "@nestjs/common";
import { JwtService } from "@nestjs/jwt";
import { compare, hash } from "bcryptjs";
import { AuditService } from "../audit/audit.service.js";
import { AUDIT_ENTITY } from "../audit/audit.types.js";
import { PrismaService } from "../prisma/prisma.service.js";
import { SettingsService } from "../settings/settings.service.js";
import { SubscriptionsService } from "../subscriptions/subscriptions.service.js";
import { tokenKind, type JwtPayload } from "./auth.types.js";
import { PLATFORM_ROLE_PERMISSIONS, supportPermissions } from "./platform-permissions.js";
import { SUSPENDED_MESSAGE } from "./portal.guard.js";
import { hashToken } from "./token.util.js";

@Injectable()
export class AuthService {
    constructor(
        private readonly prisma: PrismaService,
        private readonly jwt: JwtService,
        private readonly settings: SettingsService, // core: company time zone
        private readonly subscriptions: SubscriptionsService, // core: company modules
        private readonly audit: AuditService, // core audit log (successful logins, activation)
    ) { }

    // ---------- Login ----------

    async login(email: string, password: string) {
        const user = await this.prisma.user.findUnique({
            where: { email: email.toLowerCase() },
            include: { company: { select: { code: true, name: true, status: true } } },
        });

        // Only active users with a password can log in (pending = not activated yet).
        // A user without a company must be iProtek staff (platform role).
        // Same message for every failure, so attackers can't tell which emails exist.
        const valid =
            user &&
            user.status === "ACTIVE" &&
            user.passwordHash &&
            (user.companyId || user.platformRole) &&
            (await compare(password, user.passwordHash));
        if (!user || !valid) throw new UnauthorizedException("Wrong email or password");

        // Suspended company → refused with a clear message (only after the password matched)
        if (user.company?.status === "INACTIVE") throw new ForbiddenException(SUSPENDED_MESSAGE);

        // What goes inside the token
        const payload: JwtPayload = {
            sub: user.id,
            email: user.email,
            companyId: user.companyId,
            companyCode: user.company?.code ?? null,
            kind: user.companyId ? "company" : "platform",
        };

        // Remember the last login time; a company user's login goes into the company's audit log
        // (no token on this request yet → the actor is given explicitly)
        const actor = user.companyId ? await this.audit.loadActor(payload) : null;
        await this.prisma.$transaction(async (tx) => {
            await tx.user.update({ where: { id: user.id }, data: { lastLoginAt: new Date() } });
            if (actor && user.companyId) {
                await this.audit.log(tx, { companyId: user.companyId, actor, action: "LOGIN", entityType: AUDIT_ENTITY.user, entityId: user.id, entityCode: user.email, summary: `${user.name} logged in` });
            }
        });

        return {
            accessToken: await this.jwt.signAsync(payload),
            kind: payload.kind,
            user: { id: user.id, name: user.name, email: user.email, company: user.company && { code: user.company.code, name: user.company.name } },
        };
    }

    // ---------- Current user ----------

    // Fresh user data from the database for the topbar and sidebar:
    // name, company (time zone, modules), role permissions, and — for iProtek staff — the platform role
    // or the support visit.
    async me(token: JwtPayload) {
        const user = await this.prisma.user.findUnique({
            where: { id: token.sub },
            select: {
                id: true,
                name: true,
                email: true,
                platformRole: true,
                company: { select: { code: true, name: true, brandKey: true, appColor: true, appIconFile: true } },
                role: { select: { name: true, scope: true, permissions: true } },
                staff: { select: { id: true } }, // staff portal login → "My work orders"
                resident: { select: { id: true, status: true } }, // resident login → the resident app (Step 44)
                locale: true,
            },
        });

        // User deleted after the token was issued → treat as logged out
        if (!user) throw new UnauthorizedException("User no longer exists");
        const kind = tokenKind(token);
        const base = { id: user.id, name: user.name, email: user.email, kind };

        // ---------- Platform user in the Super Admin portal ----------
        if (kind === "platform") {
            const role = user.platformRole!; // checked by PortalGuard
            return {
                ...base, company: null, role: null, staffId: null, residentId: null, locale: null, support: null,
                platform: { role, permissions: [...PLATFORM_ROLE_PERMISSIONS[role]] },
            };
        }

        // ---------- Platform user inside a company (support visit) ----------
        if (kind === "support") {
            const session = await this.prisma.supportSession.findUniqueOrThrow({
                where: { id: token.sessionId! }, // checked by PortalGuard
                select: { id: true, mode: true, reason: true, expiresAt: true, company: { select: { id: true, code: true, name: true } } },
            });
            return {
                ...base,
                company: await this.companyInfo(session.company.code, session.company.name),
                role: {
                    name: session.mode === "FULL" ? "iProtek Support (full access)" : "iProtek Support (read-only)",
                    scope: "all" as const,
                    permissions: supportPermissions(session.mode),
                },
                staffId: null,
                residentId: null,
                locale: null,
                platform: null,
                support: {
                    sessionId: session.id, mode: session.mode, reason: session.reason, expiresAt: session.expiresAt,
                    companyId: session.company.id,
                },
            };
        }

        // ---------- Company user ----------
        const { company, role, staff, resident } = user;
        return {
            ...base,
            company: company && { ...(await this.companyInfo(company.code, company.name)), app: { key: company.brandKey, color: company.appColor, hasIcon: !!company.appIconFile } },
            role,
            staffId: staff?.id ?? null,
            residentId: resident?.status === "ACTIVE" ? resident.id : null, // moved out → no resident app
            locale: user.locale,
            platform: null,
            support: null,
        };
    }

    // Company part of /auth/me: time zone (General settings) + core and active modules
    private async companyInfo(code: string, name: string) {
        const [general, modules] = await Promise.all([this.settings.getSetting(code, "general"), this.subscriptions.allActive(code)]);
        return { code, name, timeZone: general.timezone, modules };
    }

    // ---------- Activation ----------

    // Who the link belongs to (for the "Welcome, …" page)
    async getActivation(token: string) {
        const user = await this.findPendingByToken(token);
        return { name: user.name, email: user.email };
    }

    // Sets the password and activates the account; the link stops working
    async activate(token: string, password: string) {
        const user = await this.findPendingByToken(token);

        const passwordHash = await hash(password, 10);
        const actor = user.companyId
            ? await this.audit.loadActor({ sub: user.id, email: user.email, companyId: user.companyId, companyCode: null, kind: "company" })
            : null;
        await this.prisma.$transaction(async (tx) => {
            await tx.user.update({
                where: { id: user.id },
                data: { passwordHash, status: "ACTIVE", activationTokenHash: null, activationExpiresAt: null },
            });
            // Only the fact is logged — never the password, its hash or the link
            if (actor && user.companyId) {
                await this.audit.log(tx, {
                    companyId: user.companyId,
                    actor,
                    action: "STATUS_CHANGE",
                    entityType: AUDIT_ENTITY.user,
                    entityId: user.id,
                    entityCode: user.email,
                    summary: `${user.name} activated their account (password set)`,
                    changes: { status: { from: "PENDING", to: "ACTIVE" } },
                });
            }
        });

        return { ok: true };
    }

    // Pending user with this token and a link that hasn't expired, otherwise 404
    private async findPendingByToken(token: string) {
        const user = await this.prisma.user.findUnique({
            where: { activationTokenHash: hashToken(token) },
            select: { id: true, companyId: true, name: true, email: true, status: true, activationExpiresAt: true },
        });

        const expired = !user?.activationExpiresAt || user.activationExpiresAt < new Date();
        if (!user || user.status !== "PENDING" || expired) {
            throw new NotFoundException("This link is invalid or has expired");
        }

        return user;
    }
}