/**
 * File: src/privileges/cards/cards.service.ts
 * Purpose: Residents' privilege cards (Step 44).
 *          - automatic cards: syncResident() gives, changes or ends ONE resident's card by the tier rules (tier-rules.ts). Called when
 *            somebody moves (StayEventRegistry, same transaction), after a tier change and once a day (privileges.job.ts). A card given
 *            by hand is never changed by it, and one the office ended isn't given back. An expired automatic card is replaced while the
 *            rule still fits
 *          - by hand: give, end (reason), renew, new QR (version + 1: every QR shown before stops working)
 *          - one current card per resident: the resident row is locked first; also a partial unique index
 *          - the yearly rent comes from Leasing through the core ModuleLinks (no module → a rent rule fits nobody)
 */
import { BadRequestException, ConflictException, Injectable, NotFoundException, type OnModuleInit } from "@nestjs/common";
import { AuditService } from "../../audit/audit.service.js";
import { AUDIT_ENTITY, SYSTEM_ACTOR } from "../../audit/audit.types.js";
import { DataScopeService } from "../../auth/data-scope.js";
import { nextCode } from "../../common/codes.js";
import type { AuditAction, PrivilegeCard, Prisma } from "../../generated/prisma/client.js";
import { ModuleLinks } from "../../module-links/module-links.js";
import { PrismaService } from "../../prisma/prisma.service.js";
import { StayEventRegistry } from "../../residents/stay-events.js";
import { SettingsService } from "../../settings/settings.service.js";
import { SubscriptionsService } from "../../subscriptions/subscriptions.service.js";
import { cardScope, day, privilegeClock, toDay, toNum, type Clock, type Tx } from "../privilege-context.js";
import type { CardFilterDto, GiveCardDto } from "../privilege.schema.js";
import { cardState, pickTier, validUntil, type TierRule } from "../tiers/tier-rules.js";

const LIST_LIMIT = 500;
const MOVED_OUT = "Moved out";
const INCLUDE = { tier: { select: { name: true, color: true } }, building: { select: { name: true } } } satisfies Prisma.PrivilegeCardInclude;
type Row = Prisma.PrivilegeCardGetPayload<{ include: typeof INCLUDE }>;

const toRow = (c: Row, today: string) => ({
    id: c.id,
    code: c.code,
    tierId: c.tierId,
    tierName: c.tier.name,
    tierColor: c.tier.color,
    residentId: c.residentId,
    residentName: c.residentName,
    unitNumber: c.unitNumber,
    buildingName: c.building?.name ?? null,
    source: c.source,
    validFrom: day(c.validFrom),
    validUntil: day(c.validUntil),
    state: cardState({ validUntil: day(c.validUntil), endedAt: c.endedAt }, today),
    endReason: c.endReason,
    createdAt: c.createdAt,
});

type Person = { id: string; name: string; type: Parameters<typeof pickTier>[1]["type"]; buildingId: string; unitId: string; unitNumber: string };

@Injectable()
export class CardsService implements OnModuleInit {
    constructor(
        private readonly prisma: PrismaService,
        private readonly audit: AuditService,
        private readonly scopes: DataScopeService,
        private readonly settings: SettingsService,
        private readonly subscriptions: SubscriptionsService,
        private readonly stays: StayEventRegistry, // core: moves
        private readonly links: ModuleLinks, // core: the rent of a lease
    ) { }

    onModuleInit() {
        // Moves of companies with this module: the card follows in the same transaction. Bulk imports wait for the daily run
        this.stays.register(async (tx, event) => {
            if (event.bulk || !event.stay.residentId || !(await this.subscriptions.hasModule(event.companyCode, "privileges"))) return;
            // Moving to another unit = "moved-out" then "moved-in": the first one must not end the card
            const stillHere = event.kind === "moved-out" && (await tx.resident.count({ where: { id: event.stay.residentId, status: { not: "INACTIVE" } } })) > 0;
            if (stillHere) return;
            const clock = await privilegeClock(this.prisma, this.settings, event.companyCode);
            await this.syncResident(tx, clock, await this.rules(tx, clock.companyId), event.stay.residentId, null);
        });
    }

    // ---------- Office ----------

    async findAll(companyCode: string, userId: string, f: CardFilterDto) {
        const actor = await this.scopes.actor(userId);
        const { today } = await privilegeClock(this.prisma, this.settings, companyCode);
        const text = f.search ? { contains: f.search, mode: "insensitive" as const } : null;
        const state: Prisma.PrivilegeCardWhereInput = f.state === "ended" ? { endedAt: { not: null } } : f.state === "valid" ? { endedAt: null, validUntil: { gte: toDay(today) } } : f.state === "expired" ? { endedAt: null, validUntil: { lt: toDay(today) } } : {};
        const rows = await this.prisma.privilegeCard.findMany({
            where: { AND: [{ company: { code: companyCode } }, cardScope(actor.scope), state, f.tierId ? { tierId: f.tierId } : {}, f.buildingId ? { buildingId: f.buildingId } : {}, text ? { OR: [{ code: text }, { residentName: text }, { unitNumber: text }] } : {}] },
            orderBy: [{ createdAt: "desc" }, { id: "asc" }],
            take: LIST_LIMIT,
            include: INCLUDE,
        });
        return { rows: rows.map((r) => toRow(r, today)), truncated: rows.length === LIST_LIMIT };
    }

    // Residents who can get a card by hand, active tiers, buildings (the privileges pages use only this)
    async formOptions(companyCode: string, userId: string) {
        const { scope } = await this.scopes.actor(userId);
        const company = { code: companyCode };
        const mine = scope.kind === "assigned" ? { in: scope.buildingIds } : undefined;
        const [tiers, buildings, areas, stays] = await Promise.all([
            this.prisma.privilegeTier.findMany({ where: { company, status: "ACTIVE" }, orderBy: { rank: "desc" }, select: { id: true, name: true, color: true } }),
            this.prisma.building.findMany({ where: { company, ...(mine ? { id: mine } : {}) }, orderBy: { name: "asc" }, select: { id: true, name: true } }),
            this.prisma.unit.findMany({ where: { company, category: "AREA", ...(mine ? { buildingId: mine } : {}) }, orderBy: [{ building: { name: "asc" } }, { number: "asc" }], select: { id: true, number: true, type: true, buildingId: true } }),
            this.prisma.residentStay.findMany({ where: { company, movedOutOn: null, resident: { is: { status: "ACTIVE" } }, ...(mine ? { buildingId: mine } : {}) }, orderBy: [{ unit: { number: "asc" } }, { residentName: "asc" }], select: { residentId: true, residentName: true, buildingId: true, unit: { select: { number: true } } } }),
        ]);
        return { tiers, buildings, areas, residents: stays.map((s) => ({ id: s.residentId!, name: s.residentName, unitNumber: s.unit.number, buildingId: s.buildingId })), scopeAll: scope.kind === "all" };
    }

    async give(companyCode: string, userId: string, dto: GiveCardDto) {
        const actor = await this.scopes.actor(userId);
        const clock = await privilegeClock(this.prisma, this.settings, companyCode);
        const tier = await this.prisma.privilegeTier.findFirst({ where: { id: dto.tierId, companyId: clock.companyId, status: "ACTIVE" } });
        if (!tier) throw new BadRequestException("Choose an active card tier");
        const until = dto.validUntil ?? validUntil(clock.today, tier.validMonths);
        if (until < clock.today) throw new BadRequestException("The last day has already passed");
        return this.prisma.$transaction(async (tx) => {
            const person = await this.person(tx, clock.companyId, dto.residentId);
            if (!person || (actor.scope.kind === "assigned" && !actor.scope.buildingIds.includes(person.buildingId)) || actor.scope.kind === "own") throw new BadRequestException("This resident doesn't live in a unit now");
            const current = await tx.privilegeCard.findFirst({ where: { residentId: person.id, endedAt: null } });
            if (current) await this.end(tx, current, `Replaced by a ${tier.name} card`);
            const card = await this.issue(tx, clock, person, tier, until, "MANUAL", { id: actor.userId, name: actor.name });
            await this.log(tx, card, "CREATE", `Gave ${person.name} the ${tier.name} card ${card.code}${current ? ` (instead of ${current.code})` : ""}`, person);
            return { id: card.id, code: card.code };
        });
    }

    // Ended by the office: marked as "by hand", so the automatic rules don't give it back (the office can give a new one)
    async endByOffice(companyCode: string, userId: string, id: string, reason: string) {
        const card = await this.find(companyCode, userId, id);
        await this.prisma.$transaction(async (tx) => {
            await this.end(tx, card, reason);
            await tx.privilegeCard.update({ where: { id: card.id }, data: { source: "MANUAL" } });
            await this.log(tx, card, "STATUS_CHANGE", `Ended card ${card.code} of ${card.residentName}: ${reason}`);
        });
        return { ok: true };
    }

    async renew(companyCode: string, userId: string, id: string, until: string) {
        const card = await this.find(companyCode, userId, id);
        const { today } = await privilegeClock(this.prisma, this.settings, companyCode);
        if (until < today) throw new BadRequestException("The last day has already passed");
        await this.change(card, { validUntil: toDay(until) }, `Card ${card.code} is valid until ${until}`, { validUntil: { from: day(card.validUntil), to: until } });
        return { ok: true };
    }

    // Lost phone, a shared screenshot: every QR and code shown before stops working
    async newQr(companyCode: string, userId: string, id: string) {
        const card = await this.find(companyCode, userId, id);
        await this.change(card, { tokenVersion: { increment: 1 } }, `Made a new QR code for card ${card.code} — older ones stop working`);
        return { ok: true };
    }

    // ---------- Automatic cards ----------

    // Everyone who lives here now or still has a card → how many cards changed
    async syncCompany(companyCode: string): Promise<number> {
        const clock = await privilegeClock(this.prisma, this.settings, companyCode);
        const rules = await this.rules(this.prisma, clock.companyId);
        const current = await this.prisma.residentStay.findMany({ where: { companyId: clock.companyId, movedOutOn: null, resident: { is: { status: "ACTIVE" } } }, select: { residentId: true } });
        const holders = await this.prisma.privilegeCard.findMany({ where: { companyId: clock.companyId, endedAt: null, residentId: { not: null } }, select: { residentId: true } });
        const ids = [...new Set([...current, ...holders].map((r) => r.residentId!))];
        const rents = await this.rents(companyCode, clock.companyId, ids, rules);
        let changed = 0;
        for (const id of ids) if (await this.prisma.$transaction((tx) => this.syncResident(tx, clock, rules, id, rents))) changed++;
        // A resident who was deleted: the card ends too
        const orphans = await this.prisma.privilegeCard.updateMany({ where: { companyId: clock.companyId, endedAt: null, residentId: null }, data: { endedAt: new Date(), endReason: "The resident was deleted" } });
        return changed + orphans.count;
    }

    // rents = null: read this resident's rent now (a move)
    private async syncResident(tx: Tx, clock: Clock, rules: TierRule[], residentId: string, rents: Map<string, number> | null): Promise<boolean> {
        const person = await this.person(tx, clock.companyId, residentId);
        const card = await tx.privilegeCard.findFirst({ where: { residentId, endedAt: null } });
        if (!person) {
            if (!card) return false;
            await this.end(tx, card, MOVED_OUT);
            await this.log(tx, card, "STATUS_CHANGE", `Card ${card.code} of ${card.residentName} ended: moved out`, undefined, true);
            return true;
        }
        if (card?.source === "MANUAL") {
            if (card.unitNumber === person.unitNumber && card.buildingId === person.buildingId) return false;
            await tx.privilegeCard.update({ where: { id: card.id }, data: { unitNumber: person.unitNumber, buildingId: person.buildingId } });
            return true;
        }
        if (!card) {
            // The office ended the last card on purpose → no automatic one
            const last = await tx.privilegeCard.findFirst({ where: { residentId }, orderBy: { endedAt: "desc" }, select: { source: true, endReason: true } });
            if (last?.source === "MANUAL" && last.endReason !== MOVED_OUT) return false;
        }
        const rent = rents ?? (await this.rents((await tx.company.findUniqueOrThrow({ where: { id: clock.companyId }, select: { code: true } })).code, clock.companyId, [residentId], rules, tx));
        const tier = pickTier(rules, { type: person.type, buildingId: person.buildingId, yearlyRent: rent.get(residentId) ?? null });
        const expired = card && cardState({ validUntil: day(card.validUntil), endedAt: null }, clock.today) === "expired";
        if (card && tier?.id === card.tierId && !expired) {
            if (card.unitNumber === person.unitNumber && card.buildingId === person.buildingId) return false;
            await tx.privilegeCard.update({ where: { id: card.id }, data: { unitNumber: person.unitNumber, buildingId: person.buildingId } });
            return true;
        }
        if (!card && !tier) return false;
        if (card) await this.end(tx, card, tier ? (expired ? "Renewed" : "New tier") : "No longer eligible");
        if (tier) {
            const full = await tx.privilegeTier.findUniqueOrThrow({ where: { id: tier.id } });
            const fresh = await this.issue(tx, clock, person, full, validUntil(clock.today, tier.validMonths), "AUTO", null);
            await this.log(tx, fresh, "CREATE", `${person.name} got the ${full.name} card ${fresh.code} automatically${card ? ` (instead of ${card.code})` : ""}`, person, true);
        } else await this.log(tx, card!, "STATUS_CHANGE", `Card ${card!.code} of ${person.name} ended: no automatic tier fits`, person, true);
        return true;
    }

    private async rules(db: PrismaService | Tx, companyId: string): Promise<TierRule[]> {
        const rows = await db.privilegeTier.findMany({ where: { companyId, automatic: true, status: "ACTIVE" }, include: { autoBuildings: { select: { id: true } } } });
        return rows.map((t) => ({ id: t.id, rank: t.rank, status: t.status, automatic: t.automatic, autoTypes: t.autoTypes, autoBuildingIds: t.autoBuildings.map((b) => b.id), autoMinRent: toNum(t.autoMinRent), validMonths: t.validMonths }));
    }

    // Only asked when a tier needs it
    private async rents(companyCode: string, companyId: string, residentIds: string[], rules: TierRule[], tx?: Tx): Promise<Map<string, number>> {
        if (!rules.some((r) => r.autoMinRent !== null)) return new Map();
        return (await (await this.links.get("leasing", companyCode))?.yearlyRents(companyId, residentIds, tx)) ?? new Map<string, number>();
    }

    // ---------- Shared writes ----------

    // Locks the resident (one card at a time) and reads where they live now; null = nobody living here
    private async person(tx: Tx, companyId: string, residentId: string): Promise<Person | null> {
        await tx.$queryRaw`SELECT id FROM "Resident" WHERE id = ${residentId} FOR UPDATE`;
        const stay = await tx.residentStay.findFirst({ where: { residentId, companyId, movedOutOn: null }, select: { type: true, buildingId: true, unitId: true, unit: { select: { number: true } } } });
        const resident = await tx.resident.findFirst({ where: { id: residentId, companyId, status: "ACTIVE" }, select: { id: true, name: true } });
        return stay && resident ? { ...resident, type: stay.type, buildingId: stay.buildingId, unitId: stay.unitId, unitNumber: stay.unit.number } : null;
    }

    private async issue(tx: Tx, clock: Clock, p: Person, tier: { id: string }, until: string, source: "AUTO" | "MANUAL", by: { id: string; name: string } | null): Promise<PrivilegeCard> {
        // One number at a time per company (cards are also made inside moves, where a retry isn't possible)
        await tx.$queryRaw`SELECT id FROM "Company" WHERE id = ${clock.companyId} FOR NO KEY UPDATE`;
        const [last] = await tx.$queryRaw<{ n: number | null }[]>`SELECT max(CAST(substring("code" from 5) AS integer)) AS n FROM "PrivilegeCard" WHERE "companyId" = ${clock.companyId}`;
        return tx.privilegeCard.create({
            data: {
                companyId: clock.companyId,
                code: nextCode("PRV-", 6, last?.n ? [`PRV-${last.n}`] : []),
                tierId: tier.id,
                residentId: p.id,
                residentName: p.name,
                unitNumber: p.unitNumber,
                buildingId: p.buildingId,
                source,
                validFrom: toDay(clock.today),
                validUntil: toDay(until),
                createdById: by?.id ?? null,
                createdByName: by?.name ?? SYSTEM_ACTOR.name,
            },
        });
    }

    private async end(tx: Tx, card: { id: string }, reason: string) {
        const done = await tx.privilegeCard.updateMany({ where: { id: card.id, endedAt: null }, data: { endedAt: new Date(), endReason: reason } });
        if (done.count === 0) throw new ConflictException("This card has already ended — reload the page");
    }

    private async change(card: PrivilegeCard, data: Prisma.PrivilegeCardUpdateManyMutationInput, summary: string, changes?: Record<string, { from: unknown; to: unknown }>) {
        await this.prisma.$transaction(async (tx) => {
            const done = await tx.privilegeCard.updateMany({ where: { id: card.id, endedAt: null, updatedAt: card.updatedAt }, data });
            if (done.count === 0) throw new ConflictException("Someone changed this card — reload the page and try again");
            await this.log(tx, card, "UPDATE", summary, undefined, false, changes);
        });
    }

    private async find(companyCode: string, userId: string, id: string): Promise<PrivilegeCard> {
        const actor = await this.scopes.actor(userId);
        const card = await this.prisma.privilegeCard.findFirst({ where: { AND: [{ id, company: { code: companyCode } }, cardScope(actor.scope)] } });
        if (!card) throw new NotFoundException("Card not found");
        if (card.endedAt) throw new ConflictException("This card has already ended");
        return card;
    }

    private log(tx: Tx, card: PrivilegeCard, action: AuditAction, summary: string, p?: Person, system = false, changes?: Record<string, { from: unknown; to: unknown }>) {
        return this.audit.log(tx, {
            companyId: card.companyId,
            action,
            entityType: AUDIT_ENTITY.privilegeCard,
            entityId: card.id,
            entityCode: card.code,
            summary,
            changes,
            places: p ? [{ buildingId: p.buildingId, unitId: p.unitId }] : [{ buildingId: card.buildingId }],
            ...(system ? { actor: SYSTEM_ACTOR } : {}),
        });
    }
}
