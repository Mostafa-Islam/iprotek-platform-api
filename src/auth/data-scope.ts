/**
 * File: src/auth/data-scope.ts
 * Purpose: Data scope of the logged-in user (CORE, reusable by every module) — which records they see:
 *          - all      → every record of the company
 *          - assigned → records in the admin's buildings (User.buildings)
 *          - own      → the user's own records; each module decides what that means
 *                       (work orders: assigned to my staff record · work requests: sent by me)
 *          actor(userId) loads the scope + permissions + staff id + name in one query;
 *          scopeWhere() turns the scope into a Prisma filter with a per-module mapping;
 *          allowsBuilding() checks a building used in a write.
 *          Records outside the scope are treated as "not found" (404) by the services.
 *          iProtek staff inside a company (support visit): scope "all", permissions of the visit's mode,
 *          name "<name> (iProtek support)" in timelines and stock movements.
 */
import { Injectable, UnauthorizedException } from "@nestjs/common";
import { PrismaService } from "../prisma/prisma.service.js";
import { supportPermissions } from "./platform-permissions.js";

export type DataScope =
    | { kind: "all" }
    | { kind: "assigned"; buildingIds: string[] }
    | { kind: "own"; userId: string; staffId: string | null }; // staffId null = no staff record

// Who is acting: used for scope, extra permission checks inside a service, and activity names
export type Actor = {
    userId: string;
    name: string;
    staffId: string | null;
    permissions: string[];
    scope: DataScope;
};

// true if the actor's role has this permission ("*" = everything)
export const actorCan = (actor: Actor, permission: string) => actor.permissions.includes("*") || actor.permissions.includes(permission);

// Who "own" refers to: the login, and its staff record when there is one
export type Owner = { userId: string; staffId: string | null };

// Scope → Prisma "where" of one module. Example (work orders):
//   scopeWhere(scope, { byBuildings: (ids) => ({ buildingId: { in: ids } }),
//                       byOwn: ({ staffId }) => (staffId ? { assignees: { some: { id: staffId } } } : { id: { in: [] } }) })
export function scopeWhere<W>(scope: DataScope, map: { byBuildings: (ids: string[]) => W; byOwn: (owner: Owner) => W }): W | undefined {
    if (scope.kind === "assigned") return map.byBuildings(scope.buildingIds);
    if (scope.kind === "own") return map.byOwn({ userId: scope.userId, staffId: scope.staffId });
    return undefined; // all → no extra filter
}

// May a write use this building? ("own" is limited by assignment, not by building)
export const allowsBuilding = (scope: DataScope, buildingId: string) => scope.kind !== "assigned" || scope.buildingIds.includes(buildingId);

@Injectable()
export class DataScopeService {
    constructor(private readonly prisma: PrismaService) { }

    // One query: role (scope + permissions), buildings, staff record
    async actor(userId: string): Promise<Actor> {
        const user = await this.prisma.user.findUnique({
            where: { id: userId },
            select: {
                name: true,
                status: true,
                platformRole: true, // iProtek staff → support visit
                role: { select: { scope: true, enabled: true, permissions: true } },
                buildings: { select: { id: true } },
                staff: { select: { id: true } },
            },
        });
        if (!user) throw new UnauthorizedException("User no longer exists");

        // iProtek staff: only through their open support visit (one at a time; the PortalGuard checked it)
        if (user.platformRole) {
            const session = await this.prisma.supportSession.findFirst({
                where: { platformUserId: userId, endedAt: null, expiresAt: { gt: new Date() } },
                orderBy: { startedAt: "desc" },
                select: { mode: true },
            });
            if (!session) return { userId, name: user.name, staffId: null, permissions: [], scope: { kind: "own", userId: "", staffId: null } };
            return { userId, name: `${user.name} (iProtek support)`, staffId: null, permissions: supportPermissions(session.mode), scope: { kind: "all" } };
        }

        const staffId = user.staff?.id ?? null;
        // Same rule as PermissionsGuard: inactive user or disabled role → nothing
        const active = user.status === "ACTIVE" && !!user.role?.enabled;
        const scopeKind = active ? user.role!.scope : "own";

        const scope: DataScope =
            scopeKind === "all"
                ? { kind: "all" }
                : scopeKind === "assigned"
                  ? { kind: "assigned", buildingIds: user.buildings.map((b) => b.id) }
                  : { kind: "own", userId: active ? userId : "", staffId: active ? staffId : null }; // "" matches nothing

        return { userId, name: user.name, staffId, permissions: active ? user.role!.permissions : [], scope };
    }
}
