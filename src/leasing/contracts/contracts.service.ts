/**
 * File: src/leasing/contracts/contracts.service.ts
 * Purpose: Contracts (Step 38, requirement #14): TENANT_LEASE (LSE-000001, owner / landlord ↔ tenant, ONE unit) and
 *          MANAGEMENT (MGT-0001, owner ↔ the FM company, units or the whole building). Flow in leasing-status.ts, THE
 *          rules in lease-rules.ts (overlap, expiry, activation, notice, end dates).
 *          Rules:
 *          - create: a lease from an ACCEPTED offer (its unit + terms; the offer → CONTRACTED and the enquiry → WON in the
 *            same transaction, a second contract → 409) or typed in; a management agreement for a building (+ units).
 *            "Existing tenant" (IMS onboarding): a typed-in lease may name a current Master Tenant of the unit instead of
 *            a party — the tenant party is the resident's existing ACTIVE party with the same ID type + number, else one is
 *            made from the resident (name, phone, email, ID) in the same transaction
 *          - no overlap: create / edit / sign / activate / renew lock the unit (lease) or building (agreement) row and
 *            re-check the other holders (HoldingsService → 409)
 *          - edit: DRAFT = every term; SIGNED / ACTIVE = registration, renewal terms, notes only (409 otherwise) — the
 *            terms of an ACTIVE contract are frozen (the Step 39 rent schedule / cheques rely on them)
 *          - activate (leasing.approve): only on or after the start date, move-in between start and today (400); then, for
 *            a lease, in ONE transaction through the core ResidentsService (never a copy of its rules):
 *              · a renewal → the same resident (still the unit's current Master Tenant, else 400) gets the new lease
 *                dates (setLeaseDates) and the old contract → RENEWED
 *              · an existing current Master Tenant chosen on the contract → setLeaseDates
 *              · otherwise → create the Master Tenant (an INDIVIDUAL tenant, or a COMPANY's contact person) with its first
 *                stay on the move-in date and the lease dates (ResidentsService.create, tenant-resident.ts)
 *            Missing registration number → a warning (or 400 with the "requireRegistrationToActivate" setting)
 *          - notice (leasing.approve): the planned end; the contract stays ACTIVE until the move-out
 *          - terminate / close as expired (leasing.approve): the end day is not in the future; a lease moves its Master
 *            Tenant out on that day (ResidentsService.setStatus INACTIVE, same transaction; members still living there →
 *            the core 409) — ONLY when the linked resident is current and lives in one of the contract's units; otherwise
 *            (moved out / to another unit in Users, or deleted) only the contract closes.
 *          - renew: a new linked DRAFT starting the day after the end, same length unless given, terms copied (one renewal
 *            per contract — DB unique; a cancelled renewal is unlinked so another can be made)
 *          - cancel (leasing.approve, reason): DRAFT / SIGNED; delete (leasing.delete): DRAFT / CANCELLED, not from an offer
 *          - status changes are conditional (status + updatedAt → 409 when changed meanwhile)
 *          - data scope: assigned = my buildings; own = contracts I created (outside → 404)
 *          - every change: a LeasingEvent + ONE audit row, places = the building + the unit(s)
 *          - rent (Step 39), in the SAME transaction: create from an offer → its booking deposit becomes the security deposit;
 *            activate → the rent schedule is generated (cheques received before are linked) and a renewal takes over the
 *            deposit of the old lease; terminate / close as expired → later installments are cancelled. Money lines of the
 *            timeline (type RENT) are sent only with rent.view. A contract with money on it can't be deleted (409)
 *          - Step 40: a lease may name an agent with commission terms (default: the "leasing" setting; editable while DRAFT /
 *            SIGNED) → the activation makes the commission (OWNER_BILLING lines: owner-billing.view); after activate / end the
 *            facility block for overdue rent follows (ArrearsRestrictionService)
 */
import { BadRequestException, ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import type { Contract, ContractStatus, LeasingEventType, Prisma } from "../../generated/prisma/client.js";
import { diffChanges } from "../../audit/audit-redact.js";
import { AuditService } from "../../audit/audit.service.js";
import { AUDIT_ENTITY } from "../../audit/audit.types.js";
import type { PlaceIds } from "../../audit/audit-labels.js";
import { actorCan, allowsBuilding, DataScopeService, type Actor } from "../../auth/data-scope.js";
import { withCodeRetry } from "../../common/codes.js";
import { StorageService } from "../../common/storage/storage.service.js";
import { PrismaService } from "../../prisma/prisma.service.js";
import { residentSchema } from "../../residents/resident.schema.js";
import { ResidentsService } from "../../residents/residents.service.js";
import { SettingsService } from "../../settings/settings.service.js";
import { addEvent, contractListWhere, contractScopeFilter, nextLeasingCode, plain, toDateCol, toNum, type Tx } from "../leasing-scope.js";
import { CONTRACT_STATUS_LABEL, contractMoveProblem } from "../leasing-status.js";
import { commissionTermsProblem } from "../commissions/commission-rules.js";
import { CommissionsService } from "../commissions/commissions.service.js";
import { DepositsService } from "../deposits/deposits.service.js";
import { OffersService } from "../offers/offers.service.js";
import { PartiesService } from "../parties/parties.service.js";
import { ArrearsRestrictionService, blockChanges, blockText } from "../rent/arrears-restriction.service.js";
import { qar } from "../rent/money.js";
import { RentLedgerService } from "../rent/rent-ledger.service.js";
import { lockContract } from "../rent/rent-scope.js";
import type {
    ActivateContractDto,
    ContractFilterDto,
    CreateContractDto,
    ExpireDto,
    LeaseContractDto,
    ManagementContractDto,
    NoticeDto,
    RenewDto,
    SignContractDto,
    TerminateDto,
    UpdateContractDto,
} from "./contract.schema.js";
import { HoldingsService } from "./holdings.service.js";
import { activationProblem, addDaysIso, endDateProblem, expiryInfo, freeMonthsProblem, holdingEnd, noticeProblem, termEndDate, termMonthsOf, termProblem } from "./lease-rules.js";
import { tenantResidentDto } from "./tenant-resident.js";

const CONTRACT_INCLUDE = {
    building: { select: { id: true, code: true, name: true } },
    ownerParty: { select: { id: true, code: true, name: true, type: true, phone: true, email: true } },
    tenantParty: { select: { id: true, code: true, name: true, type: true, phone: true, email: true, contactName: true } },
    resident: { select: { id: true, name: true, status: true, unitId: true, type: true } },
    units: { select: { unit: { select: { id: true, number: true } } }, orderBy: { unit: { number: "asc" } } },
    renewal: { select: { id: true, code: true, status: true } },
    renewalOf: { select: { id: true, code: true, status: true } },
    offer: { select: { id: true, code: true } },
    agentParty: { select: { id: true, code: true, name: true } },
} satisfies Prisma.ContractInclude;
type ContractRow = Prisma.ContractGetPayload<{ include: typeof CONTRACT_INCLUDE }>;

// Fields that may change after signing (everything else is frozen from SIGNED on)
const AFTER_SIGNING = ["registrationNumber", "registrationDate", "renewalTerms", "notes"] as const;
// …and while it is only SIGNED: the agent and the commission (made by the activation, Step 40)
const COMMISSION_FIELDS = ["agentPartyId", "commissionBasis", "commissionValue", "commissionPayer"] as const;

// Labels used in summaries
const KIND_LABEL = { TENANT_LEASE: "lease", MANAGEMENT: "management agreement" } as const;

type Who = { userId: string | null; name: string };
type CommissionInput = Partial<Pick<LeaseContractDto, "agentPartyId" | "commissionBasis" | "commissionValue" | "commissionPayer">>;

@Injectable()
export class ContractsService {
    constructor(
        private readonly prisma: PrismaService,
        private readonly audit: AuditService,
        private readonly scopes: DataScopeService,
        private readonly settings: SettingsService,
        private readonly residents: ResidentsService, // CORE: the Master Tenant, stays and lease dates (one copy of the rules)
        private readonly storage: StorageService, // core: documents' files removed after a delete
        private readonly parties: PartiesService,
        private readonly offers: OffersService,
        private readonly holdings: HoldingsService,
        private readonly rent: RentLedgerService, // Step 39: the schedule (activate / end)
        private readonly deposits: DepositsService, // Step 39: booking → security deposit, old lease → renewal
        private readonly commissions: CommissionsService, // Step 40: the agent's commission (activate)
        private readonly restriction: ArrearsRestrictionService, // Step 40: facility block for overdue rent
    ) { }

    // ---------- Reads ----------

    async findAll(companyCode: string, userId: string, filter: ContractFilterDto) {
        const actor = await this.scopes.actor(userId);
        const today = await this.today(companyCode);
        const rows = await this.prisma.contract.findMany({
            where: { AND: [{ company: { code: companyCode } }, contractScopeFilter(actor.scope), ...contractListWhere(filter, today)] },
            include: CONTRACT_INCLUDE,
            orderBy: filter.expiring ? [{ endDate: "asc" }, { code: "asc" }] : [{ createdAt: "desc" }],
        });
        return rows.map((c) => toRow(c, today));
    }

    // One contract + timeline + documents (only with contract-documents.view — personal data)
    async findOne(companyCode: string, userId: string, id: string) {
        const actor = await this.scopes.actor(userId);
        const today = await this.today(companyCode);
        const contract = await this.findVisible(companyCode, actor, id);
        // Money lines only with rent.view / owner-billing.view (the timeline itself needs only leasing.view)
        const hidden: LeasingEventType[] = [...(actorCan(actor, "rent.view") ? [] : ["RENT" as const]), ...(actorCan(actor, "owner-billing.view") ? [] : ["OWNER_BILLING" as const])];
        const events = await this.prisma.leasingEvent.findMany({ where: { contractId: id, type: { notIn: hidden } }, orderBy: { at: "desc" }, take: 300 });
        const documents = actorCan(actor, "contract-documents.view")
            ? await this.prisma.contractDocument.findMany({
                  where: { contractId: id },
                  select: { id: true, kind: true, title: true, fileName: true, mimeType: true, size: true, uploadedByName: true, createdAt: true },
                  orderBy: { createdAt: "desc" },
              })
            : null;
        return {
            ...toRow(contract, today),
            renewalTerms: contract.renewalTerms,
            terms: contract.terms,
            notes: contract.notes,
            events: events.map((e) => ({ id: e.id, type: e.type, message: e.message, actorName: e.actorName, at: e.at })),
            documents, // null = no permission (the page hides the card)
        };
    }

    // ---------- Create ----------

    async create(companyCode: string, userId: string, dto: CreateContractDto) {
        const actor = await this.scopes.actor(userId);
        return dto.kind === "TENANT_LEASE" ? this.createLease(companyCode, actor, dto) : this.createManagement(companyCode, actor, dto);
    }

    private async createLease(companyCode: string, actor: Actor, dto: LeaseContractDto) {
        const setting = await this.settings.getSetting(companyCode, "leasing");
        const offer = dto.offerId ? await this.offers.findAccepted(companyCode, actor, dto.offerId) : null;

        // The unit and the terms: from the offer, or from the body
        const unit = offer ? { id: offer.unitId, number: offer.unit.number, buildingId: offer.buildingId, companyId: offer.companyId } : await this.checkUnit(companyCode, actor, dto.unitId!);
        const startDate = offer ? plain(offer.startDate)! : dto.startDate!;
        const endDate = offer ? plain(offer.endDate)! : dto.endDate!;
        const monthlyRent = offer ? toNum(offer.monthlyRent)! : dto.monthlyRent!;
        const freeMonths = offer ? offer.freeMonths : (dto.freeMonths ?? 0);
        this.assertTerms(startDate, endDate, freeMonths);

        const owner = await this.parties.assertParty(unit.companyId, dto.ownerPartyId, "Owner / landlord");
        if (dto.residentId) await this.assertCurrentMasterTenant(unit.companyId, dto.residentId, unit.id);
        // The tenant: the chosen party (an offer: its enquiry's party), else the existing Master Tenant (party made below)
        const tenantPartyId = dto.tenantPartyId ?? offer?.enquiry.partyId ?? null;
        const tenant = tenantPartyId ? await this.parties.assertParty(unit.companyId, tenantPartyId, "Tenant") : null;
        const fromResident = !tenant && dto.residentId ? await this.residentAsParty(unit.companyId, dto.residentId) : null;
        if (!tenant && !fromResident) throw new BadRequestException("Select the tenant (the enquiry has no party yet)");
        if (tenant && tenant.id === owner.id) throw new BadRequestException("The tenant and the landlord must be different parties");
        const tenantName = tenant?.name ?? fromResident!.name;
        const agent = await this.commissionTerms(companyCode, unit.companyId, { ...dto, agentPartyId: dto.agentPartyId === undefined ? offer?.agentPartyId : dto.agentPartyId });

        const data = {
            kind: "TENANT_LEASE" as const,
            companyId: unit.companyId,
            buildingId: unit.buildingId,
            offerId: offer?.id ?? null,
            ownerPartyId: owner.id,
            residentId: dto.residentId ?? null,
            startDate: toDateCol(startDate)!,
            endDate: toDateCol(endDate)!,
            monthlyRent,
            paymentFrequency: offer?.paymentFrequency ?? dto.paymentFrequency!,
            chequeCount: offer?.chequeCount ?? dto.chequeCount!,
            depositAmount: offer ? toNum(offer.depositAmount) : (dto.depositAmount ?? round2(monthlyRent * setting.defaultDepositMonths)),
            freeMonths,
            ...agent,
            renewalTerms: dto.renewalTerms || null,
            noticeMonths: dto.noticeMonths ?? setting.defaultNoticeMonths,
            terms: offer?.terms ?? dto.terms ?? null,
            registrationNumber: dto.registrationNumber || null,
            registrationDate: toDateCol(dto.registrationDate),
            notes: dto.notes || null,
            createdById: actor.userId,
            createdByName: actor.name,
        };

        const today = await this.today(companyCode);

        return withCodeRetry(() =>
            this.prisma.$transaction(async (tx) => {
                await this.holdings.assertUnitFree(tx, { unitId: unit.id, unitNumber: unit.number, startDate, endDate }, { offerId: offer?.id });
                const tenantPartyId = tenant?.id ?? (await this.partyForResident(tx, unit.companyId, fromResident!, actor));
                const code = await nextLeasingCode((a) => tx.contract.findFirst(a), unit.companyId, "LSE-", 6);
                const contract = await tx.contract.create({ data: { ...data, tenantPartyId, code, units: { create: { companyId: unit.companyId, unitId: unit.id } } }, select: { id: true, code: true } });
                if (offer) await this.offers.markContracted(tx, offer, contract.code, actor);
                // The booking deposit of the offer becomes this lease's security deposit
                const moved = offer ? await this.deposits.moveFromOffer(tx, offer, contract, today, actor) : 0;
                if (moved) await addEvent(tx, unit.companyId, { contractId: contract.id }, "RENT", `Booking deposit ${qar(moved)} of ${offer!.code} moved to the security deposit`, actor);
                await addEvent(tx, unit.companyId, { contractId: contract.id }, "CREATED", `Lease drafted for ${unit.number}${offer ? ` from offer ${offer.code}` : ""} (${startDate} → ${endDate})`, actor);
                await this.audit.log(tx, {
                    companyId: unit.companyId,
                    action: "CREATE",
                    entityType: AUDIT_ENTITY.contract,
                    entityId: contract.id,
                    entityCode: contract.code,
                    summary: `Lease ${contract.code} for ${unit.number}: ${tenantName}, QAR ${monthlyRent}/month, ${startDate} → ${endDate}${offer ? ` (from ${offer.code})` : ""}${fromResident ? " (existing Master Tenant)" : ""}`,
                    places: [{ buildingId: unit.buildingId, unitId: unit.id }],
                });
                return contract;
            }),
        );
    }

    private async createManagement(companyCode: string, actor: Actor, dto: ManagementContractDto) {
        const setting = await this.settings.getSetting(companyCode, "leasing");
        const building = await this.checkBuilding(companyCode, actor, dto.buildingId);
        const units = await this.checkBuildingUnits(building.id, dto.unitIds);
        this.assertTerms(dto.startDate, dto.endDate, 0);
        const owner = await this.parties.assertParty(building.companyId, dto.ownerPartyId, "Owner");

        return withCodeRetry(() =>
            this.prisma.$transaction(async (tx) => {
                await this.holdings.assertManagementFree(tx, { buildingId: building.id, unitIds: units.map((u) => u.id), startDate: dto.startDate, endDate: dto.endDate });
                const code = await nextLeasingCode((a) => tx.contract.findFirst(a), building.companyId, "MGT-", 4);
                const contract = await tx.contract.create({
                    data: {
                        kind: "MANAGEMENT",
                        code,
                        companyId: building.companyId,
                        buildingId: building.id,
                        ownerPartyId: owner.id,
                        startDate: toDateCol(dto.startDate)!,
                        endDate: toDateCol(dto.endDate)!,
                        feeType: dto.feeType,
                        feeValue: dto.feeValue,
                        paymentFrequency: dto.paymentFrequency,
                        services: dto.services,
                        renewalTerms: dto.renewalTerms || null,
                        noticeMonths: dto.noticeMonths ?? setting.defaultNoticeMonths,
                        terms: dto.terms || null,
                        registrationNumber: dto.registrationNumber || null,
                        registrationDate: toDateCol(dto.registrationDate),
                        notes: dto.notes || null,
                        createdById: actor.userId,
                        createdByName: actor.name,
                        units: { create: units.map((u) => ({ companyId: building.companyId, unitId: u.id })) },
                    },
                    select: { id: true, code: true },
                });
                const scope = units.length ? `${units.length} unit(s)` : "the whole building";
                await addEvent(tx, building.companyId, { contractId: contract.id }, "CREATED", `Management agreement drafted for ${building.code}, ${scope} (${dto.startDate} → ${dto.endDate})`, actor);
                await this.audit.log(tx, {
                    companyId: building.companyId,
                    action: "CREATE",
                    entityType: AUDIT_ENTITY.contract,
                    entityId: contract.id,
                    entityCode: contract.code,
                    summary: `Management agreement ${contract.code} with ${owner.name} for ${building.code} (${scope}), ${feeText(dto.feeType, dto.feeValue)}`,
                    places: placesOf(building.id, units.map((u) => u.id)),
                });
                return contract;
            }),
        );
    }

    // ---------- Edit ----------

    async update(companyCode: string, userId: string, id: string, dto: UpdateContractDto) {
        const actor = await this.scopes.actor(userId);
        const current = await this.findVisible(companyCode, actor, id);
        if (!["DRAFT", "SIGNED", "ACTIVE"].includes(current.status)) throw new ConflictException(`${current.code} is ${CONTRACT_STATUS_LABEL[current.status].toLowerCase()} — it can't be edited`);

        // After signing only registration, renewal terms and notes may change
        const before = editable(current);
        const after: Record<string, unknown> = { ...before };
        for (const [key, value] of Object.entries(dto)) if (value !== undefined) after[key] = value;
        // The agent and commission (a lease only): what isn't typed comes from the setting; no agent → no terms
        if (COMMISSION_FIELDS.some((k) => dto[k] !== undefined)) {
            if (current.kind !== "TENANT_LEASE" && after.agentPartyId) throw new BadRequestException("Only a tenant lease can have an agent");
            // The party was checked when it was chosen (it may have been deactivated since)
            Object.assign(after, await this.commissionTerms(companyCode, current.companyId, after as CommissionInput, after.agentPartyId === before.agentPartyId));
        }
        if (current.status !== "DRAFT") {
            const allowed: readonly string[] = current.status === "SIGNED" ? [...AFTER_SIGNING, ...COMMISSION_FIELDS] : AFTER_SIGNING;
            const frozen = Object.keys(diffChanges(before, after)).filter((k) => !allowed.includes(k));
            if (frozen.length) throw new ConflictException(`${current.code} is ${CONTRACT_STATUS_LABEL[current.status].toLowerCase()} — only the registration, renewal terms and notes can change (renew it to change the terms)`);
        }
        if (current.kind === "TENANT_LEASE" && dto.unitIds && (dto.unitIds.length !== 1 || dto.unitIds[0] !== before.unitIds[0])) {
            throw new BadRequestException("A lease stays on its unit — cancel it and make a new one for another unit");
        }

        const startDate = (after.startDate as string);
        const endDate = (after.endDate as string);
        this.assertTerms(startDate, endDate, Number(after.freeMonths ?? 0));
        if (after.ownerPartyId !== before.ownerPartyId) await this.parties.assertParty(current.companyId, (after.ownerPartyId as string), "Owner / landlord");
        if (after.tenantPartyId && after.tenantPartyId !== before.tenantPartyId) await this.parties.assertParty(current.companyId, (after.tenantPartyId as string), "Tenant");
        if (after.residentId && after.residentId !== before.residentId) await this.assertCurrentMasterTenant(current.companyId, (after.residentId as string), before.unitIds[0]);
        const unitIds = current.kind === "MANAGEMENT" ? (await this.checkBuildingUnits(current.buildingId, after.unitIds as string[])).map((u) => u.id) : before.unitIds;

        const changes = diffChanges(before, { ...after, unitIds });
        if (!Object.keys(changes).length) return { ok: true };
        const datesChanged = !!(changes.startDate || changes.endDate || changes.unitIds);

        await this.prisma.$transaction(async (tx) => {
            if (datesChanged) await this.assertFree(tx, current, startDate, endDate, unitIds);
            const saved = await tx.contract.updateMany({
                where: { id, status: current.status, updatedAt: current.updatedAt },
                data: {
                    ownerPartyId: (after.ownerPartyId as string),
                    tenantPartyId: (after.tenantPartyId as string | null) ?? null,
                    residentId: current.status === "DRAFT" ? ((after.residentId as string | null) ?? null) : current.residentId,
                    startDate: toDateCol(startDate)!,
                    endDate: toDateCol(endDate)!,
                    monthlyRent: after.monthlyRent as number | null,
                    paymentFrequency: after.paymentFrequency as Contract["paymentFrequency"],
                    chequeCount: after.chequeCount as number | null,
                    depositAmount: after.depositAmount as number | null,
                    freeMonths: Number(after.freeMonths ?? 0),
                    feeType: after.feeType as Contract["feeType"],
                    feeValue: after.feeValue as number | null,
                    services: after.services as string[],
                    agentPartyId: (after.agentPartyId as string | null) ?? null,
                    commissionBasis: after.commissionBasis as Contract["commissionBasis"],
                    commissionValue: after.commissionValue as number | null,
                    commissionPayer: after.commissionPayer as Contract["commissionPayer"],
                    renewalTerms: (after.renewalTerms as string | null) || null,
                    noticeMonths: Number(after.noticeMonths),
                    terms: (after.terms as string | null) || null,
                    registrationNumber: (after.registrationNumber as string | null) || null,
                    registrationDate: toDateCol(after.registrationDate as string | null),
                    notes: (after.notes as string | null) || null,
                },
            });
            if (saved.count === 0) throw new ConflictException("This contract was just changed by someone else — reload and try again");
            if (current.kind === "MANAGEMENT" && changes.unitIds) {
                await tx.contractUnit.deleteMany({ where: { contractId: id } });
                await tx.contractUnit.createMany({ data: unitIds.map((unitId) => ({ companyId: current.companyId, contractId: id, unitId })) });
            }
            await addEvent(tx, current.companyId, { contractId: id }, "UPDATED", `Edited: ${Object.keys(changes).join(", ")}`, actor);
            await this.audit.log(tx, {
                action: "UPDATE",
                entityType: AUDIT_ENTITY.contract,
                entityId: id,
                entityCode: current.code,
                summary: `Edited ${KIND_LABEL[current.kind]} ${current.code}`,
                changes,
                places: placesOf(current.buildingId, [...new Set([...before.unitIds, ...unitIds])]),
            });
        });
        return { ok: true };
    }

    // ---------- Flow ----------

    // DRAFT → SIGNED (signed on a day up to today; registration optional here)
    async sign(companyCode: string, userId: string, id: string, dto: SignContractDto) {
        const actor = await this.scopes.actor(userId);
        const c = await this.findVisible(companyCode, actor, id);
        const today = await this.today(companyCode);
        if (dto.signedOn > today) throw new BadRequestException("The signing date can't be in the future");
        await this.move(c, "SIGNED", actor, async (tx) => {
            await this.assertFree(tx, c, plain(c.startDate)!, plain(c.endDate)!, unitIdsOf(c));
            return {
                data: {
                    signedOn: toDateCol(dto.signedOn),
                    ...(dto.registrationNumber ? { registrationNumber: dto.registrationNumber } : {}),
                    ...(dto.registrationDate ? { registrationDate: toDateCol(dto.registrationDate) } : {}),
                },
                message: `Signed on ${dto.signedOn}${dto.registrationNumber ? ` — registration ${dto.registrationNumber}` : ""}`,
            };
        });
        return { ok: true };
    }

    // SIGNED → ACTIVE: move-in (lease) / start (agreement) — the hand-off to the core residents (see the header)
    async activate(companyCode: string, userId: string, id: string, dto: ActivateContractDto) {
        const actor = await this.scopes.actor(userId);
        const c = await this.findVisible(companyCode, actor, id);
        const flow = contractMoveProblem(c.status, "ACTIVE");
        if (flow) throw new ConflictException(flow);
        const today = await this.today(companyCode);
        const startDate = plain(c.startDate)!;
        const endDate = plain(c.endDate)!;
        const moveIn = dto.moveInDate ?? today;
        const problem = activationProblem({ startDate, endDate }, today, moveIn);
        if (problem) throw new BadRequestException(problem);

        const setting = await this.settings.getSetting(companyCode, "leasing");
        const registered = !!(c.registrationNumber && c.registrationDate);
        if (!registered && setting.requireRegistrationToActivate) throw new BadRequestException("Enter the lease registration number and date first (Leasing settings)");
        const warnings = registered ? [] : ["No lease registration number / date yet — add them when the lease is registered"];

        // The contract this one renews must still be active
        const renewed = c.renewalOfId ? await this.prisma.contract.findUnique({ where: { id: c.renewalOfId }, select: { id: true, code: true, status: true, residentId: true, updatedAt: true } }) : null;
        if (renewed && renewed.status !== "ACTIVE") throw new ConflictException(`${renewed.code} is ${CONTRACT_STATUS_LABEL[renewed.status].toLowerCase()} — this renewal can't start; make a new contract instead`);

        if (c.agentPartyId && renewed && !setting.commissionOnRenewal) warnings.push("No commission was made for the agent — renewals don't make one (Leasing settings)");

        let residentId: string | null = c.residentId;
        // Retried once when a commission takes the same COM- number at the same moment
        const work = async (tx: Tx) => {
            let auditNote = ""; // audit only: the commission's timeline line needs owner-billing.view
            await this.assertFree(tx, c, startDate, endDate, unitIdsOf(c), renewed ? [renewed.id] : []);
            let how = "";
            if (c.kind === "TENANT_LEASE") {
                const unitId = unitIdsOf(c)[0];
                const dates = { leaseStart: startDate, leaseEnd: endDate };
                if (renewed) {
                    // Same tenant, new dates — their stay goes on. They must still be the unit's current Master Tenant
                    // (same check as the existing-tenant path); a deleted resident → choose the tenant again
                    if (!renewed.residentId) throw new BadRequestException(`Choose the tenant again — the resident of ${renewed.code} no longer exists`);
                    await this.assertCurrentMasterTenant(c.companyId, renewed.residentId, unitId, tx);
                    await this.residents.setLeaseDates(companyCode, renewed.residentId, dates, c.code, tx);
                    residentId = renewed.residentId;
                    how = " — lease dates of the tenant updated";
                } else if (c.residentId) {
                    // An existing Master Tenant (a lease that already ran before the system)
                    await this.assertCurrentMasterTenant(c.companyId, c.residentId, unitId, tx);
                    await this.residents.setLeaseDates(companyCode, c.residentId, dates, c.code, tx);
                    how = " — lease dates of the current Master Tenant updated";
                } else {
                    // A new Master Tenant moves in: the core resident rules (one Master Tenant per unit, email, Qatar rules)
                    const tenant = await tx.leaseParty.findUniqueOrThrow({ where: { id: c.tenantPartyId! } });
                    const body = residentSchema.safeParse(tenantResidentDto(tenant, { unitId, moveInDate: moveIn, ...dates }));
                    if (!body.success) throw new BadRequestException(`Tenant details (${tenant.code}): ${body.error.issues[0]?.message ?? "invalid"} — fix the party first`);
                    const resident = await this.residents.create(companyCode, body.data, tx);
                    residentId = resident.id;
                    how = ` — ${resident.name} added as Master Tenant (moved in ${moveIn})`;
                }
            }
            if (renewed) await this.closeRenewed(tx, c, renewed, actor);
            if (c.kind === "TENANT_LEASE") {
                // Rent (Step 39): the schedule from the frozen terms, and the deposit the old lease holds
                await lockContract(tx, c.id);
                const schedule = await this.rent.generate(tx, c, actor);
                how += ` — rent schedule: ${schedule.count} installment(s)`;
                const moved = renewed ? await this.deposits.moveFromRenewed(tx, renewed, c, today, actor) : 0;
                if (moved) await addEvent(tx, c.companyId, { contractId: c.id }, "RENT", `Security deposit ${qar(moved)} taken over from ${renewed!.code}`, actor);
                const commission = await this.commissions.createForActivation(tx, c, setting.commissionOnRenewal, actor);
                if (commission) auditNote = ` — ${commission}`;
            }
            return { data: { activatedOn: toDateCol(moveIn), residentId }, message: `Activated (${c.kind === "TENANT_LEASE" ? "moved in" : "started"} ${moveIn})${how}`, auditNote };
        };
        if (c.agentPartyId) await withCodeRetry(() => this.move(c, "ACTIVE", actor, work));
        else await this.move(c, "ACTIVE", actor, work);
        return { ok: true, residentId, warnings };
    }

    // ACTIVE: notice given → the planned end (the contract stays ACTIVE until the move-out)
    async giveNotice(companyCode: string, userId: string, id: string, dto: NoticeDto) {
        const actor = await this.scopes.actor(userId);
        const c = await this.findVisible(companyCode, actor, id);
        if (c.status !== "ACTIVE") throw new ConflictException(`${c.code} is ${CONTRACT_STATUS_LABEL[c.status].toLowerCase()} — notice is for active contracts`);
        this.assertNoOpenRenewal(c);
        const today = await this.today(companyCode);
        const problem = noticeProblem(dto.noticeGivenOn, dto.plannedEndDate, today, { endDate: plain(c.endDate)! });
        if (problem) throw new BadRequestException(problem);

        await this.prisma.$transaction(async (tx) => {
            const saved = await tx.contract.updateMany({
                where: { id, status: "ACTIVE", updatedAt: c.updatedAt },
                data: { noticeGivenOn: toDateCol(dto.noticeGivenOn), plannedEndDate: toDateCol(dto.plannedEndDate), endReason: dto.reason },
            });
            if (saved.count === 0) throw new ConflictException("This contract was just changed by someone else — reload and try again");
            await addEvent(tx, c.companyId, { contractId: id }, "NOTE", `Notice given on ${dto.noticeGivenOn}: ends on ${dto.plannedEndDate} — ${dto.reason}`, actor);
            await this.audit.log(tx, {
                action: "UPDATE",
                entityType: AUDIT_ENTITY.contract,
                entityId: id,
                entityCode: c.code,
                summary: `Notice on ${KIND_LABEL[c.kind]} ${c.code}: ends on ${dto.plannedEndDate} (${dto.reason})`,
                changes: { plannedEndDate: { from: plain(c.plannedEndDate), to: dto.plannedEndDate }, noticeGivenOn: { from: plain(c.noticeGivenOn), to: dto.noticeGivenOn } },
                places: placesOf(c.buildingId, unitIdsOf(c)),
            });
        });
        return { ok: true };
    }

    // ACTIVE → TERMINATED (early end, reason ≥ 10); a lease moves its Master Tenant out on that day
    async terminate(companyCode: string, userId: string, id: string, dto: TerminateDto) {
        return this.end(companyCode, userId, id, "TERMINATED", dto.endedOn, dto.reason);
    }

    // ACTIVE → EXPIRED after the (planned) end date (default end day = that date)
    async closeExpired(companyCode: string, userId: string, id: string, dto: ExpireDto) {
        return this.end(companyCode, userId, id, "EXPIRED", dto.endedOn, dto.note || null);
    }

    // A new linked DRAFT starting the day after the end (same length unless given; terms copied, rent may change)
    async renew(companyCode: string, userId: string, id: string, dto: RenewDto) {
        const actor = await this.scopes.actor(userId);
        const c = await this.findVisible(companyCode, actor, id);
        if (c.status !== "ACTIVE") throw new ConflictException(`${c.code} is ${CONTRACT_STATUS_LABEL[c.status].toLowerCase()} — only an active contract can be renewed`);
        if (c.renewal) throw new ConflictException(`${c.code} already has a renewal (${c.renewal.code})`);
        if (c.plannedEndDate) throw new ConflictException(`Notice was given on ${c.code} (ends ${plain(c.plannedEndDate)}) — it can't be renewed`);

        const oldStart = plain(c.startDate)!;
        const oldEnd = plain(c.endDate)!;
        const startDate = addDaysIso(oldEnd, 1);
        const months = dto.termMonths ?? termMonthsOf(oldStart, oldEnd) ?? 12;
        const endDate = termEndDate(startDate, months);
        const unitIds = unitIdsOf(c);
        const prefix = c.kind === "TENANT_LEASE" ? "LSE-" : "MGT-";
        const { commissionOnRenewal } = await this.settings.getSetting(companyCode, "leasing");

        return withCodeRetry(() =>
            this.prisma.$transaction(async (tx) => {
                await this.assertFree(tx, c, startDate, endDate, unitIds, [c.id]);
                const code = await nextLeasingCode((a) => tx.contract.findFirst(a), c.companyId, prefix, prefix === "LSE-" ? 6 : 4);
                const renewal = await tx.contract.create({
                    data: {
                        kind: c.kind,
                        code,
                        companyId: c.companyId,
                        buildingId: c.buildingId,
                        ownerPartyId: c.ownerPartyId,
                        tenantPartyId: c.tenantPartyId,
                        residentId: c.residentId,
                        renewalOfId: c.id,
                        startDate: toDateCol(startDate)!,
                        endDate: toDateCol(endDate)!,
                        monthlyRent: dto.monthlyRent ?? c.monthlyRent,
                        paymentFrequency: c.paymentFrequency,
                        chequeCount: c.chequeCount,
                        depositAmount: c.depositAmount,
                        freeMonths: 0, // free months are for the first term
                        // The agent again only when renewals make a commission (setting)
                        ...(commissionOnRenewal ? { agentPartyId: c.agentPartyId, commissionBasis: c.commissionBasis, commissionValue: c.commissionValue, commissionPayer: c.commissionPayer } : {}),
                        feeType: c.feeType,
                        feeValue: dto.feeValue ?? c.feeValue,
                        services: c.services,
                        renewalTerms: c.renewalTerms,
                        noticeMonths: c.noticeMonths,
                        terms: c.terms,
                        createdById: actor.userId,
                        createdByName: actor.name,
                        units: { create: unitIds.map((unitId) => ({ companyId: c.companyId, unitId })) },
                    },
                    select: { id: true, code: true },
                });
                await addEvent(tx, c.companyId, { contractId: renewal.id }, "CREATED", `Renewal of ${c.code} drafted (${startDate} → ${endDate})`, actor);
                await addEvent(tx, c.companyId, { contractId: c.id }, "NOTE", `Renewal ${renewal.code} drafted (${startDate} → ${endDate})`, actor);
                await this.audit.log(tx, {
                    action: "CREATE",
                    entityType: AUDIT_ENTITY.contract,
                    entityId: renewal.id,
                    entityCode: renewal.code,
                    summary: `Renewal ${renewal.code} of ${c.code} (${startDate} → ${endDate})${dto.monthlyRent ? `, QAR ${dto.monthlyRent}/month` : ""}`,
                    places: placesOf(c.buildingId, unitIds),
                });
                return renewal;
            }),
        );
    }

    // DRAFT / SIGNED → CANCELLED (reason); a cancelled renewal is unlinked so another one can be made
    async cancel(companyCode: string, userId: string, id: string, reason: string) {
        const actor = await this.scopes.actor(userId);
        const c = await this.findVisible(companyCode, actor, id);
        await this.move(c, "CANCELLED", actor, async () => ({
            data: { endReason: reason, renewalOfId: null },
            message: `Cancelled: ${reason}${c.renewalOf ? ` (was the renewal of ${c.renewalOf.code})` : ""}`,
        }));
        return { ok: true };
    }

    // Only DRAFT / CANCELLED, not made from an offer (the offer keeps it), no renewal pointing to it
    async remove(companyCode: string, userId: string, id: string) {
        const actor = await this.scopes.actor(userId);
        const c = await this.findVisible(companyCode, actor, id);
        if (!["DRAFT", "CANCELLED"].includes(c.status)) throw new ConflictException(`${c.code} is ${CONTRACT_STATUS_LABEL[c.status].toLowerCase()} — it is kept as history`);
        if (c.offerId) throw new ConflictException(`${c.code} was made from offer ${c.offer?.code} — cancel it instead`);
        if (c.renewal) throw new ConflictException(`${c.code} has a renewal (${c.renewal.code}) — delete that first`);
        // Money on it (a deposit or cheques taken before it was cancelled) is kept as history
        const money = (await this.prisma.deposit.count({ where: { contractId: id } })) + (await this.prisma.rentCheque.count({ where: { contractId: id } }));
        if (money) throw new ConflictException(`${c.code} has a deposit or cheques — it is kept as history`);
        const files = await this.prisma.contractDocument.findMany({ where: { contractId: id }, select: { storedName: true } });
        await this.prisma.$transaction(async (tx) => {
            await tx.contract.delete({ where: { id } });
            await this.audit.log(tx, { action: "DELETE", entityType: AUDIT_ENTITY.contract, entityId: id, entityCode: c.code, summary: `Deleted ${KIND_LABEL[c.kind]} ${c.code}`, places: placesOf(c.buildingId, unitIdsOf(c)) });
        });
        await this.storage.removeQuietly(files.map((f) => f.storedName)); // after the commit
        return { ok: true };
    }

    // A contract in scope (404 otherwise) — documents and history read through it
    async findVisible(companyCode: string, actor: Actor, id: string): Promise<ContractRow> {
        const c = await this.prisma.contract.findFirst({ where: { AND: [{ id, company: { code: companyCode } }, contractScopeFilter(actor.scope)] }, include: CONTRACT_INCLUDE });
        if (!c) throw new NotFoundException("Contract not found");
        return c;
    }

    // ---------- Private ----------

    // TERMINATED / EXPIRED: the end day, the move-out through the core residents, ONE transaction
    private async end(companyCode: string, userId: string, id: string, to: "TERMINATED" | "EXPIRED", endedOnInput: string | undefined, reason: string | null) {
        const actor = await this.scopes.actor(userId);
        const c = await this.findVisible(companyCode, actor, id);
        const flow = contractMoveProblem(c.status, to);
        if (flow) throw new ConflictException(flow);
        this.assertNoOpenRenewal(c);
        const today = await this.today(companyCode);
        const effectiveEnd = holdingEnd({ endDate: plain(c.endDate)!, plannedEndDate: plain(c.plannedEndDate) });
        const endedOn = endedOnInput ?? effectiveEnd;
        const problem = endDateProblem(endedOn, today, plain(c.activatedOn), to === "EXPIRED" ? "expire" : "terminate", effectiveEnd);
        if (problem) throw new BadRequestException(problem);

        let movedOut = false;
        let message = "";
        await this.move(c, to, actor, async (tx) => {
            let how = "";
            if (c.kind === "TENANT_LEASE") {
                // Move-out ONLY when the linked resident is current AND still lives in one of this contract's units;
                // otherwise (no resident, moved out, moved to another unit) the contract closes alone
                const resident = c.residentId ? await tx.resident.findUnique({ where: { id: c.residentId }, select: { status: true, name: true, unitId: true } }) : null;
                if (c.residentId && resident && CURRENT_RESIDENT.includes(resident.status) && unitIdsOf(c).includes(resident.unitId)) {
                    await this.residents.setStatus(companyCode, c.residentId, "INACTIVE", endedOn, tx);
                    movedOut = true;
                    how = ` — ${resident.name} moved out on ${endedOn}`;
                } else {
                    how = " — the tenant no longer lives in this unit";
                }
                // Rent (Step 39): what is due after the end day is cancelled (the running period stays due)
                await lockContract(tx, c.id);
                const rent = await this.rent.closeWithContract(tx, c.id, endedOn, actor);
                if (rent.cancelled) how += ` — ${rent.cancelled} later rent installment(s) cancelled`;
                if (rent.chequesToReturn) how += `, ${rent.chequesToReturn} cheque(s) to return to the tenant`;
                if (rent.credit) await addEvent(tx, c.companyId, { contractId: c.id }, "RENT", `${qar(rent.credit)} paid for the cancelled installments is kept as tenant credit`, actor);
            }
            const label = to === "TERMINATED" ? "Terminated" : "Closed as expired";
            message = `${label} on ${endedOn}${how}`;
            return { data: { endedOn: toDateCol(endedOn), endReason: reason ?? c.endReason }, message: `${label} on ${endedOn}${reason ? `: ${reason}` : ""}${how}` };
        });
        // movedOut false = only the contract closed (the page shows the message)
        return { ok: true, movedOut, message };
    }

    // The move itself: flow check → work (locks, checks, hand-off) → conditional update + event + ONE audit row
    private async move(c: ContractRow, to: ContractStatus, actor: Actor, work: (tx: Tx) => Promise<{ data: Prisma.ContractUncheckedUpdateManyInput; message: string; auditNote?: string }>) {
        const problem = contractMoveProblem(c.status, to);
        if (problem) throw new ConflictException(problem);
        await this.prisma.$transaction(async (tx) => {
            const { data, message, auditNote = "" } = await work(tx);
            const moved = await tx.contract.updateMany({ where: { id: c.id, status: c.status, updatedAt: c.updatedAt }, data: { ...data, status: to } });
            if (moved.count === 0) throw new ConflictException("This contract was just changed by someone else — reload and try again");
            await addEvent(tx, c.companyId, { contractId: c.id }, "STATUS_CHANGED", message, actor);
            // The lease started or ended → the facility block for overdue rent follows (Step 40), read after the new status
            const block = c.kind === "TENANT_LEASE" && ["ACTIVE", "TERMINATED", "EXPIRED"].includes(to) ? await this.restriction.sync(tx, c.id) : null;
            await this.audit.log(tx, {
                action: "STATUS_CHANGE",
                entityType: AUDIT_ENTITY.contract,
                entityId: c.id,
                entityCode: c.code,
                summary: `${KIND_LABEL[c.kind][0].toUpperCase()}${KIND_LABEL[c.kind].slice(1)} ${c.code}: ${CONTRACT_STATUS_LABEL[c.status]} → ${CONTRACT_STATUS_LABEL[to]} — ${message}${auditNote}${blockText(block)}`,
                changes: { status: { from: c.status, to }, ...blockChanges(block) },
                places: placesOf(c.buildingId, unitIdsOf(c)),
            });
        });
    }

    // The renewed contract → RENEWED (inside the renewal's activation)
    private async closeRenewed(tx: Tx, renewal: ContractRow, old: { id: string; code: string; updatedAt: Date }, actor: Who) {
        // It ends the day before the renewal starts (= its own end date)
        const endedOn = toDateCol(addDaysIso(plain(renewal.startDate)!, -1));
        const moved = await tx.contract.updateMany({ where: { id: old.id, status: "ACTIVE", updatedAt: old.updatedAt }, data: { status: "RENEWED", endedOn } });
        if (moved.count === 0) throw new ConflictException(`${old.code} was just changed by someone else — reload and try again`);
        await addEvent(tx, renewal.companyId, { contractId: old.id }, "STATUS_CHANGED", `Renewed by ${renewal.code}`, actor);
        await this.audit.log(tx, {
            action: "STATUS_CHANGE",
            entityType: AUDIT_ENTITY.contract,
            entityId: old.id,
            entityCode: old.code,
            summary: `${old.code}: Active → Renewed (by ${renewal.code})`,
            changes: { status: { from: "ACTIVE", to: "RENEWED" } },
            places: placesOf(renewal.buildingId, unitIdsOf(renewal)),
        });
    }

    // Overlap check of a contract (lease: its unit · agreement: its building), excluding itself and the given ones
    private async assertFree(tx: Tx, c: ContractRow, startDate: string, endDate: string, unitIds: string[], except: string[] = []) {
        if (c.kind === "TENANT_LEASE") {
            const unit = c.units[0].unit;
            await this.holdings.assertUnitFree(tx, { unitId: unit.id, unitNumber: unit.number, startDate, endDate }, { offerId: c.offerId, contractIds: [c.id, ...except] });
        } else {
            await this.holdings.assertManagementFree(tx, { buildingId: c.buildingId, unitIds, startDate, endDate }, [c.id, ...except]);
        }
    }

    // A notice / end / expiry while a renewal is being prepared would leave the renewal hanging
    private assertNoOpenRenewal(c: ContractRow) {
        if (c.renewal && ["DRAFT", "SIGNED"].includes(c.renewal.status)) {
            throw new ConflictException(`${c.renewal.code} renews this contract — activate or cancel it first`);
        }
    }

    // A unit from the BODY: this company's, in scope, a real unit (400)
    private async checkUnit(companyCode: string, actor: Actor, unitId: string) {
        const unit = await this.prisma.unit.findFirst({ where: { id: unitId, company: { code: companyCode } }, select: { id: true, number: true, category: true, buildingId: true, companyId: true } });
        if (!unit || !allowsBuilding(actor.scope, unit.buildingId)) throw new BadRequestException("Unit not found in your company");
        if (unit.category !== "UNIT") throw new BadRequestException(`${unit.number} is a common area — only units can be leased`);
        return unit;
    }

    // A building from the BODY: this company's and in scope (400)
    private async checkBuilding(companyCode: string, actor: Actor, buildingId: string) {
        const building = await this.prisma.building.findFirst({ where: { id: buildingId, company: { code: companyCode } }, select: { id: true, code: true, companyId: true } });
        if (!building || !allowsBuilding(actor.scope, building.id)) throw new BadRequestException("Building not found in your company");
        return building;
    }

    // Units of a management agreement: all in this building (400); none = the whole building
    private async checkBuildingUnits(buildingId: string, unitIds: string[]) {
        const ids = [...new Set(unitIds)];
        if (!ids.length) return [];
        const units = await this.prisma.unit.findMany({ where: { id: { in: ids }, buildingId }, select: { id: true, number: true } });
        if (units.length !== ids.length) throw new BadRequestException("Pick units of the agreement's building");
        return units;
    }

    // The resident must be a CURRENT Master Tenant of this unit (400)
    private async assertCurrentMasterTenant(companyId: string, residentId: string, unitId: string, db: PrismaService | Tx = this.prisma) {
        const r = await db.resident.findFirst({ where: { id: residentId, companyId }, select: { type: true, status: true, unitId: true, name: true } });
        if (!r || r.type !== "master_tenant" || r.status === "INACTIVE" || r.unitId !== unitId) {
            throw new BadRequestException("Choose a current Master Tenant of this unit (or leave it empty to add the tenant on move-in)");
        }
    }

    // The resident's details a tenant party is made from ("Existing tenant")
    private async residentAsParty(companyId: string, residentId: string) {
        const r = await this.prisma.resident.findFirst({ where: { id: residentId, companyId }, select: { name: true, phone: true, email: true, idType: true, idNumber: true } });
        if (!r) throw new BadRequestException("Choose a current Master Tenant of this unit");
        return r;
    }

    // The tenant party of an existing Master Tenant: their ACTIVE party with the same ID type + number (no second PTY for
    // the same person), else a new one made from the resident (same transaction; its own audit row)
    private async partyForResident(tx: Tx, companyId: string, r: { name: string; phone: string; email: string | null; idType: string | null; idNumber: string | null }, actor: Who) {
        if (r.idType && r.idNumber) {
            const same = await tx.leaseParty.findFirst({ where: { companyId, type: "INDIVIDUAL", status: "ACTIVE", idType: r.idType, idNumber: r.idNumber }, select: { id: true } });
            if (same) return same.id;
        }
        const code = await nextLeasingCode((a) => tx.leaseParty.findFirst(a), companyId, "PTY-", 4);
        const party = await tx.leaseParty.create({
            data: { companyId, code, type: "INDIVIDUAL", name: r.name, phone: r.phone, email: r.email, idType: r.idType, idNumber: r.idNumber, createdById: actor.userId, createdByName: actor.name },
            select: { id: true, code: true },
        });
        await this.audit.log(tx, {
            companyId,
            action: "CREATE",
            entityType: AUDIT_ENTITY.leaseParty,
            entityId: party.id,
            entityCode: party.code,
            summary: `Added person ${party.code} ${r.name} (from the existing Master Tenant)`,
        });
        return party.id;
    }

    // The agent and commission terms of a lease: typed, else the "leasing" setting; no agent → all empty
    private async commissionTerms(companyCode: string, companyId: string, input: CommissionInput, knownAgent = false) {
        if (!input.agentPartyId) return { agentPartyId: null, commissionBasis: null, commissionValue: null, commissionPayer: null };
        if (!knownAgent) await this.parties.assertAgent(companyId, input.agentPartyId);
        const setting = await this.settings.getSetting(companyCode, "leasing");
        const basis = input.commissionBasis ?? setting.commissionBasis;
        // The default value belongs to the default basis (0.5 month is not 0.5 %)
        const value = input.commissionValue ?? (basis === setting.commissionBasis ? setting.commissionValue : null);
        if (value === null) throw new BadRequestException("Enter the commission");
        const problem = commissionTermsProblem(basis, value);
        if (problem) throw new BadRequestException(problem);
        return { agentPartyId: input.agentPartyId, commissionBasis: basis, commissionValue: value, commissionPayer: input.commissionPayer ?? setting.commissionPayer };
    }

    // Term dates + free months → 400
    private assertTerms(startDate: string, endDate: string, freeMonths: number) {
        const problem = termProblem(startDate, endDate) ?? freeMonthsProblem(freeMonths, startDate, endDate);
        if (problem) throw new BadRequestException(problem);
    }

    private async today(companyCode: string) {
        return plain(await this.settings.companyToday(companyCode))!;
    }
}

// ---------- Helpers ----------

const round2 = (n: number) => Math.round(n * 100) / 100;

// A "current" resident (still living there) — the core meaning: ACTIVE or PENDING
const CURRENT_RESIDENT: string[] = ["ACTIVE", "PENDING"];

const unitIdsOf = (c: { units: { unit: { id: string } }[] }) => c.units.map((u) => u.unit.id);

// Audit / history places: the building, plus each unit (a whole-building agreement → the building only)
const placesOf = (buildingId: string, unitIds: string[]): PlaceIds[] => (unitIds.length ? unitIds.map((unitId) => ({ buildingId, unitId })) : [{ buildingId }]);

const feeText = (type: "PERCENT" | "FIXED", value: number) => (type === "PERCENT" ? `fee ${value}% of rent collected` : `fee QAR ${value} per period`);

// The editable values as plain JSON (Decimals → numbers, dates → "YYYY-MM-DD") — compared by update()
function editable(c: ContractRow) {
    return {
        ownerPartyId: c.ownerPartyId,
        tenantPartyId: c.tenantPartyId,
        residentId: c.residentId,
        unitIds: unitIdsOf(c),
        monthlyRent: toNum(c.monthlyRent),
        paymentFrequency: c.paymentFrequency,
        chequeCount: c.chequeCount,
        depositAmount: toNum(c.depositAmount),
        freeMonths: c.freeMonths,
        feeType: c.feeType,
        feeValue: toNum(c.feeValue),
        services: c.services,
        agentPartyId: c.agentPartyId,
        commissionBasis: c.commissionBasis,
        commissionValue: toNum(c.commissionValue),
        commissionPayer: c.commissionPayer,
        startDate: plain(c.startDate),
        endDate: plain(c.endDate),
        renewalTerms: c.renewalTerms,
        noticeMonths: c.noticeMonths,
        terms: c.terms,
        registrationNumber: c.registrationNumber,
        registrationDate: plain(c.registrationDate),
        notes: c.notes,
    };
}

// List / detail row: amounts as numbers, dates "YYYY-MM-DD", THE expiry info, and the "tenant moved out" warning
export function toRow(c: ContractRow, today: string) {
    const { building, ownerParty, tenantParty, resident, units, renewal, renewalOf, offer } = c;
    const expiry = expiryInfo({ status: c.status, startDate: plain(c.startDate)!, endDate: plain(c.endDate)!, plannedEndDate: plain(c.plannedEndDate), renewalStatus: renewal?.status ?? null }, today);
    // An ACTIVE lease whose Master Tenant was moved out (or deleted) in Users → the office should close the lease
    const residentWarning =
        c.kind === "TENANT_LEASE" && c.status === "ACTIVE" && (!resident || resident.status === "INACTIVE")
            ? resident
                ? "Tenant moved out in Users — close the lease"
                : "The tenant's resident record was deleted in Users — close the lease"
            : null;
    return {
        id: c.id,
        code: c.code,
        kind: c.kind,
        status: c.status,
        buildingId: building.id,
        buildingCode: building.code,
        buildingName: building.name,
        units: units.map((u) => u.unit),
        wholeBuilding: c.kind === "MANAGEMENT" && units.length === 0,
        ownerParty,
        tenantParty,
        resident: resident ? { id: resident.id, name: resident.name, status: resident.status } : null,
        residentWarning,
        startDate: plain(c.startDate),
        endDate: plain(c.endDate),
        monthlyRent: toNum(c.monthlyRent),
        paymentFrequency: c.paymentFrequency,
        chequeCount: c.chequeCount,
        depositAmount: toNum(c.depositAmount),
        freeMonths: c.freeMonths,
        feeType: c.feeType,
        feeValue: toNum(c.feeValue),
        services: c.services,
        // Agent and commission terms (Step 40)
        agent: c.agentParty ?? null,
        commissionBasis: c.commissionBasis,
        commissionValue: toNum(c.commissionValue),
        commissionPayer: c.commissionPayer,
        noticeMonths: c.noticeMonths,
        registrationNumber: c.registrationNumber,
        registrationDate: plain(c.registrationDate),
        signedOn: plain(c.signedOn),
        activatedOn: plain(c.activatedOn),
        noticeGivenOn: plain(c.noticeGivenOn),
        plannedEndDate: plain(c.plannedEndDate),
        endedOn: plain(c.endedOn),
        endReason: c.endReason,
        offer,
        renewal,
        renewalOf,
        expiry, // THE rule (lease-rules.ts) — the front end has none
        createdByName: c.createdByName,
        createdAt: c.createdAt,
        updatedAt: c.updatedAt,
    };
}
