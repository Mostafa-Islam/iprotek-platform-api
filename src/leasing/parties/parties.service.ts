/**
 * File: src/leasing/parties/parties.service.ts
 * Purpose: Contract parties (Step 38): tenants (people or companies) and owners / landlords. Not residents — a tenant
 *          becomes a resident (Master Tenant) only when a lease is activated.
 *          Rules:
 *          - code PTY-0001 (withCodeRetry); Qatar rules by the schema (phone, QID, ID type + number; a COMPANY needs a
 *            contact person with name, phone and ID — that person becomes the Master Tenant)
 *          - data scope: parties linked to enquiries / contracts in scope, or created by me (outside → 404)
 *          - ID numbers are masked in lists ("•••1234"); the full numbers only on the party page with leasing.edit
 *          - delete only when no enquiry / contract uses the party (409 → deactivate instead)
 *          - audit (same transaction): create, edit (changed fields — ID numbers are masked by the audit redact list), delete
 */
import { BadRequestException, ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import type { Prisma } from "../../generated/prisma/client.js";
import { diffChanges } from "../../audit/audit-redact.js";
import { AuditService } from "../../audit/audit.service.js";
import { AUDIT_ENTITY } from "../../audit/audit.types.js";
import { actorCan, DataScopeService, type Actor } from "../../auth/data-scope.js";
import { withCodeRetry } from "../../common/codes.js";
import { PrismaService } from "../../prisma/prisma.service.js";
import { nextLeasingCode, partyScopeFilter, plain } from "../leasing-scope.js";
import { maskIdNumber } from "./party-mask.js";
import type { PartyDto, PartyFilterDto } from "./party.schema.js";

// What the list shows next to each party (contract counts by role)
const LIST_INCLUDE = {
    _count: { select: { ownerContracts: true, tenantContracts: true, enquiries: true, agentContracts: true, agentEnquiries: true, agentOffers: true } },
} satisfies Prisma.LeasePartyInclude;
type PartyRow = Prisma.LeasePartyGetPayload<{ include: typeof LIST_INCLUDE }>;

@Injectable()
export class PartiesService {
    constructor(
        private readonly prisma: PrismaService,
        private readonly audit: AuditService,
        private readonly scopes: DataScopeService, // core: who is acting, their scope and permissions
    ) { }

    async findAll(companyCode: string, userId: string, filter: PartyFilterDto) {
        const actor = await this.scopes.actor(userId);
        const search = filter.search;
        const rows = await this.prisma.leaseParty.findMany({
            where: {
                AND: [
                    { company: { code: companyCode } },
                    partyScopeFilter(actor),
                    filter.status ? { status: filter.status } : {},
                    filter.role === "owner" ? { ownerContracts: { some: {} } } : filter.role === "tenant" ? { tenantContracts: { some: {} } } : filter.role === "agent" ? { isAgent: true } : {},
                    search
                        ? {
                              OR: [
                                  { code: { contains: search, mode: "insensitive" } },
                                  { name: { contains: search, mode: "insensitive" } },
                                  { nameAr: { contains: search } },
                                  { phone: { contains: search } },
                                  { contactName: { contains: search, mode: "insensitive" } },
                              ],
                          }
                        : {},
                ],
            },
            include: LIST_INCLUDE,
            orderBy: { code: "asc" },
        });
        return rows.map((p) => toListRow(p));
    }

    // One party + its contracts (in scope); full ID numbers only with leasing.edit
    async findOne(companyCode: string, userId: string, id: string) {
        const actor = await this.scopes.actor(userId);
        const party = await this.findVisible(companyCode, actor, id);
        const contracts = await this.prisma.contract.findMany({
            where: { OR: [{ ownerPartyId: id }, { tenantPartyId: id }, { agentPartyId: id }] },
            select: {
                id: true,
                code: true,
                kind: true,
                status: true,
                startDate: true,
                endDate: true,
                ownerPartyId: true,
                tenantPartyId: true,
                building: { select: { code: true, name: true } },
                units: { select: { unit: { select: { number: true } } } },
            },
            orderBy: { startDate: "desc" },
        });
        const showIds = actorCan(actor, "leasing.edit");
        return {
            ...toListRow(party),
            idNumber: showIds ? party.idNumber : maskIdNumber(party.idNumber),
            contactIdNumber: showIds ? party.contactIdNumber : maskIdNumber(party.contactIdNumber),
            idNumbersMasked: !showIds,
            contracts: contracts.map((c) => ({
                id: c.id,
                code: c.code,
                kind: c.kind,
                status: c.status,
                role: c.ownerPartyId === id ? "owner" : c.tenantPartyId === id ? "tenant" : "agent",
                startDate: plain(c.startDate),
                endDate: plain(c.endDate),
                buildingCode: c.building.code,
                buildingName: c.building.name,
                unitNumbers: c.units.map((u) => u.unit.number),
            })),
        };
    }

    async create(companyCode: string, userId: string, dto: PartyDto) {
        const actor = await this.scopes.actor(userId);
        const company = await this.prisma.company.findUniqueOrThrow({ where: { code: companyCode }, select: { id: true } });
        return withCodeRetry(() =>
            this.prisma.$transaction(async (tx) => {
                const code = await nextLeasingCode((a) => tx.leaseParty.findFirst(a), company.id, "PTY-", 4);
                const party = await tx.leaseParty.create({
                    data: { ...toData(dto), companyId: company.id, code, createdById: actor.userId, createdByName: actor.name },
                    select: { id: true, code: true },
                });
                await this.audit.log(tx, {
                    companyId: company.id,
                    action: "CREATE",
                    entityType: AUDIT_ENTITY.leaseParty,
                    entityId: party.id,
                    entityCode: party.code,
                    summary: `Added ${dto.type === "COMPANY" ? "company" : "person"} ${party.code} ${dto.name}`,
                });
                return party;
            }),
        );
    }

    async update(companyCode: string, userId: string, id: string, dto: PartyDto) {
        const actor = await this.scopes.actor(userId);
        const current = await this.findVisible(companyCode, actor, id);
        if (dto.type !== current.type && current._count.tenantContracts + current._count.ownerContracts > 0) {
            throw new ConflictException(`${current.code} is on contracts — its type (person / company) can't change`);
        }
        const data = { ...toData(dto), isAgent: dto.isAgent ?? current.isAgent };
        const changes = diffChanges(current, data);
        if (!Object.keys(changes).length) return { ok: true };
        await this.prisma.$transaction(async (tx) => {
            await tx.leaseParty.update({ where: { id }, data });
            await this.audit.log(tx, { action: "UPDATE", entityType: AUDIT_ENTITY.leaseParty, entityId: id, entityCode: current.code, summary: `Edited ${current.code} ${dto.name}`, changes });
        });
        return { ok: true };
    }

    // Only when unused (contracts / enquiries keep the party as history)
    async remove(companyCode: string, userId: string, id: string) {
        const actor = await this.scopes.actor(userId);
        const party = await this.findVisible(companyCode, actor, id);
        const used = party._count.ownerContracts + party._count.tenantContracts + party._count.enquiries + party._count.agentContracts + party._count.agentEnquiries + party._count.agentOffers;
        if (used > 0) throw new ConflictException(`${party.code} is used by ${used} contract(s) / offer(s) / enquiry(ies) — deactivate it instead`);
        await this.prisma.$transaction(async (tx) => {
            await tx.leaseParty.delete({ where: { id } });
            await this.audit.log(tx, { action: "DELETE", entityType: AUDIT_ENTITY.leaseParty, entityId: id, entityCode: party.code, summary: `Deleted ${party.code} ${party.name}` });
        });
        return { ok: true };
    }

    // ---------- Used by the other leasing services ----------

    // A party from a BODY: this company's, ACTIVE (400 otherwise — it isn't a URL id)
    async assertParty(companyId: string, id: string, label: string) {
        const party = await this.prisma.leaseParty.findFirst({ where: { id, companyId } });
        if (!party) throw new BadRequestException(`${label} not found in your company`);
        if (party.status !== "ACTIVE") throw new ConflictException(`${party.code} ${party.name} is inactive — activate it first`);
        return party;
    }

    // An agent / broker from a BODY: the same, and marked as agent (400)
    async assertAgent(companyId: string, id: string) {
        const party = await this.assertParty(companyId, id, "Agent");
        if (!party.isAgent) throw new BadRequestException(`${party.code} ${party.name} is not marked as an agent`);
        return party;
    }

    // ---------- Private ----------

    private async findVisible(companyCode: string, actor: Actor, id: string): Promise<PartyRow> {
        const party = await this.prisma.leaseParty.findFirst({ where: { AND: [{ id, company: { code: companyCode } }, partyScopeFilter(actor)] }, include: LIST_INCLUDE });
        if (!party) throw new NotFoundException("Party not found");
        return party;
    }
}

// Body → database fields (empty → null; the contact person only for companies)
function toData(dto: PartyDto) {
    const company = dto.type === "COMPANY";
    return {
        type: dto.type,
        name: dto.name,
        nameAr: dto.nameAr || null,
        idType: company ? null : dto.idType || null,
        idNumber: company ? null : dto.idNumber || null,
        crNumber: dto.crNumber || null,
        phone: dto.phone,
        email: dto.email ? dto.email.toLowerCase() : null,
        city: dto.city || null,
        zone: dto.zone || null,
        street: dto.street || null,
        buildingNo: dto.buildingNo || null,
        contactName: company ? dto.contactName || null : null,
        contactPhone: company ? dto.contactPhone || null : null,
        contactEmail: company && dto.contactEmail ? dto.contactEmail.toLowerCase() : null,
        contactIdType: company ? dto.contactIdType || null : null,
        contactIdNumber: company ? dto.contactIdNumber || null : null,
        isAgent: dto.isAgent ?? false,
        notes: dto.notes || null,
        status: dto.status,
    };
}

// List row: ID numbers masked, counts by role
function toListRow({ _count, idNumber, contactIdNumber, createdById: _c, ...p }: PartyRow) {
    return {
        ...p,
        idNumber: maskIdNumber(idNumber),
        contactIdNumber: maskIdNumber(contactIdNumber),
        ownerContracts: _count.ownerContracts,
        tenantContracts: _count.tenantContracts,
        enquiries: _count.enquiries,
    };
}
