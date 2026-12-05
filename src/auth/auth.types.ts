/**
 * File: src/auth/auth.types.ts
 * Purpose: Shapes shared by the auth code: what is inside the token,
 *          and a request that carries the logged-in user.
 */
import type { Request } from "express";

// Data stored inside the JWT (readable by anyone, so no secrets here)
export type JwtPayload = {
    sub: string;                // user id
    email: string;
    companyId: string | null;   // null = platform admin
    companyCode: string | null;
};

// Express request after AuthGuard has checked the token
export type AuthRequest = Request & { user?: JwtPayload };