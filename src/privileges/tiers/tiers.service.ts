/**
 * File: src/privileges/tiers/tiers.service.ts
 * Purpose: Card tiers (Step 44). Company-wide reference data; name and rank unique per company (409). A tier with cards is deactivated,
 *          not deleted. After a change of the automatic rules the cards are brought up to date (CardsService.syncCompany).
 */
import { BadRequestException, ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import { diffChanges } from "../../audit/audit-redact.js";
import { AuditService } from "../../audit/audit.service.js";
import { AUDIT_ENTITY } from "../../audit/audit.types.js";
import { DataScopeService } from "../../auth/data-scope.js";
import { withUniqueCheck } from "../../common/prisma-errors.js";
import type { Prisma } from "../../generated/prisma/client.js";
import { PrismaService } from "../../prisma/prisma.service.js";
import { CardsService } from "../cards/cards.service.js";
import { toNum } from "../privilege-context.js";
import type { TierDto } from "../privilege.schema.js";

const INCLUDE = { autoBuildings: { select: { id: true, name: true } }, _count: { select: { cards: { where: { endedAt: null } } } } } satisfies Prisma.PrivilegeTierInclude;
type Row = Prisma.PrivilegeTierGetPayload<{ include: typeof INCLUDE }>;

const toRow = ({ autoBuildings, autoMinRent, _count, companyId: _c, createdById: _b, ...t }: Row) => ({ ...t, autoMinRent: toNum(autoMinRent), autoBuildings, autoBuildingIds: autoBuildings.map((b) => b.id), cardCount: _count.cards });
const CLASH = "Another tier already has this name or rank";

@Injectable()
export class TiersService {
    constructor(
        private readonly prisma: PrismaService,
        private readonly audit: AuditService,
        private readonly scopes: DataScopeService,
        private readonly cards: CardsService,
    ) { }

    async findAll(companyCode: string) {
        return (await this.prisma.privilegeTier.findMany({ where: { company: { code: companyCode } }, orderBy: { rank: "desc" }, include: INCLUDE })).map(toRow);
    }

    async create(companyCode: string, userId: string, dto: TierDto) {
        const company = await this.prisma.company.findUniqueOrThrow({ where: { code: companyCode }, select: { id: true } });
        const actor = await this.scopes.actor(userId);
        const { autoBuildingIds, ...data } = dto;
        await this.assertBuildings(company.id, autoBuildingIds);
        const tier = await withUniqueCheck(
            () =>
                this.prisma.$transaction(async (tx) => {
                    const row = await tx.privilegeTier.create({ data: { ...data, companyId: company.id, createdById: actor.userId, createdByName: actor.name, autoBuildings: { connect: autoBuildingIds.map((id) => ({ id })) } }, select: { id: true } });
                    await this.audit.log(tx, { action: "CREATE", entityType: AUDIT_ENTITY.privilegeTier, entityId: row.id, summary: `Added card tier ${dto.name}` });
                    return row;
                }),
            CLASH,
        );
        const changed = dto.automatic ? await this.cards.syncCompany(companyCode) : 0;
        return { id: tier.id, cardsChanged: changed };
    }

    async update(companyCode: string, id: string, dto: TierDto) {
        const before = await this.find(companyCode, id);
        const { autoBuildingIds, ...data } = dto;
        await this.assertBuildings(before.companyId, autoBuildingIds);
        const changes = diffChanges({ ...before, autoMinRent: toNum(before.autoMinRent) }, data);
        const old = before.autoBuildings.map((b) => b.id).sort().join();
        if (old !== [...autoBuildingIds].sort().join()) changes.buildings = { from: `${before.autoBuildings.length || "all"}`, to: `${autoBuildingIds.length || "all"}` };
        if (Object.keys(changes).length === 0) return { ok: true, cardsChanged: 0 };
        await withUniqueCheck(
            () =>
                this.prisma.$transaction(async (tx) => {
                    await tx.privilegeTier.update({ where: { id }, data: { ...data, autoBuildings: { set: autoBuildingIds.map((b) => ({ id: b })) } } });
                    await this.audit.log(tx, { action: "UPDATE", entityType: AUDIT_ENTITY.privilegeTier, entityId: id, summary: `Edited card tier ${dto.name}`, changes });
                }),
            CLASH,
        );
        return { ok: true, cardsChanged: await this.cards.syncCompany(companyCode) };
    }

    async remove(companyCode: string, id: string) {
        const tier = await this.find(companyCode, id);
        const cards = await this.prisma.privilegeCard.count({ where: { tierId: id } });
        if (cards > 0) throw new ConflictException(`${tier.name} has ${cards} card(s) — deactivate it instead of deleting`);
        await this.prisma.$transaction(async (tx) => {
            await tx.privilegeTier.delete({ where: { id } });
            await this.audit.log(tx, { action: "DELETE", entityType: AUDIT_ENTITY.privilegeTier, entityId: id, summary: `Deleted card tier ${tier.name}` });
        });
        return { ok: true };
    }

    private async find(companyCode: string, id: string) {
        const tier = await this.prisma.privilegeTier.findFirst({ where: { id, company: { code: companyCode } }, include: INCLUDE });
        if (!tier) throw new NotFoundException("Card tier not found");
        return tier;
    }

    private async assertBuildings(companyId: string, ids: string[]) {
        if (ids.length && (await this.prisma.building.count({ where: { companyId, id: { in: ids } } })) !== new Set(ids).size) throw new BadRequestException("Choose buildings of your company");
    }
}
