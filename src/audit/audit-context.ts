/**
 * File: src/audit/audit-context.ts
 * Purpose: Per-request context for the audit log (CORE), with Node's built-in AsyncLocalStorage (no package).
 *          A middleware (AuditModule) runs every request inside its own store, so AuditService.log() can read
 *          who is logged in (request.user, set later by AuthGuard) and the IP WITHOUT passing them through
 *          every service. The resolved actor is cached in the store → at most one database read per request.
 *          No request (PPM scheduler, seed) → no store: callers pass the actor explicitly (SYSTEM_ACTOR).
 */
import { AsyncLocalStorage } from "node:async_hooks";
import type { NextFunction, Response } from "express";
import type { AuthRequest } from "../auth/auth.types.js";
import type { AuditActor } from "./audit.types.js";

export type AuditRequestContext = {
    request: AuthRequest;
    ip: string | null;
    actor?: Promise<AuditActor>; // cache: resolved on the first log of the request
};

export const auditContext = new AsyncLocalStorage<AuditRequestContext>();

// Work for somebody without a request of theirs (Step 44: the WhatsApp job answers a resident): the same services and audit rows as if
// they had done it themselves. userId null = known only by phone
export function runAs<T>(who: { type: "RESIDENT" | "STAFF"; userId: string | null; name: string; companyId: string; companyCode: string }, work: () => Promise<T>): Promise<T> {
    const user = { sub: who.userId ?? "", email: "", companyId: who.companyId, companyCode: who.companyCode };
    return auditContext.run({ request: { user } as AuthRequest, ip: null, actor: Promise.resolve({ type: who.type, id: who.userId, name: who.name }) }, work);
}

// The client IP (informational only).
// The API is called by the Next server, so the socket address is the Next server's. The browser's IP comes in
// X-Forwarded-For, which is trusted ONLY when TRUST_PROXY is set (the API is reachable only through Next).
export function clientIp(request: AuthRequest, trustProxy = !!process.env.TRUST_PROXY): string | null {
    if (trustProxy) {
        const forwarded = request.headers["x-forwarded-for"];
        const first = (Array.isArray(forwarded) ? forwarded[0] : forwarded)?.split(",")[0]?.trim();
        if (first) return first.slice(0, 64);
    }
    return request.socket?.remoteAddress?.slice(0, 64) ?? null;
}

// Middleware: the rest of the request (guards, controller, services) runs inside this store
export function auditContextMiddleware(request: AuthRequest, _response: Response, next: NextFunction) {
    auditContext.run({ request, ip: clientIp(request) }, next);
}
