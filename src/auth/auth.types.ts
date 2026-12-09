/**
 * File: src/auth/auth.types.ts
 * Purpose: Shapes shared by the auth code: what is inside the token,
 *          and a request that carries the logged-in user.
 *          Three kinds of token:
 *            - company  → a company user (admins, staff and resident logins)
 *            - platform → an iProtek staff member in the Super Admin portal (companyId null)
 *            - support  → an iProtek staff member inside one company ("Enter company", 1 hour, logged)
 */
import type { Request } from "express";

export type TokenKind = "company" | "platform" | "support";

// Data stored inside the JWT (readable by anyone, so no secrets here)
export type JwtPayload = {
    sub: string;                // user id (support: the platform user)
    email: string;
    companyId: string | null;   // null = platform user in the Super Admin portal
    companyCode: string | null;
    kind?: TokenKind;           // missing in tokens made before Step 26 → read from companyId
    sessionId?: string;         // support only: the SupportSession
    mode?: "READ_ONLY" | "FULL"; // support only
};

// Kind of a token (old tokens have no "kind")
export const tokenKind = (p: JwtPayload): TokenKind => p.kind ?? (p.companyId ? "company" : "platform");

// What the PortalGuard found for this request (read by PermissionsGuard → one database read per request)
export type RequestAccess = { permissions: string[] };

// Express request after AuthGuard (user) and PortalGuard (access) have run
export type AuthRequest = Request & { user?: JwtPayload; access?: RequestAccess };
