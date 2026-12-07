/**
 * File: src/auth/auth.service.ts
 * Purpose: Login (email + password → JWT), current user profile (with the company time zone from
 *          General settings — every role needs it to show times, even without settings.view),
 *          and account activation for new admins / portal logins (set password from a one-time link).
 */
import { Injectable, NotFoundException, UnauthorizedException } from "@nestjs/common";
import { JwtService } from "@nestjs/jwt";
import { compare, hash } from "bcryptjs";
import { PrismaService } from "../prisma/prisma.service.js";
import { SettingsService } from "../settings/settings.service.js";
import type { JwtPayload } from "./auth.types.js";
import { hashToken } from "./token.util.js";

@Injectable()
export class AuthService {
    constructor(
        private readonly prisma: PrismaService,
        private readonly jwt: JwtService,
        private readonly settings: SettingsService, // core: company time zone
    ) { }

    // ---------- Login ----------

    async login(email: string, password: string) {
        const user = await this.prisma.user.findUnique({
            where: { email: email.toLowerCase() },
            include: { company: { select: { code: true, name: true } } },
        });

        // Only active users with a password can log in (pending = not activated yet).
        // Same message for every failure, so attackers can't tell which emails exist.
        const valid =
            user && user.status === "ACTIVE" && user.passwordHash && (await compare(password, user.passwordHash));
        if (!user || !valid) throw new UnauthorizedException("Wrong email or password");

        // Remember the last login time
        await this.prisma.user.update({ where: { id: user.id }, data: { lastLoginAt: new Date() } });

        // What goes inside the token
        const payload: JwtPayload = {
            sub: user.id,
            email: user.email,
            companyId: user.companyId,
            companyCode: user.company?.code ?? null,
        };

        return {
            accessToken: await this.jwt.signAsync(payload),
            user: { id: user.id, name: user.name, email: user.email, company: user.company },
        };
    }

    // ---------- Current user ----------

    // Fresh user data from the database (name, company, role) for the topbar and sidebar
    async me(userId: string) {
        const user = await this.prisma.user.findUnique({
            where: { id: userId },
            select: {
                id: true,
                name: true,
                email: true,
                company: { select: { code: true, name: true } },
                role: { select: { name: true, scope: true, permissions: true } },
                staff: { select: { id: true } }, // staff portal login → "My work orders"
            },
        });

        // User deleted after the token was issued → treat as logged out
        if (!user) throw new UnauthorizedException("User no longer exists");
        const { staff, company, ...rest } = user;
        const timeZone = company ? (await this.settings.getSetting(company.code, "general")).timezone : null;
        return { ...rest, company: company && { ...company, timeZone }, staffId: staff?.id ?? null };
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