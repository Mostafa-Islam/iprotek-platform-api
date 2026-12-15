/**
 * File: src/leasing/enquiries/enquiries.service.ts
 * Purpose: Leasing enquiries (Step 38, requirement #9): a prospect looking for a unit in one building, its viewings and
 *          the pipeline status (leasing-status.ts).
 *          Rules:
 *          - code ENQ-000001 (withCodeRetry); building of the company and inside an "assigned" scope (400); units of that
 *            building, category UNIT (400); party / leasing officer of the company (400)
 *          - status: NEW → VIEWING (first viewing, or by hand) → OFFERED (first offer) → WON (a contract from its offer) /
 *            LOST (by hand, reason; not while an offer is accepted — 409). advance() is used by offers and contracts in
 *            THEIR transaction; status updates are conditional (status = old → 409 when changed meanwhile)
 *          - edit only while open (409); the building can't change once there are offers (409)
 *          - delete only without offers (409); viewings and the timeline go with it
 *          - data scope: assigned = my buildings; own = assigned to me or created by me (outside → 404)
 *          - every change: a LeasingEvent + ONE audit row, place = the building
 */
import { BadRequestException, ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import type { LeaseEnquiryStatus, Prisma } from "../../generated/prisma/client.js";
import { diffChanges } from "../../audit/audit-redact.js";
import { AuditService } from "../../audit/audit.service.js";
import { AUDIT_ENTITY } from "../../audit/audit.types.js";
import { allowsBuilding, DataScopeService, type Actor } from "../../auth/data-scope.js";
import { withCodeRetry } from "../../common/codes.js";
import { PrismaService } from "../../prisma/prisma.service.js";
import { SettingsService } from "../../settings/settings.service.js";
import { addEvent, enquiryScopeFilter, localDateTime, nextLeasingCode, plain, toDateCol, toNum, zonedInstant, type Tx } from "../leasing-scope.js";
import { ENQUIRY_STATUS_LABEL, enquiryMoveProblem, OPEN_ENQUIRY_STATUSES } from "../leasing-status.js";
import { PartiesService } from "../parties/parties.service.js";
import type { EnquiryDto, EnquiryFilterDto, EnquiryStatusDto, ViewingDto } from "./enquiry.schema.js";

// List / detail shape
const ENQUIRY_INCLUDE = {
    building: { select: { id: true, code: true, name: true } },
    units: { select: { id: true, number: true }, orderBy: { number: "asc" } },
    party: { select: { id: true, code: true, name: true, type: true } },
    agentParty: { select: { id: true, code: true, name: true } },
    _count: { select: { viewings: true, offers: true } },
} satisfies Prisma.LeaseEnquiryInclude;
type EnquiryRow = Prisma.LeaseEnquiryGetPayload<{ include: typeof ENQUIRY_INCLUDE }>;

// The fields an edit compares (audit "changes")
const AUDITED = ["prospectName", "prospectPhone", "prospectEmail", "budgetMonthly", "wantedFrom", "unitType", "source", "agentName", "assignedToName", "notes"] as const;

@Injectable()
export class EnquiriesService {
    constructor(
        private readonly prisma: PrismaService,
        private readonly audit: AuditService,
        private readonly scopes: DataScopeService,
        private readonly parties: PartiesService,
        private readonly settings: SettingsService, // core: the company time zone (viewing times)
    ) { }

    async findAll(companyCode: string, userId: string, filter: EnquiryFilterDto) {
        const actor = await this.scopes.actor(userId);
        const search = filter.search;
        const rows = await this.prisma.leaseEnquiry.findMany({
            where: {
                AND: [
                    { company: { code: companyCode } },
                    enquiryScopeFilter(actor.scope),
                    filter.status ? { status: { in: filter.status } } : {},
                    filter.buildingId ? { buildingId: filter.buildingId } : {},
                    filter.source ? { source: filter.source } : {},
                    filter.assignedToId ? { assignedToId: filter.assignedToId } : {},
                    search
                        ? {
                              OR: [
                                  { code: { contains: search, mode: "insensitive" } },
                                  { prospectName: { contains: search, mode: "insensitive" } },
                                  { prospectPhone: { contains: search } },
                                  { agentName: { contains: search, mode: "insensitive" } },
                              ],
                          }
                        : {},
                ],
            },
            include: ENQUIRY_INCLUDE,
            orderBy: { createdAt: "desc" },
        });
        return rows.map(toRow);
    }

    // One enquiry + viewings, offers and timeline
    async findOne(companyCode: string, userId: string, id: string) {
        const actor = await this.scopes.actor(userId);
        const enquiry = await this.findVisible(companyCode, actor, id);
        const viewings = await this.prisma.leaseViewing.findMany({ where: { enquiryId: id }, include: { unit: { select: { number: true } } }, orderBy: { at: "desc" } });
        const offers = await this.prisma.leaseOffer.findMany({
            where: { enquiryId: id },
            select: { id: true, code: true, status: true, monthlyRent: true, startDate: true, endDate: true, validUntil: true, unit: { select: { number: true } }, contract: { select: { id: true, code: true } } },
            orderBy: { createdAt: "desc" },
        });
        const events = await this.prisma.leasingEvent.findMany({ where: { enquiryId: id }, orderBy: { at: "desc" }, take: 200 });
        const tz = await this.timeZone(companyCode);
        return {
            ...toRow(enquiry),
            // date / time = the viewing in the company time zone (the edit form uses them as they are)
            viewings: viewings.map((v) => ({ id: v.id, unitId: v.unitId, unitNumber: v.unit.number, at: v.at, ...localDateTime(v.at, tz), outcome: v.outcome, notes: v.notes, createdByName: v.createdByName })),
            offers: offers.map((o) => ({
                id: o.id,
                code: o.code,
                status: o.status,
                unitNumber: o.unit.number,
                monthlyRent: toNum(o.monthlyRent),
                startDate: plain(o.startDate),
                endDate: plain(o.endDate),
                validUntil: plain(o.validUntil),
                contract: o.contract,
            })),
            events: events.map((e) => ({ id: e.id, type: e.type, message: e.message, actorName: e.actorName, at: e.at })),
        };
    }

    async create(companyCode: string, userId: string, dto: EnquiryDto) {
        const actor = await this.scopes.actor(userId);
        const checked = await this.checkBody(companyCode, actor, dto);
        return withCodeRetry(() =>
            this.prisma.$transaction(async (tx) => {
                const code = await nextLeasingCode((a) => tx.leaseEnquiry.findFirst(a), checked.companyId, "ENQ-", 6);
                const enquiry = await tx.leaseEnquiry.create({
                    data: {
                        ...toData(dto, checked.assignedToName),
                        companyId: checked.companyId,
                        code,
                        buildingId: dto.buildingId,
                        units: { connect: dto.unitIds.map((id) => ({ id })) },
                        createdById: actor.userId,
                        createdByName: actor.name,
                    },
                    select: { id: true, code: true },
                });
                await addEvent(tx, checked.companyId, { enquiryId: enquiry.id }, "CREATED", `Enquiry from ${dto.prospectName} (${sourceText(dto, checked.agentLabel)})`, actor);
                await this.audit.log(tx, {
                    companyId: checked.companyId,
                    action: "CREATE",
                    entityType: AUDIT_ENTITY.leaseEnquiry,
                    entityId: enquiry.id,
                    entityCode: enquiry.code,
                    summary: `New enquiry ${enquiry.code} from ${dto.prospectName} for ${checked.buildingCode}`,
                    places: [{ buildingId: dto.buildingId }],
                });
                return enquiry;
            }),
        );
    }

    async update(companyCode: string, userId: string, id: string, dto: EnquiryDto) {
        const actor = await this.scopes.actor(userId);
        const current = await this.findVisible(companyCode, actor, id);
        if (!OPEN_ENQUIRY_STATUSES.includes(current.status)) throw new ConflictException(`${current.code} is ${ENQUIRY_STATUS_LABEL[current.status].toLowerCase()} — it can't be edited`);
        if (dto.buildingId !== current.buildingId && current._count.offers > 0) throw new ConflictException(`${current.code} has offers — its building can't change`);
        const checked = await this.checkBody(companyCode, actor, dto, current);

        const data = toData(dto, checked.assignedToName);
        const before = { ...pick(current), budgetMonthly: toNum(current.budgetMonthly), wantedFrom: plain(current.wantedFrom) };
        const changes = diffChanges(before, { ...pick({ ...current, ...data }), budgetMonthly: dto.budgetMonthly ?? null, wantedFrom: dto.wantedFrom ?? null });
        const unitsBefore = current.units.map((u) => u.number).sort().join(", ");
        const unitsAfter = checked.unitNumbers.sort().join(", ");
        if (unitsBefore !== unitsAfter) changes.units = { from: unitsBefore || null, to: unitsAfter || null };
        if ((dto.agentPartyId ?? null) !== current.agentPartyId) changes.agent = { from: current.agentParty?.name ?? null, to: checked.agentLabel };
        if (dto.buildingId !== current.buildingId) changes.building = { from: current.building.code, to: checked.buildingCode };
        if (!Object.keys(changes).length && dto.partyId === current.partyId) return { ok: true };

        await this.prisma.$transaction(async (tx) => {
            await tx.leaseEnquiry.update({ where: { id }, data: { ...data, buildingId: dto.buildingId, units: { set: dto.unitIds.map((u) => ({ id: u })) } } });
            await addEvent(tx, current.companyId, { enquiryId: id }, "UPDATED", "Details edited", actor);
            await this.audit.log(tx, {
                action: "UPDATE",
                entityType: AUDIT_ENTITY.leaseEnquiry,
                entityId: id,
                entityCode: current.code,
                summary: `Edited enquiry ${current.code}`,
                changes,
                places: [{ buildingId: current.buildingId }, { buildingId: dto.buildingId }],
            });
        });
        return { ok: true };
    }

    // Manual moves: VIEWING, LOST (reason). OFFERED / WON follow the offers and contracts.
    async setStatus(companyCode: string, userId: string, id: string, dto: EnquiryStatusDto) {
        const actor = await this.scopes.actor(userId);
        const current = await this.findVisible(companyCode, actor, id);
        const problem = enquiryMoveProblem(current.status, dto.status);
        if (problem) throw new ConflictException(problem);
        if (dto.status === "LOST") {
            const accepted = await this.prisma.leaseOffer.findFirst({ where: { enquiryId: id, status: { in: ["PENDING_APPROVAL", "APPROVED", "ACCEPTED"] } }, select: { code: true } });
            if (accepted) throw new ConflictException(`Offer ${accepted.code} is still open — withdraw it first`);
        }
        await this.prisma.$transaction(async (tx) => {
            const moved = await tx.leaseEnquiry.updateMany({
                where: { id, status: current.status },
                data: { status: dto.status, ...(dto.status === "LOST" ? { lostReason: dto.reason, closedAt: new Date() } : {}) },
            });
            if (moved.count === 0) throw new ConflictException("This enquiry was just changed by someone else — reload and try again");
            const text = dto.status === "LOST" ? `Lost: ${dto.reason}` : `Moved to ${ENQUIRY_STATUS_LABEL[dto.status]}`;
            await addEvent(tx, current.companyId, { enquiryId: id }, "STATUS_CHANGED", text, actor);
            await this.audit.log(tx, {
                action: "STATUS_CHANGE",
                entityType: AUDIT_ENTITY.leaseEnquiry,
                entityId: id,
                entityCode: current.code,
                summary: `Enquiry ${current.code}: ${ENQUIRY_STATUS_LABEL[current.status]} → ${ENQUIRY_STATUS_LABEL[dto.status]}${dto.status === "LOST" ? ` (${dto.reason})` : ""}`,
                changes: { status: { from: current.status, to: dto.status } },
                places: [{ buildingId: current.buildingId }],
            });
        });
        return { ok: true };
    }

    // ---------- Viewings ----------

    async addViewing(companyCode: string, userId: string, id: string, dto: ViewingDto) {
        const actor = await this.scopes.actor(userId);
        const enquiry = await this.findVisible(companyCode, actor, id);
        if (!OPEN_ENQUIRY_STATUSES.includes(enquiry.status)) throw new ConflictException(`${enquiry.code} is ${ENQUIRY_STATUS_LABEL[enquiry.status].toLowerCase()} — no new viewings`);
        const unit = await this.assertUnit(enquiry.buildingId, dto.unitId);
        const at = zonedInstant(dto.date, dto.time, await this.timeZone(companyCode));

        await this.prisma.$transaction(async (tx) => {
            await tx.leaseViewing.create({
                data: { companyId: enquiry.companyId, enquiryId: id, unitId: unit.id, at, outcome: dto.outcome ?? null, notes: dto.notes || null, createdById: actor.userId, createdByName: actor.name },
            });
            await addEvent(tx, enquiry.companyId, { enquiryId: id }, "VIEWING", `Viewing of ${unit.number}${dto.outcome ? ` — ${dto.outcome.toLowerCase().replace("_", " ")}` : " planned"}`, actor);
            await this.advance(tx, enquiry, "VIEWING", actor);
            await this.audit.log(tx, {
                action: "UPDATE",
                entityType: AUDIT_ENTITY.leaseEnquiry,
                entityId: id,
                entityCode: enquiry.code,
                summary: `Enquiry ${enquiry.code}: viewing of ${unit.number}`,
                changes: { viewings: { from: null, to: unit.number } },
                places: [{ buildingId: enquiry.buildingId, unitId: unit.id }],
            });
        });
        return { ok: true };
    }

    // Outcome / notes / time of a viewing
    async updateViewing(companyCode: string, userId: string, id: string, viewingId: string, dto: ViewingDto) {
        const actor = await this.scopes.actor(userId);
        const enquiry = await this.findVisible(companyCode, actor, id);
        const viewing = await this.prisma.leaseViewing.findFirst({ where: { id: viewingId, enquiryId: id }, include: { unit: { select: { number: true } } } });
        if (!viewing) throw new NotFoundException("Viewing not found");
        const unit = await this.assertUnit(enquiry.buildingId, dto.unitId);
        const at = zonedInstant(dto.date, dto.time, await this.timeZone(companyCode));
        const changes = diffChanges({ unit: viewing.unit.number, at: viewing.at.toISOString(), outcome: viewing.outcome, notes: viewing.notes }, { unit: unit.number, at: at.toISOString(), outcome: dto.outcome ?? null, notes: dto.notes || null });
        if (!Object.keys(changes).length) return { ok: true };
        await this.prisma.$transaction(async (tx) => {
            await tx.leaseViewing.update({ where: { id: viewingId }, data: { unitId: unit.id, at, outcome: dto.outcome ?? null, notes: dto.notes || null } });
            if (changes.outcome) await addEvent(tx, enquiry.companyId, { enquiryId: id }, "VIEWING", `Viewing of ${unit.number}: ${String(dto.outcome ?? "planned").toLowerCase().replace("_", " ")}`, actor);
            await this.audit.log(tx, { action: "UPDATE", entityType: AUDIT_ENTITY.leaseEnquiry, entityId: id, entityCode: enquiry.code, summary: `Enquiry ${enquiry.code}: viewing of ${unit.number} updated`, changes, places: [{ buildingId: enquiry.buildingId, unitId: unit.id }] });
        });
        return { ok: true };
    }

    // Only without offers (offers keep their enquiry); viewings and timeline go with it
    async remove(companyCode: string, userId: string, id: string) {
        const actor = await this.scopes.actor(userId);
        const enquiry = await this.findVisible(companyCode, actor, id);
        if (enquiry._count.offers > 0) throw new ConflictException(`${enquiry.code} has ${enquiry._count.offers} offer(s) — mark it lost instead`);
        await this.prisma.$transaction(async (tx) => {
            await tx.leaseEnquiry.delete({ where: { id } });
            await this.audit.log(tx, { action: "DELETE", entityType: AUDIT_ENTITY.leaseEnquiry, entityId: id, entityCode: enquiry.code, summary: `Deleted enquiry ${enquiry.code} (${enquiry.prospectName})`, places: [{ buildingId: enquiry.buildingId }] });
        });
        return { ok: true };
    }

    // ---------- Used by offers and contracts (inside THEIR transaction) ----------

    // Moves the enquiry forward when the flow allows it (e.g. NEW → OFFERED on the first offer); otherwise leaves it.
    // Conditional on the old status (a concurrent change simply wins).
    async advance(tx: Tx, enquiry: { id: string; companyId: string; status: LeaseEnquiryStatus }, to: LeaseEnquiryStatus, actor: { userId: string | null; name: string }) {
        if (enquiry.status === to || enquiryMoveProblem(enquiry.status, to)) return;
        const moved = await tx.leaseEnquiry.updateMany({
            where: { id: enquiry.id, status: enquiry.status },
            data: { status: to, ...(to === "WON" ? { closedAt: new Date() } : {}) },
        });
        if (moved.count) await addEvent(tx, enquiry.companyId, { enquiryId: enquiry.id }, "STATUS_CHANGED", `Moved to ${ENQUIRY_STATUS_LABEL[to]}`, actor);
    }

    // An enquiry in scope by id (404 otherwise) — offers read their enquiry through it
    async findVisible(companyCode: string, actor: Actor, id: string): Promise<EnquiryRow> {
        const enquiry = await this.prisma.leaseEnquiry.findFirst({ where: { AND: [{ id, company: { code: companyCode } }, enquiryScopeFilter(actor.scope)] }, include: ENQUIRY_INCLUDE });
        if (!enquiry) throw new NotFoundException("Enquiry not found");
        return enquiry;
    }

    // A unit from a BODY: in this building and a real unit (400)
    async assertUnit(buildingId: string, unitId: string) {
        const unit = await this.prisma.unit.findFirst({ where: { id: unitId, buildingId }, select: { id: true, number: true, category: true, buildingId: true } });
        if (!unit) throw new BadRequestException("Select a unit of the enquiry's building");
        if (unit.category !== "UNIT") throw new BadRequestException(`${unit.number} is a common area — only units can be leased`);
        return unit;
    }

    // ---------- Private ----------

    private async timeZone(companyCode: string) {
        return (await this.settings.getSetting(companyCode, "general")).timezone;
    }

    // Building (company + scope), units of it, party, leasing officer → 400 when wrong
    private async checkBody(companyCode: string, actor: Actor, dto: EnquiryDto, current?: EnquiryRow) {
        const building = await this.prisma.building.findFirst({ where: { id: dto.buildingId, company: { code: companyCode } }, select: { id: true, code: true, companyId: true } });
        if (!building || !allowsBuilding(actor.scope, building.id)) throw new BadRequestException("Building not found in your company");
        const units = await this.prisma.unit.findMany({ where: { id: { in: dto.unitIds }, buildingId: building.id, category: "UNIT" }, select: { number: true } });
        if (units.length !== new Set(dto.unitIds).size) throw new BadRequestException("Pick units (not common areas) of the chosen building");
        if (dto.partyId) await this.parties.assertParty(building.companyId, dto.partyId, "Party");
        // Checked when it is chosen; an agent already on the enquiry may have been deactivated since
        const agent = !dto.agentPartyId ? null : dto.agentPartyId === current?.agentParty?.id ? current.agentParty : await this.parties.assertAgent(building.companyId, dto.agentPartyId);
        let assignedToName: string | null = null;
        if (dto.assignedToId) {
            const officer = await this.prisma.user.findFirst({ where: { id: dto.assignedToId, companyId: building.companyId, status: "ACTIVE" }, select: { name: true } });
            if (!officer) throw new BadRequestException("Leasing officer not found in your company");
            assignedToName = officer.name;
        }
        return { companyId: building.companyId, buildingCode: building.code, unitNumbers: units.map((u) => u.number), assignedToName, agentLabel: agent?.name ?? null };
    }
}

// Body → database fields (empty → null)
function toData(dto: EnquiryDto, assignedToName: string | null) {
    return {
        partyId: dto.partyId ?? null,
        prospectName: dto.prospectName,
        prospectPhone: dto.prospectPhone,
        prospectEmail: dto.prospectEmail ? dto.prospectEmail.toLowerCase() : null,
        budgetMonthly: dto.budgetMonthly ?? null,
        wantedFrom: toDateCol(dto.wantedFrom),
        unitType: dto.unitType || null,
        source: dto.source,
        agentName: dto.agentName || null,
        agentPartyId: dto.agentPartyId ?? null,
        assignedToId: dto.assignedToId ?? null,
        assignedToName,
        notes: dto.notes || null,
    };
}

// The compared fields only
function pick(e: Record<string, unknown>) {
    return Object.fromEntries(AUDITED.map((k) => [k, e[k] ?? null]));
}

const sourceText = (dto: EnquiryDto, agent: string | null) => (dto.source === "AGENT" && (agent ?? dto.agentName) ? `agent ${agent ?? dto.agentName}` : dto.source.toLowerCase().replace("_", " "));

// Flat row for the front end
function toRow({ building, units, party, _count, createdById: _c, ...e }: EnquiryRow) {
    return {
        ...e,
        budgetMonthly: toNum(e.budgetMonthly),
        wantedFrom: plain(e.wantedFrom),
        buildingCode: building.code,
        buildingName: building.name,
        units,
        party,
        viewingCount: _count.viewings,
        offerCount: _count.offers,
    };
}
