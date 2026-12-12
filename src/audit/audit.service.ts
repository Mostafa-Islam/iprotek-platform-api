/**
 * File: src/audit/audit.service.ts
 * Purpose: Writes the audit log (CORE). ONE method for everybody: log(db, entry).
 *          - Call it INSIDE the transaction of the change (pass the same `tx` / `db`): a rolled-back change
 *            (or an import preview, which always rolls back) leaves no audit row.
 *          - Who did it comes from the request (audit-context.ts), resolved once per request:
 *              company token  → STAFF (login of a staff record), RESIDENT (login of a resident) or ADMIN
 *              support token  → SUPPORT "<name> (iProtek support)" + the support visit id
 *              platform token → PLATFORM "<name> (iProtek)" (companyId must be passed: the token has none)
 *            Without a request (PPM scheduler) the caller passes `actor` (SYSTEM_ACTOR) explicitly.
 *          - `changes` always go through redactChanges(): secrets dropped, ID numbers masked, size capped.
 *          - `places` → buildingIds / unitIds (unique, no empties): the unit / building history reads them.
 *          Reads are never logged. Modules may call this (core); core never imports module code.
 */
import { Injectable } from "@nestjs/common";
import type { Prisma } from "../generated/prisma/client.js";
import { tokenKind, type JwtPayload } from "../auth/auth.types.js";
import type { Db } from "../common/db.js";
import { PrismaService } from "../prisma/prisma.service.js";
import { auditContext } from "./audit-context.js";
import type { PlaceIds } from "./audit-labels.js";
import { redactChanges } from "./audit-redact.js";
import type { AuditActor, AuditEntry } from "./audit.types.js";

@Injectable()
export class AuditService {
    constructor(private readonly prisma: PrismaService) { }

    // Writes one audit row with `db` (the caller's transaction, or the shared client)
    async log(db: Db | Prisma.TransactionClient, entry: AuditEntry) {
        const actor = entry.actor ?? (await this.requestActor());
        const companyId = entry.companyId ?? auditContext.getStore()?.request.user?.companyId;
        if (!companyId) throw new Error(`Audit log "${entry.summary}": no company (pass companyId on platform routes)`);

        const changes = redactChanges(entry.changes);
        await db.auditLog.create({
            data: {
                companyId,
                actorType: actor.type,
                actorId: actor.id,
                actorName: actor.name.slice(0, 200),
                action: entry.action,
                entityType: entry.entityType,
                entityId: entry.entityId ?? null,
                entityCode: entry.entityCode?.slice(0, 100) ?? null,
                summary: entry.summary.slice(0, 500),
                ...(changes ? { changes: changes as Prisma.InputJsonValue } : {}),
                supportSessionId: actor.supportSessionId ?? null,
                ip: actor.type === "SYSTEM" ? null : (auditContext.getStore()?.ip ?? null), // System has no IP
                ...placeColumns(entry.places),
            },
        });
    }

    // Logs several rows (same rules as log)
    async logMany(db: Db | Prisma.TransactionClient, entries: AuditEntry[]) {
        for (const entry of entries) await this.log(db, entry);
    }

    // ---------- Who is acting (cached per request) ----------

    // The logged-in user of this request; the first call reads the database, the next ones reuse it
    private requestActor(): Promise<AuditActor> {
        const store = auditContext.getStore();
        const user = store?.request.user;
        if (!store || !user) return Promise.reject(new Error("Audit log outside a logged-in request: pass an explicit actor (e.g. SYSTEM_ACTOR)"));
        store.actor ??= this.loadActor(user);
        return store.actor;
    }

    // Token → actor type and name (one query: name + staff / resident link)
    async loadActor(user: JwtPayload): Promise<AuditActor> {
        const account = await this.prisma.user.findUnique({
            where: { id: user.sub },
            select: { name: true, staff: { select: { id: true } }, resident: { select: { id: true } } },
        });
        const name = account?.name ?? user.email;
        const kind = tokenKind(user);
        if (kind === "support") return { type: "SUPPORT", id: user.sub, name: `${name} (iProtek support)`, supportSessionId: user.sessionId ?? null };
        if (kind === "platform") return { type: "PLATFORM", id: user.sub, name: `${name} (iProtek)` };
        return { type: account?.staff ? "STAFF" : account?.resident ? "RESIDENT" : "ADMIN", id: user.sub, name };
    }
}

// Places of an entry → the two array columns (each id once; a level-only place still counts for its building)
export function placeColumns(places: PlaceIds[] | undefined): { buildingIds: string[]; unitIds: string[] } {
    const ids = (pick: (p: PlaceIds) => string | null | undefined) => [...new Set((places ?? []).map(pick).filter((id): id is string => !!id))];
    return { buildingIds: ids((p) => p.buildingId), unitIds: ids((p) => p.unitId) };
}
