/**
 * File: src/auth/current-user.decorator.ts
 * Purpose: @CurrentUser() gives a route the logged-in user (from the token).
 */
import { createParamDecorator, type ExecutionContext } from "@nestjs/common";
import type { AuthRequest, JwtPayload } from "./auth.types.js";

export const CurrentUser = createParamDecorator(
    (_data: unknown, ctx: ExecutionContext): JwtPayload | undefined =>
        ctx.switchToHttp().getRequest<AuthRequest>().user,
);