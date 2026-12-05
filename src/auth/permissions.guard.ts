/**
 * File: src/auth/permissions.guard.ts
 * Purpose: Runs after AuthGuard on every route. If the route has @RequirePermission,
 *          loads the user's role from the database and checks it.
 *          Reads the DB each time, so role changes apply immediately (no re-login).
 */
import {
    type CanActivate,
    type ExecutionContext,
    ForbiddenException,
    Injectable,
    UnauthorizedException,
} from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { PrismaService } from "../prisma/prisma.service.js";
import type { AuthRequest } from "./auth.types.js";
import { PERMISSION_KEY } from "./require-permission.decorator.js";

@Injectable()
export class PermissionsGuard implements CanActivate {
    constructor(
        private readonly reflector: Reflector,
        private readonly prisma: PrismaService,
    ) { }

    async canActivate(context: ExecutionContext): Promise<boolean> {
        // Permission set on the method (or the whole controller)
        const required = this.reflector.getAllAndOverride<string | undefined>(PERMISSION_KEY, [
            context.getHandler(),
            context.getClass(),
        ]);
        if (!required) return true;

        const { user } = context.switchToHttp().getRequest<AuthRequest>();
        if (!user) throw new UnauthorizedException("Login required");

        // Current status + role from the database
        const account = await this.prisma.user.findUnique({
            where: { id: user.sub },
            select: { status: true, role: { select: { enabled: true, permissions: true } } },
        });

        // Inactive user or disabled role → no permissions at all
        const permissions =
            account?.status === "ACTIVE" && account.role?.enabled ? account.role.permissions : [];

        if (permissions.includes("*") || permissions.includes(required)) return true;

        throw new ForbiddenException(`You don't have permission: ${required}`);
    }
}