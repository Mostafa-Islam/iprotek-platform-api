/**
 * File: src/auth/auth.guard.ts
 * Purpose: Runs before EVERY route (registered globally).
 *          Checks "Authorization: Bearer <token>"; no/invalid token → 401.
 *          Routes marked @Public() are skipped.
 */
import { type CanActivate, type ExecutionContext, Injectable, UnauthorizedException } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { JwtService } from "@nestjs/jwt";
import type { AuthRequest, JwtPayload } from "./auth.types.js";
import { IS_PUBLIC_KEY } from "./public.decorator.js";

@Injectable()
export class AuthGuard implements CanActivate {
    constructor(
        private readonly jwt: JwtService,
        private readonly reflector: Reflector,
    ) { }

    async canActivate(context: ExecutionContext): Promise<boolean> {
        // @Public() on the method or the controller → no login needed
        const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
            context.getHandler(),
            context.getClass(),
        ]);
        if (isPublic) return true;

        // Read "Bearer <token>" from the header
        const request = context.switchToHttp().getRequest<AuthRequest>();
        const [type, token] = request.headers.authorization?.split(" ") ?? [];
        if (type !== "Bearer" || !token) throw new UnauthorizedException("Login required");

        // Verify signature + expiry, then attach the user to the request
        try {
            request.user = await this.jwt.verifyAsync<JwtPayload>(token);
        } catch {
            throw new UnauthorizedException("Session expired, please log in again");
        }

        return true;
    }
}