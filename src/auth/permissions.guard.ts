/**
 * File: src/auth/permissions.guard.ts
 * Purpose: Runs last on every route. If the route has @RequirePermission (company) or
 *          @RequirePlatformPermission (Super Admin portal), checks it against the permissions the
 *          PortalGuard loaded from the database for this request (company role, support mode or
 *          platform role) — so role changes apply immediately (no re-login).
 */
import { type CanActivate, type ExecutionContext, ForbiddenException, Injectable, UnauthorizedException } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import type { AuthRequest } from "./auth.types.js";
import { PLATFORM_PERMISSION_KEY } from "./portal.decorators.js";
import { PERMISSION_KEY } from "./require-permission.decorator.js";

@Injectable()
export class PermissionsGuard implements CanActivate {
    constructor(private readonly reflector: Reflector) { }

    canActivate(context: ExecutionContext): boolean {
        // Permission set on the method (or the whole controller)
        const read = (key: string) => this.reflector.getAllAndOverride<string | undefined>(key, [context.getHandler(), context.getClass()]);
        const required = read(PERMISSION_KEY) ?? read(PLATFORM_PERMISSION_KEY);
        if (!required) return true;

        const request = context.switchToHttp().getRequest<AuthRequest>();
        if (!request.user) throw new UnauthorizedException("Login required");

        // Loaded by PortalGuard ("*" = everything)
        const permissions = request.access?.permissions ?? [];
        if (permissions.includes("*") || permissions.includes(required)) return true;
        throw new ForbiddenException(`You don't have permission: ${required}`);
    }
}
