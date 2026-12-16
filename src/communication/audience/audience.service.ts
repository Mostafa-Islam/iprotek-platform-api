/**
 * File: src/communication/audience/audience.service.ts
 * Purpose: Audiences with the database (Step 42); the rules are audience-rules.ts.
 *          - resolve(): the form's audience → checked (scope → 403, places of this company → 400) and cleaned
 *          - create() / replace(): the stored audience of a record, inside the caller's transaction
 *          - homes() + countPeople(): who lives where now → the people of an audience (counts, newsletter recipients)
 *          - preview(): "N residents, M without email" before publishing / sending
 *          - audienceScope(): which records an office user sees: all → everything; assigned → only records whose EVERY place is in
 *            my buildings (like the Email log: company-wide and mixed ones need scope all); own → nothing
 */
import { BadRequestException, ForbiddenException, Injectable } from "@nestjs/common";
import type { PlaceIds } from "../../audit/audit-labels.js";
import { DataScopeService, scopeWhere, type Actor, type DataScope } from "../../auth/data-scope.js";
import type { Prisma } from "../../generated/prisma/client.js";
import { PrismaService } from "../../prisma/prisma.service.js";
import { cleanTargets, groupsToTypes, inAudience, RESIDENT_GROUPS, scopeProblem, typesToGroups, type AudienceShape, type Home } from "./audience-rules.js";
import type { AudienceDto } from "./audience.schema.js";

type Tx = Prisma.TransactionClient;

export const AUDIENCE_SELECT = {
    wholeCompany: true,
    residentTypes: true,
    targets: {
        select: {
            buildingId: true,
            levelId: true,
            unitId: true,
            building: { select: { code: true, name: true } },
            level: { select: { name: true, sortOrder: true } },
            unit: { select: { number: true } },
        },
        orderBy: [{ building: { code: "asc" } }, { level: { sortOrder: "asc" } }, { unit: { number: "asc" } }],
    },
} satisfies Prisma.AudienceSelect;
export type AudienceRow = Prisma.AudienceGetPayload<{ select: typeof AUDIENCE_SELECT }>;

// A resident who lives in the company now
export type Person = Home & { residentId: string; name: string; email: string | null; buildingName: string; unitNumber: string };

// ---------- Labels ----------

// "Pearl Tower", "Pearl Tower · Level 2", "Pearl Tower · U-0301"
const targetLabel = (t: AudienceRow["targets"][number]) => [t.building.name, t.unit?.number ?? t.level?.name].filter(Boolean).join(" · ");

// "Pearl Tower, Lusail Residence · Level 2 (+3 more) — Owners, Tenants"
export function audienceLabel(a: AudienceRow): string {
    const places = a.targets.map(targetLabel);
    const more = places.length > 2 ? ` (+${places.length - 2} more)` : "";
    const where = a.wholeCompany ? "Whole company" : places.length ? places.slice(0, 2).join(", ") + more : "Nobody";
    const groups = typesToGroups(a.residentTypes).map((g) => RESIDENT_GROUPS[g].label);
    return groups.length ? `${where} — ${groups.join(", ")}` : where;
}

// What the office pages get
export const toAudience = (a: AudienceRow) => ({
    wholeCompany: a.wholeCompany,
    groups: typesToGroups(a.residentTypes),
    targets: a.targets.map((t) => ({ buildingId: t.buildingId, levelId: t.levelId, unitId: t.unitId, label: targetLabel(t) })),
    label: audienceLabel(a),
});

// Places of the audit row (the whole company = none)
export const audiencePlaces = (a: Pick<AudienceShape, "targets">): PlaceIds[] => a.targets.map((t) => ({ buildingId: t.buildingId, unitId: t.unitId }));

// ---------- Scope ----------

export const audienceScope = (scope: DataScope): Prisma.AudienceWhereInput =>
    scopeWhere<Prisma.AudienceWhereInput>(scope, {
        byBuildings: (ids) => ({ wholeCompany: false, targets: { some: {}, every: { buildingId: { in: ids } } } }),
        byOwn: () => ({ id: { in: [] } }),
    }) ?? {};

// Residents and those without an email address
export function countPeople(audience: AudienceShape, people: Person[]) {
    const meant = people.filter((p) => inAudience(audience, p));
    return { residents: meant.length, withoutEmail: meant.filter((p) => !p.email).length };
}

@Injectable()
export class AudienceService {
    constructor(
        private readonly prisma: PrismaService,
        private readonly scopes: DataScopeService,
    ) { }

    // ---------- The form ----------

    // Buildings (with levels and units) this user may address; common areas = places for events
    async formOptions(companyCode: string, userId: string) {
        const { scope } = await this.scopes.actor(userId);
        const mine = scopeWhere<Prisma.BuildingWhereInput>(scope, { byBuildings: (ids) => ({ id: { in: ids } }), byOwn: () => ({ id: { in: [] } }) }) ?? {};
        const buildings = await this.prisma.building.findMany({
            where: { AND: [{ company: { code: companyCode } }, mine] },
            orderBy: { code: "asc" },
            select: {
                id: true,
                code: true,
                name: true,
                levels: {
                    orderBy: { sortOrder: "asc" },
                    select: { id: true, name: true, units: { orderBy: { number: "asc" }, select: { id: true, number: true, category: true, type: true } } },
                },
            },
        });
        return {
            canWholeCompany: scope.kind === "all",
            buildings: buildings.map((b) => ({
                id: b.id,
                code: b.code,
                name: b.name,
                levels: b.levels.map((l) => ({ id: l.id, name: l.name, units: l.units.filter((u) => u.category === "UNIT").map((u) => ({ id: u.id, number: u.number })) })),
                areas: b.levels.flatMap((l) => l.units.filter((u) => u.category === "AREA").map((u) => ({ id: u.id, number: u.number, type: u.type }))),
            })),
        };
    }

    async preview(companyCode: string, userId: string, dto: AudienceDto) {
        const audience = await this.resolve(companyCode, await this.scopes.actor(userId), dto);
        const { id } = await this.prisma.company.findUniqueOrThrow({ where: { code: companyCode }, select: { id: true } });
        return countPeople(audience, await this.homes(id));
    }

    // Scope first: an id outside my buildings is refused whether it exists or not
    async resolve(companyCode: string, actor: Actor, dto: AudienceDto): Promise<AudienceShape> {
        const problem = scopeProblem(actor.scope, dto);
        if (problem) throw new ForbiddenException(problem);

        const company = { code: companyCode };
        const ids = (list: (string | null)[]) => [...new Set(list.filter((x): x is string => x !== null))];
        const [buildings, levels, units] = await Promise.all([
            this.prisma.building.findMany({ where: { company, id: { in: ids(dto.targets.map((t) => t.buildingId)) } }, select: { id: true } }),
            this.prisma.level.findMany({ where: { company, id: { in: ids(dto.targets.map((t) => t.levelId)) } }, select: { id: true, buildingId: true } }),
            this.prisma.unit.findMany({ where: { company, category: "UNIT", id: { in: ids(dto.targets.map((t) => t.unitId)) } }, select: { id: true, buildingId: true, levelId: true } }),
        ]);
        const knownBuildings = new Set(buildings.map((b) => b.id));
        const levelById = new Map(levels.map((l) => [l.id, l]));
        const unitById = new Map(units.map((u) => [u.id, u]));

        const targets = dto.targets.map((t) => {
            const unit = t.unitId ? unitById.get(t.unitId) : undefined;
            const fits =
                knownBuildings.has(t.buildingId) &&
                (!t.levelId || levelById.get(t.levelId)?.buildingId === t.buildingId) &&
                (!t.unitId || (unit?.buildingId === t.buildingId && (!t.levelId || unit.levelId === t.levelId)));
            if (!fits) throw new BadRequestException("One of the chosen places doesn't exist any more — choose again");
            return { buildingId: t.buildingId, levelId: unit?.levelId ?? t.levelId, unitId: t.unitId }; // a unit brings its level
        });
        return { wholeCompany: dto.wholeCompany, residentTypes: groupsToTypes(dto.groups), targets: cleanTargets(targets) };
    }

    // ---------- Storage ----------

    async create(tx: Tx, companyId: string, a: AudienceShape): Promise<string> {
        const row = await tx.audience.create({ data: { companyId, wholeCompany: a.wholeCompany, residentTypes: a.residentTypes }, select: { id: true } });
        await this.addTargets(tx, companyId, row.id, a);
        return row.id;
    }

    async replace(tx: Tx, companyId: string, audienceId: string, a: AudienceShape) {
        await tx.audience.update({ where: { id: audienceId }, data: { wholeCompany: a.wholeCompany, residentTypes: a.residentTypes } });
        await tx.audienceTarget.deleteMany({ where: { audienceId } });
        await this.addTargets(tx, companyId, audienceId, a);
    }

    // The readable text of a stored audience (after a replace, for the audit row)
    async label(tx: Tx, audienceId: string): Promise<string> {
        const a = await tx.audience.findUniqueOrThrow({ where: { id: audienceId }, select: { wholeCompany: true, residentTypes: true } });
        const rows = await tx.audienceTarget.findMany({ where: { audienceId }, orderBy: AUDIENCE_SELECT.targets.orderBy, select: { buildingId: true, levelId: true, unitId: true } });
        // Names one table after the other (one connection); only the first two places are named
        const named = rows.slice(0, 2);
        const buildings = await tx.building.findMany({ where: { id: { in: named.map((t) => t.buildingId) } }, select: { id: true, code: true, name: true } });
        const levels = await tx.level.findMany({ where: { id: { in: named.flatMap((t) => t.levelId ?? []) } }, select: { id: true, name: true, sortOrder: true } });
        const units = await tx.unit.findMany({ where: { id: { in: named.flatMap((t) => t.unitId ?? []) } }, select: { id: true, number: true } });
        const targets = rows.map((t) => ({
            ...t,
            building: buildings.find((b) => b.id === t.buildingId) ?? { code: "", name: "" },
            level: levels.find((l) => l.id === t.levelId) ?? null,
            unit: units.find((u) => u.id === t.unitId) ?? null,
        }));
        return audienceLabel({ ...a, targets });
    }

    private async addTargets(tx: Tx, companyId: string, audienceId: string, a: AudienceShape) {
        if (a.targets.length) await tx.audienceTarget.createMany({ data: a.targets.map((t) => ({ companyId, audienceId, ...t })) });
    }

    // ---------- People ----------

    // Everybody who lives in the company now: an open stay (ACTIVE, or PENDING = invited to the app)
    async homes(companyId: string): Promise<Person[]> {
        const stays = await this.prisma.residentStay.findMany({
            where: { companyId, movedOutOn: null, residentId: { not: null } },
            select: {
                buildingId: true,
                unitId: true,
                building: { select: { name: true } },
                unit: { select: { number: true, levelId: true } },
                resident: { select: { id: true, name: true, email: true, type: true } },
            },
        });
        return stays.flatMap(({ resident: r, ...s }) =>
            r ? [{ residentId: r.id, name: r.name, email: r.email, type: r.type, buildingId: s.buildingId, levelId: s.unit.levelId, unitId: s.unitId, buildingName: s.building.name, unitNumber: s.unit.number }] : [],
        );
    }
}
