/**
 * File: src/auth/portal.guard.ts
 * Purpose: Runs after AuthGuard on every route: keeps the portals apart and loads what the token may do.
 *          - platform token → only @PlatformRoute() / @AnyPortal() routes (company routes → 403 "Open a company…");
 *            the platform user must be ACTIVE with a platform role (else 401)
 *          - company / support token on a @PlatformRoute() → 403
 *          - company token → the company must be ACTIVE (suspended → 401 with a clear message, so the browser
 *            goes back to the login page, which shows the same message)
 *          - support token → its SupportSession must be open (not ended / expired, same user and company,
 *            platform user ACTIVE) else 401; READ_ONLY → only GET; every request is logged (SupportAction,
 *            method + path + status, no bodies) — also the ones refused by the next guards
 *          The permissions found here go on request.access for PermissionsGuard (one read per request).
 */
import { type CanActivate, type ExecutionContext, ForbiddenException, Injectable, Logger, UnauthorizedException } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import type { Response } from "express";
import { PrismaService } from "../prisma/prisma.service.js";
import { tokenKind, type AuthRequest } from "./auth.types.js";
import { PLATFORM_ROLE_PERMISSIONS, supportPermissions } from "./platform-permissions.js";
import { ANY_PORTAL_KEY, PLATFORM_ROUTE_KEY } from "./portal.decorators.js";
import { IS_PUBLIC_KEY } from "./public.decorator.js";

// Shown on the login page too (AuthService.login)
export const SUSPENDED_MESSAGE = "Your company's account is suspended — please contact iProtek";

@Injectable()
export class PortalGuard implements CanActivate {
    private readonly logger = new Logger(PortalGuard.name);

    constructor(
        private readonly reflector: Reflector,
        private readonly prisma: PrismaService,
    ) { }

    async canActivate(context: ExecutionContext): Promise<boolean> {
        const flag = (key: string) => this.reflector.getAllAndOverride<boolean>(key, [context.getHandler(), context.getClass()]) ?? false;
        if (flag(IS_PUBLIC_KEY)) return true;

        const request = context.switchToHttp().getRequest<AuthRequest>();
        const user = request.user;
        if (!user) throw new UnauthorizedException("Login required");
        const kind = tokenKind(user);
        const platformRoute = flag(PLATFORM_ROUTE_KEY);

        // ---------- Platform token (Super Admin portal) ----------
        if (kind === "platform") {
            const account = await this.prisma.user.findUnique({
                where: { id: user.sub },
                select: { status: true, platformRole: true, companyId: true },
            });
            if (!account || account.status !== "ACTIVE" || !account.platformRole || account.companyId) {
                throw new UnauthorizedException("Your iProtek account is not active");
            }
            request.access = { permissions: [...PLATFORM_ROLE_PERMISSIONS[account.platformRole]] };
            if (platformRoute || flag(ANY_PORTAL_KEY)) return true;
            throw new ForbiddenException("Open a company from the Super Admin portal first");
        }

        // ---------- Support token ("Enter company") ----------
        if (kind === "support") {
            const session = await this.prisma.supportSession.findUnique({
                where: { id: user.sessionId ?? "" },
                select: {
                    id: true, platformUserId: true, companyId: true, mode: true, endedAt: true, expiresAt: true,
                    platformUser: { select: { status: true, platformRole: true } },
                },
            });
            const open =
                !!session &&
                session.platformUserId === user.sub &&
                session.companyId === user.companyId &&
                !session.endedAt &&
                session.expiresAt > new Date() &&
                session.platformUser?.status === "ACTIVE" &&
                !!session.platformUser.platformRole;
            if (!session || !open) {
                throw new UnauthorizedException("Your support session has ended — open the company again from the Super Admin portal");
            }

            // Log this request when its answer is sent (status included, also for refusals below / in later guards)
            this.logWhenDone(context, session.id);

            // A support token is not a platform token
            if (platformRoute) throw new ForbiddenException("This page is for iProtek staff only");

            request.access = { permissions: supportPermissions(session.mode) };
            if (session.mode === "READ_ONLY" && request.method !== "GET" && request.method !== "HEAD") {
                throw new ForbiddenException("Read-only support access — you can look but not change anything");
            }
            return true;
        }

        // ---------- Company token ----------
        // Company users never reach the Super Admin routes
        if (platformRoute) throw new ForbiddenException("This page is for iProtek staff only");

        const account = await this.prisma.user.findUnique({
            where: { id: user.sub },
            select: { status: true, role: { select: { enabled: true, permissions: true } }, company: { select: { status: true } } },
        });
        if (!account) throw new UnauthorizedException("User no longer exists");
        if (account.company?.status === "INACTIVE") throw new UnauthorizedException(SUSPENDED_MESSAGE);

        // Inactive user or disabled role → no permissions at all
        request.access = { permissions: account.status === "ACTIVE" && account.role?.enabled ? account.role.permissions : [] };
        return true;
    }

    // One SupportAction row per request of a support visit (path without the query string; no bodies)
    private logWhenDone(context: ExecutionContext, sessionId: string) {
        const request = context.switchToHttp().getRequest<AuthRequest>();
        const response = context.switchToHttp().getResponse<Response>();
        const path = request.originalUrl.split("?")[0].slice(0, 300);
        response.once("finish", () => {
            this.prisma.supportAction
                .create({ data: { sessionId, method: request.method, path, statusCode: response.statusCode } })
                .catch((e: unknown) => this.logger.error(`Support log failed: ${String(e)}`));
        });
    }
}
