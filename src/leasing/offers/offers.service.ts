/**
 * File: src/leasing/offers/offers.service.ts
 * Purpose: Lease offers (Step 38, requirement #9): the terms offered to a prospect for ONE unit, and their approval.
 *          Rules:
 *          - code OFR-000001 (withCodeRetry); the enquiry must be open and in scope; the unit in its building, a real unit,
 *            not marked "not leasable" (400); end date = start + term − 1 day; free months leave rent to pay (400);
 *            "valid until" default = today + the setting's days, never before today (400)
 *          - edit only as DRAFT (409); the first offer moves the enquiry to OFFERED
 *          - submit: the "leasing" setting decides (lease-rules.ts needsApproval: ALWAYS / BELOW_ASKING / NEVER) →
 *            PENDING_APPROVAL or straight to APPROVED; the unit's asking rent is copied for the approver
 *          - approve / reject (leasing.approve on the route; reject reason ≥ 10); four-eyes: the submitter can't approve (403)
 *          - accept (the prospect said yes): only by "valid until" (409 after); expire: only after it (400 before)
 *          - submit / approve / accept lock the unit and re-check overlaps (HoldingsService → 409)
 *          - status changes are conditional (status + updatedAt → 409 when changed meanwhile)
 *          - every change: a LeasingEvent + ONE audit row, place = the building + the unit
 *          - booking deposit (Step 39, deposits.service.ts): taken on an ACCEPTED offer; withdrawing the offer leaves it "to
 *            refund" (refund / forfeit); an offer with a deposit can't be deleted; money lines need rent.view
 */
import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from "@nestjs/common";
import type { LeaseOfferStatus, Prisma } from "../../generated/prisma/client.js";
import { diffChanges } from "../../audit/audit-redact.js";
import { AuditService } from "../../audit/audit.service.js";
import { AUDIT_ENTITY } from "../../audit/audit.types.js";
import { actorCan, DataScopeService, type Actor } from "../../auth/data-scope.js";
import { withCodeRetry } from "../../common/codes.js";
import { PrismaService } from "../../prisma/prisma.service.js";
import { SettingsService } from "../../settings/settings.service.js";
import { HoldingsService } from "../contracts/holdings.service.js";
import { addDaysIso, fourEyesProblem, freeMonthsProblem, needsApproval, termEndDate } from "../contracts/lease-rules.js";
import { EnquiriesService } from "../enquiries/enquiries.service.js";
import { addEvent, isOfferExpired, nextLeasingCode, offerListWhere, offerScopeFilter, plain, toDateCol, toNum, type Tx } from "../leasing-scope.js";
import { OFFER_STATUS_LABEL, offerMoveProblem, OPEN_ENQUIRY_STATUSES, OPEN_OFFER_STATUSES } from "../leasing-status.js";
import type { ReasonDto } from "../leasing.schema.js";
import { PartiesService } from "../parties/parties.service.js";
import type { ApproveOfferDto, OfferDto, OfferFilterDto } from "./offer.schema.js";

const OFFER_INCLUDE = {
    building: { select: { id: true, code: true, name: true } },
    unit: { select: { id: true, number: true, type: true, areaSqm: true } },
    enquiry: { select: { id: true, code: true, status: true, prospectName: true, prospectPhone: true, partyId: true, assignedToName: true } },
    contract: { select: { id: true, code: true, status: true } },
    agentParty: { select: { id: true, code: true, name: true } },
} satisfies Prisma.LeaseOfferInclude;
type OfferRow = Prisma.LeaseOfferGetPayload<{ include: typeof OFFER_INCLUDE }>;

// The terms an edit compares (audit "changes")
const TERMS = ["monthlyRent", "paymentFrequency", "chequeCount", "depositAmount", "freeMonths", "startDate", "termMonths", "endDate", "terms", "validUntil", "unit", "agent"] as const;

@Injectable()
export class OffersService {
    constructor(
        private readonly prisma: PrismaService,
        private readonly audit: AuditService,
        private readonly scopes: DataScopeService,
        private readonly settings: SettingsService,
        private readonly enquiries: EnquiriesService,
        private readonly holdings: HoldingsService,
        private readonly parties: PartiesService, // the agent (Step 40)
    ) { }

    async findAll(companyCode: string, userId: string, filter: OfferFilterDto) {
        const actor = await this.scopes.actor(userId);
        const today = await this.today(companyCode);
        const rows = await this.prisma.leaseOffer.findMany({
            where: { AND: [{ company: { code: companyCode } }, offerScopeFilter(actor.scope), ...offerListWhere(filter, today)] },
            include: OFFER_INCLUDE,
            orderBy: { createdAt: "desc" },
        });
        return rows.map((o) => toRow(o, today, actor));
    }

    async findOne(companyCode: string, userId: string, id: string) {
        const actor = await this.scopes.actor(userId);
        const today = await this.today(companyCode);
        const offer = await this.findVisible(companyCode, actor, id);
        const events = await this.prisma.leasingEvent.findMany({ where: { offerId: id, ...(actorCan(actor, "rent.view") ? {} : { type: { not: "RENT" as const } }) }, orderBy: { at: "desc" }, take: 200 });
        return { ...toRow(offer, today, actor), events: events.map((e) => ({ id: e.id, type: e.type, message: e.message, actorName: e.actorName, at: e.at })) };
    }

    async create(companyCode: string, userId: string, dto: OfferDto) {
        const actor = await this.scopes.actor(userId);
        const enquiry = await this.enquiries.findVisible(companyCode, actor, dto.enquiryId);
        if (!OPEN_ENQUIRY_STATUSES.includes(enquiry.status)) throw new ConflictException(`${enquiry.code} is closed — no new offers`);
        const unit = await this.checkUnit(enquiry.buildingId, dto.unitId);
        const values = await this.values(companyCode, dto);
        // The agent: the chosen one, else the enquiry's (Step 40)
        const agentPartyId = dto.agentPartyId === undefined ? enquiry.agentPartyId : dto.agentPartyId;
        if (agentPartyId && agentPartyId !== enquiry.agentPartyId) await this.parties.assertAgent(enquiry.companyId, agentPartyId);

        return withCodeRetry(() =>
            this.prisma.$transaction(async (tx) => {
                const code = await nextLeasingCode((a) => tx.leaseOffer.findFirst(a), enquiry.companyId, "OFR-", 6);
                const offer = await tx.leaseOffer.create({
                    data: { ...values, companyId: enquiry.companyId, code, enquiryId: enquiry.id, buildingId: enquiry.buildingId, unitId: unit.id, agentPartyId, createdById: actor.userId, createdByName: actor.name },
                    select: { id: true, code: true },
                });
                await addEvent(tx, enquiry.companyId, { offerId: offer.id }, "CREATED", `Offer for ${unit.number}: QAR ${dto.monthlyRent}/month, ${dto.termMonths} months from ${dto.startDate}`, actor);
                await addEvent(tx, enquiry.companyId, { enquiryId: enquiry.id }, "NOTE", `Offer ${offer.code} drafted for ${unit.number}`, actor);
                await this.enquiries.advance(tx, enquiry, "OFFERED", actor);
                await this.audit.log(tx, {
                    companyId: enquiry.companyId,
                    action: "CREATE",
                    entityType: AUDIT_ENTITY.leaseOffer,
                    entityId: offer.id,
                    entityCode: offer.code,
                    summary: `Offer ${offer.code} for ${unit.number} to ${enquiry.prospectName}: QAR ${dto.monthlyRent}/month`,
                    places: [{ buildingId: enquiry.buildingId, unitId: unit.id }],
                });
                return offer;
            }),
        );
    }

    // Only as DRAFT (the approver must see what will be offered)
    async update(companyCode: string, userId: string, id: string, dto: OfferDto) {
        const actor = await this.scopes.actor(userId);
        const current = await this.findVisible(companyCode, actor, id);
        if (current.status !== "DRAFT") throw new ConflictException(`${current.code} is ${OFFER_STATUS_LABEL[current.status].toLowerCase()} — only a draft can be edited`);
        if (dto.enquiryId !== current.enquiryId) throw new BadRequestException("An offer stays with its enquiry");
        const unit = await this.checkUnit(current.buildingId, dto.unitId);
        const values = await this.values(companyCode, dto, plain(current.validUntil));
        const agentPartyId = dto.agentPartyId === undefined ? current.agentPartyId : dto.agentPartyId;
        const agent = !agentPartyId ? null : agentPartyId === current.agentPartyId ? current.agentParty : await this.parties.assertAgent(current.companyId, agentPartyId);

        const changes = diffChanges(termsOf({ ...current, unit: current.unit.number, agent: current.agentParty?.name }), termsOf({ ...values, unit: unit.number, agent: agent?.name }));
        if (!Object.keys(changes).length) return { ok: true };
        await this.prisma.$transaction(async (tx) => {
            const saved = await tx.leaseOffer.updateMany({ where: { id, status: "DRAFT", updatedAt: current.updatedAt }, data: { ...values, unitId: unit.id, agentPartyId } });
            if (saved.count === 0) throw new ConflictException("This offer was just changed by someone else — reload and try again");
            await addEvent(tx, current.companyId, { offerId: id }, "UPDATED", "Terms edited", actor);
            await this.audit.log(tx, {
                action: "UPDATE",
                entityType: AUDIT_ENTITY.leaseOffer,
                entityId: id,
                entityCode: current.code,
                summary: `Edited offer ${current.code}`,
                changes,
                places: [{ buildingId: current.buildingId, unitId: current.unitId }, { buildingId: current.buildingId, unitId: unit.id }],
            });
        });
        return { ok: true };
    }

    // DRAFT → PENDING_APPROVAL, or APPROVED when the setting says no approval is needed
    async submit(companyCode: string, userId: string, id: string) {
        const actor = await this.scopes.actor(userId);
        const offer = await this.findVisible(companyCode, actor, id);
        const today = await this.today(companyCode);
        if (plain(offer.validUntil)! < today) throw new ConflictException(`This offer was valid until ${plain(offer.validUntil)} — change the date first`);
        const setting = await this.settings.getSetting(companyCode, "leasing");
        const leasable = await this.prisma.leasableUnit.findUnique({ where: { unitId: offer.unitId }, select: { askingRent: true } });
        const askingRent = toNum(leasable?.askingRent);
        const approval = needsApproval(setting.offerApproval, { monthlyRent: toNum(offer.monthlyRent)!, askingRent, freeMonths: offer.freeMonths });
        const to: LeaseOfferStatus = approval ? "PENDING_APPROVAL" : "APPROVED";

        await this.move(offer, to, actor, async (tx) => {
            await this.holdings.assertUnitFree(tx, this.period(offer), { offerId: offer.id });
            return {
                data: { askingRent: leasable?.askingRent ?? null, submittedById: actor.userId, submittedAt: new Date(), ...(approval ? {} : { decidedByName: "No approval needed", decidedAt: new Date() }) },
                message: approval ? "Sent for approval" : "Submitted — no approval needed (Leasing settings)",
            };
        });
        return { ok: true, status: to };
    }

    // PENDING_APPROVAL → APPROVED (leasing.approve; four-eyes)
    async approve(companyCode: string, userId: string, id: string, dto: ApproveOfferDto) {
        const actor = await this.scopes.actor(userId);
        const offer = await this.findVisible(companyCode, actor, id);
        const setting = await this.settings.getSetting(companyCode, "leasing");
        const problem = fourEyesProblem(setting.fourEyes, offer.submittedById, actor.userId);
        if (problem) throw new ForbiddenException(problem);
        await this.move(offer, "APPROVED", actor, async (tx) => {
            await this.holdings.assertUnitFree(tx, this.period(offer), { offerId: offer.id });
            return { data: { decidedById: actor.userId, decidedByName: actor.name, decidedAt: new Date(), decisionNote: dto.note || null }, message: `Approved${dto.note ? `: ${dto.note}` : ""}` };
        });
        return { ok: true };
    }

    // PENDING_APPROVAL → REJECTED (reason ≥ 10, leasing.approve)
    async reject(companyCode: string, userId: string, id: string, dto: ReasonDto) {
        const actor = await this.scopes.actor(userId);
        const offer = await this.findVisible(companyCode, actor, id);
        await this.move(offer, "REJECTED", actor, async () => ({
            data: { decidedById: actor.userId, decidedByName: actor.name, decidedAt: new Date(), decisionNote: dto.reason, closedAt: new Date() },
            message: `Rejected: ${dto.reason}`,
        }));
        return { ok: true };
    }

    // APPROVED → ACCEPTED: the prospect agreed, by "valid until" (company today)
    async accept(companyCode: string, userId: string, id: string) {
        const actor = await this.scopes.actor(userId);
        const offer = await this.findVisible(companyCode, actor, id);
        const today = await this.today(companyCode);
        if (offer.status === "APPROVED" && isOfferExpired(offer, today)) throw new ConflictException(`This offer expired on ${plain(offer.validUntil)} — make a new offer`);
        await this.move(offer, "ACCEPTED", actor, async (tx) => {
            await this.holdings.assertUnitFree(tx, this.period(offer), { offerId: offer.id });
            return { data: {}, message: "Accepted by the prospect" };
        });
        return { ok: true };
    }

    // Any open offer → WITHDRAWN (reason)
    async withdraw(companyCode: string, userId: string, id: string, dto: ReasonDto) {
        const actor = await this.scopes.actor(userId);
        const offer = await this.findVisible(companyCode, actor, id);
        await this.move(offer, "WITHDRAWN", actor, async () => ({ data: { decisionNote: dto.reason, closedAt: new Date() }, message: `Withdrawn: ${dto.reason}` }));
        return { ok: true };
    }

    // PENDING / APPROVED past "valid until" → EXPIRED (office action; "expired" is otherwise only computed)
    async expire(companyCode: string, userId: string, id: string) {
        const actor = await this.scopes.actor(userId);
        const offer = await this.findVisible(companyCode, actor, id);
        const today = await this.today(companyCode);
        if (OPEN_OFFER_STATUSES.includes(offer.status) && !isOfferExpired(offer, today)) throw new BadRequestException(`This offer is valid until ${plain(offer.validUntil)}`);
        await this.move(offer, "EXPIRED", actor, async () => ({ data: { closedAt: new Date() }, message: `Expired (valid until ${plain(offer.validUntil)})` }));
        return { ok: true };
    }

    // Only a DRAFT / WITHDRAWN / REJECTED / EXPIRED offer without a contract; its timeline goes with it
    async remove(companyCode: string, userId: string, id: string) {
        const actor = await this.scopes.actor(userId);
        const offer = await this.findVisible(companyCode, actor, id);
        if (offer.contract || !["DRAFT", "WITHDRAWN", "REJECTED", "EXPIRED"].includes(offer.status)) {
            throw new ConflictException(`${offer.code} is ${OFFER_STATUS_LABEL[offer.status].toLowerCase()} — it is kept as history (withdraw it instead)`);
        }
        if (await this.prisma.deposit.count({ where: { offerId: id } })) throw new ConflictException(`${offer.code} had a booking deposit — it is kept as history`);
        await this.prisma.$transaction(async (tx) => {
            await tx.leaseOffer.delete({ where: { id } });
            await this.audit.log(tx, { action: "DELETE", entityType: AUDIT_ENTITY.leaseOffer, entityId: id, entityCode: offer.code, summary: `Deleted offer ${offer.code} (${offer.unit.number})`, places: [{ buildingId: offer.buildingId, unitId: offer.unitId }] });
        });
        return { ok: true };
    }

    // ---------- Used by contracts (inside THEIR transaction) ----------

    // An ACCEPTED offer in scope (for "create contract from offer")
    async findAccepted(companyCode: string, actor: Actor, id: string) {
        const offer = await this.findVisible(companyCode, actor, id);
        if (offer.status !== "ACCEPTED") throw new ConflictException(`${offer.code} is ${OFFER_STATUS_LABEL[offer.status].toLowerCase()} — only an accepted offer becomes a contract`);
        return offer;
    }

    // ACCEPTED → CONTRACTED (conditional: a second contract from the same offer → 409; the unique offerId backs it up)
    async markContracted(tx: Tx, offer: OfferRow, contractCode: string, actor: { userId: string | null; name: string }) {
        const moved = await tx.leaseOffer.updateMany({ where: { id: offer.id, status: "ACCEPTED" }, data: { status: "CONTRACTED", closedAt: new Date() } });
        if (moved.count === 0) throw new ConflictException(`${offer.code} already has a contract`);
        await addEvent(tx, offer.companyId, { offerId: offer.id }, "STATUS_CHANGED", `Contract ${contractCode} drafted`, actor);
        await this.enquiries.advance(tx, { id: offer.enquiry.id, companyId: offer.companyId, status: offer.enquiry.status }, "WON", actor);
    }

    // ---------- Private ----------

    private async findVisible(companyCode: string, actor: Actor, id: string): Promise<OfferRow> {
        const offer = await this.prisma.leaseOffer.findFirst({ where: { AND: [{ id, company: { code: companyCode } }, offerScopeFilter(actor.scope)] }, include: OFFER_INCLUDE });
        if (!offer) throw new NotFoundException("Offer not found");
        return offer;
    }

    // The move itself: flow check → (lock + checks) → conditional update + event + ONE audit row, one transaction
    private async move(
        offer: OfferRow,
        to: LeaseOfferStatus,
        actor: Actor,
        work: (tx: Tx) => Promise<{ data: Prisma.LeaseOfferUncheckedUpdateManyInput; message: string }>,
    ) {
        const problem = offerMoveProblem(offer.status, to);
        if (problem) throw new ConflictException(problem);
        await this.prisma.$transaction(async (tx) => {
            const { data, message } = await work(tx);
            const moved = await tx.leaseOffer.updateMany({ where: { id: offer.id, status: offer.status, updatedAt: offer.updatedAt }, data: { ...data, status: to } });
            if (moved.count === 0) throw new ConflictException("This offer was just changed by someone else — reload and try again");
            await addEvent(tx, offer.companyId, { offerId: offer.id }, "STATUS_CHANGED", message, actor);
            await this.audit.log(tx, {
                action: to === "REJECTED" ? "REJECT" : "STATUS_CHANGE",
                entityType: AUDIT_ENTITY.leaseOffer,
                entityId: offer.id,
                entityCode: offer.code,
                summary: `Offer ${offer.code} (${offer.unit.number}): ${OFFER_STATUS_LABEL[offer.status]} → ${OFFER_STATUS_LABEL[to]} — ${message}`,
                changes: { status: { from: offer.status, to } },
                places: [{ buildingId: offer.buildingId, unitId: offer.unitId }],
            });
        });
    }

    // A unit from the BODY: in the enquiry's building, a real unit, not marked "not leasable"
    private async checkUnit(buildingId: string, unitId: string) {
        const unit = await this.enquiries.assertUnit(buildingId, unitId);
        const leasable = await this.prisma.leasableUnit.findUnique({ where: { unitId }, select: { leasable: true } });
        if (leasable && !leasable.leasable) throw new BadRequestException(`${unit.number} is marked as not leasable`);
        return unit;
    }

    // Body → database values (end date computed; "valid until" default from the setting; checks → 400)
    private async values(companyCode: string, dto: OfferDto, currentValidUntil?: string | null) {
        const today = await this.today(companyCode);
        const setting = await this.settings.getSetting(companyCode, "leasing");
        const endDate = termEndDate(dto.startDate, dto.termMonths);
        const problem = freeMonthsProblem(dto.freeMonths, dto.startDate, endDate);
        if (problem) throw new BadRequestException(problem);
        const validUntil = dto.validUntil ?? currentValidUntil ?? addDaysIso(today, setting.offerValidDays);
        if (validUntil < today && validUntil !== currentValidUntil) throw new BadRequestException("\"Valid until\" can't be in the past");
        return {
            monthlyRent: dto.monthlyRent,
            paymentFrequency: dto.paymentFrequency,
            chequeCount: dto.chequeCount,
            depositAmount: dto.depositAmount ?? null,
            freeMonths: dto.freeMonths,
            startDate: toDateCol(dto.startDate)!,
            termMonths: dto.termMonths,
            endDate: toDateCol(endDate)!,
            terms: dto.terms || null,
            validUntil: toDateCol(validUntil)!,
        };
    }

    // The period / unit an offer holds
    private period(offer: OfferRow) {
        return { unitId: offer.unitId, unitNumber: offer.unit.number, startDate: plain(offer.startDate)!, endDate: plain(offer.endDate)! };
    }

    private async today(companyCode: string) {
        return plain(await this.settings.companyToday(companyCode))!;
    }
}

// Terms as readable values (Decimals → numbers, dates → "YYYY-MM-DD") for the audit diff
function termsOf(o: Record<string, unknown>) {
    const value = (v: unknown) => (v instanceof Date ? plain(v) : v !== null && typeof v === "object" && "toFixed" in v ? toNum(v as { toString(): string }) : (v ?? null));
    return Object.fromEntries(TERMS.map((k) => [k, value(o[k])]));
}

// Flat row: amounts as numbers, dates as "YYYY-MM-DD", computed "expired", and what this user may do next
function toRow(o: OfferRow, today: string, actor: Actor) {
    const { building, unit, enquiry, contract, createdById: _c, ...rest } = o;
    return {
        ...rest,
        monthlyRent: toNum(o.monthlyRent),
        askingRent: toNum(o.askingRent),
        depositAmount: toNum(o.depositAmount),
        startDate: plain(o.startDate),
        endDate: plain(o.endDate),
        validUntil: plain(o.validUntil),
        expired: isOfferExpired(o, today), // computed — no scheduler
        submittedByMe: o.submittedById === actor.userId, // four-eyes hint for the Approve button
        buildingCode: building.code,
        buildingName: building.name,
        unitNumber: unit.number,
        unitType: unit.type,
        areaSqm: toNum(unit.areaSqm),
        enquiry,
        contract,
    };
}
