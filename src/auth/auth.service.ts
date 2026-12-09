/**
 * File: src/auth/auth.service.ts
 * Purpose: Login (email + password → JWT), current user profile (with the company time zone from
 *          General settings — every role needs it to show times, even without settings.view — and the
 *          company's modules), and account activation for new admins / portal logins (set password from a
 *          one-time link).
 *          Three kinds of user in /auth/me: company user, platform user (Super Admin portal) and a platform
 *          user inside a company (support visit).
 */
import { ForbiddenException, Injectable, NotFoundException, UnauthorizedException } from "@nestjs/common";
import { JwtService } from "@nestjs/jwt";
import { compare, hash } from "bcryptjs";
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

        // Remember the last login time
        await this.prisma.user.update({ where: { id: user.id }, data: { lastLoginAt: new Date() } });

        // What goes inside the token
        const payload: JwtPayload = {
            sub: user.id,
            email: user.email,
            companyId: user.companyId,
            companyCode: user.company?.code ?? null,
            kind: user.companyId ? "company" : "platform",
        };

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
                company: { select: { code: true, name: true } },
                role: { select: { name: true, scope: true, permissions: true } },
                staff: { select: { id: true } }, // staff portal login → "My work orders"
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
                ...base, company: null, role: null, staffId: null, support: null,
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
                platform: null,
                support: {
                    sessionId: session.id, mode: session.mode, reason: session.reason, expiresAt: session.expiresAt,
                    companyId: session.company.id,
                },
            };
        }

        // ---------- Company user ----------
        const { company, role, staff } = user;
        return {
            ...base,
            company: company && (await this.companyInfo(company.code, company.name)),
            role,
            staffId: staff?.id ?? null,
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

        await this.prisma.user.update({
            where: { id: user.id },
            data: {
                passwordHash: await hash(password, 10),
                status: "ACTIVE",
                activationTokenHash: null,
                activationExpiresAt: null,
            },
        });

        return { ok: true };
    }

    // Pending user with this token and a link that hasn't expired, otherwise 404
    private async findPendingByToken(token: string) {
        const user = await this.prisma.user.findUnique({
            where: { activationTokenHash: hashToken(token) },
            select: { id: true, name: true, email: true, status: true, activationExpiresAt: true },
        });

        const expired = !user?.activationExpiresAt || user.activationExpiresAt < new Date();
        if (!user || user.status !== "PENDING" || expired) {
            throw new NotFoundException("This link is invalid or has expired");
        }

        return user;
    }
}