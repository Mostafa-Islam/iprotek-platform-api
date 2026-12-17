/**
 * File: src/leasing/deposits/deposits.service.ts
 * Purpose: Booking and security deposits (Step 39, requirement #10). Rules: deposit-rules.ts.
 *          - booking deposit on an ACCEPTED offer; when a lease is made from the offer it moves to the lease's security deposit
 *            (moveFromOffer, inside ContractsService.create); the offer is withdrawn → refund or forfeit (rent.approve, reason)
 *          - security deposit on a SIGNED / ACTIVE lease, in parts if needed; never more than is still due. A renewal takes over
 *            what the old lease holds on its activation (moveFromRenewed): less than agreed → "top-up due", more → the extra
 *            stays held until settlement
 *          - settlement after the lease ended: deductions + refund = held → approve / reject (rent.approve, four-eyes setting)
 *            → paid out: the ledger rows are written then; "unpaid rent" also pays the oldest installments (method DEPOSIT)
 *          - heldAmount changes ONLY in move(), together with a DepositEntry; a wrong receipt is voided with a REVERSED row
 *          - every write locks the lease / offer row first and re-reads; one audit row (places = building + unit) + a RENT
 *            timeline line (shown only with rent.view)
 *          - data scope through the lease / offer (outside → 404)
 */
import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from "@nestjs/common";
import type { DepositEntryType, Prisma, RentPaymentMethod } from "../../generated/prisma/client.js";
import { AuditService } from "../../audit/audit.service.js";
import { AUDIT_ENTITY } from "../../audit/audit.types.js";
import { DataScopeService, type Actor } from "../../auth/data-scope.js";
import { withCodeRetry } from "../../common/codes.js";
import { PrismaService } from "../../prisma/prisma.service.js";
import { SettingsService } from "../../settings/settings.service.js";
import { addEvent, offerScopeFilter, plain, toDateCol, toNum, type Tx } from "../leasing-scope.js";
import type { ReasonDto } from "../leasing.schema.js";
import { allocateOldestFirst } from "../rent/allocation.js";
import { fromCents, qar, toCents } from "../rent/money.js";
import { LEASE_SELECT, placesOfLease, RentLedgerService, unitOf, type LeaseRow, type Who } from "../rent/rent-ledger.service.js";
import { depositListWhere, depositScope, lockContract, lockOffer } from "../rent/rent-scope.js";
import { freeClaimWhere } from "./deposit-claims.service.js";
import { approverProblem, DEDUCTION_LABEL, depositState, ENDED_CONTRACT_STATUSES, OFF_OFFER_STATUSES, settlementAmounts, topUpDue } from "./deposit-rules.js";
import type { ApproveSettlementDto, DepositFilterDto, PayOutDto, ReceiveDepositDto, RefundBookingDto, SettlementDto } from "./deposit.schema.js";

const OFFER_SELECT = {
    id: true,
    companyId: true,
    code: true,
    status: true,
    buildingId: true,
    unitId: true,
    unit: { select: { number: true } },
    building: { select: { id: true, code: true, name: true } },
    enquiry: { select: { prospectName: true } },
} satisfies Prisma.LeaseOfferSelect;

const DEPOSIT_INCLUDE = {
    contract: { select: LEASE_SELECT },
    offer: { select: OFFER_SELECT },
    entries: { orderBy: { at: "asc" }, include: { receipt: { select: { id: true, code: true } }, reversedBy: { select: { id: true } } } },
    settlements: { orderBy: { createdAt: "desc" }, include: { deductions: true } },
} satisfies Prisma.DepositInclude;
type DepositRow = Prisma.DepositGetPayload<{ include: typeof DEPOSIT_INCLUDE }>;

@Injectable()
export class DepositsService {
    constructor(
        private readonly prisma: PrismaService,
        private readonly audit: AuditService,
        private readonly scopes: DataScopeService,
        private readonly settings: SettingsService,
        private readonly ledger: RentLedgerService, // same module: leases, receipts, unpaid rent paid from a deposit
    ) { }

    // ---------- Reads ----------

    async findAll(companyCode: string, userId: string, filter: DepositFilterDto) {
        const actor = await this.scopes.actor(userId);
        const rows = await this.prisma.deposit.findMany({
            where: { AND: [{ company: { code: companyCode } }, depositScope(actor.scope), ...depositListWhere(filter)] },
            include: DEPOSIT_INCLUDE,
            orderBy: { createdAt: "desc" },
        });
        return rows.map(toRow);
    }

    // The deposit card of a lease page: agreed, held, carried over from the renewed lease, top-up due, ledger, settlements
    async ofLease(lease: LeaseRow, actor: Actor) {
        const deposit = await this.prisma.deposit.findUnique({ where: { contractId: lease.id }, include: DEPOSIT_INCLUDE });
        // A renewal that hasn't started: the old lease still holds the deposit — it moves on activation
        const waiting = lease.renewalOfId && ["DRAFT", "SIGNED"].includes(lease.status);
        const old = waiting ? await this.prisma.deposit.findUnique({ where: { contractId: lease.renewalOfId! }, select: { heldAmount: true, status: true } }) : null;
        const carriedOver = old?.status === "HELD" ? toNum(old.heldAmount)! : 0;
        const agreed = toNum(lease.depositAmount);
        const held = deposit ? toNum(deposit.heldAmount)! : 0;
        const open = ["SIGNED", "ACTIVE"].includes(lease.status);
        return {
            ...(deposit ? toRow(deposit) : { id: null, kind: "SECURITY" as const, status: null, state: "closed" as const, heldAmount: 0, entries: [], settlements: [] }),
            agreed,
            carriedOver,
            topUpDue: open ? topUpDue(agreed, held, carriedOver) : 0,
            canReceive: open,
            canSettle: !!deposit && depositState({ status: deposit.status, heldAmount: held, contractStatus: lease.status }) === "to-refund" && !deposit.settlements.some((s) => !s.closedAt),
            rentOwed: await this.ledger.rentOwed(this.prisma, lease.id, plain(lease.endedOn) ?? "9999-12-31"),
            claims: await this.freeClaims(lease.id), // proposed by other modules (Step 43)
            requestedByMe: !!deposit?.settlements.some((s) => !s.closedAt && s.requestedById === actor.userId), // four-eyes hint
        };
    }

    // Proposed deductions still to use or dismiss
    private async freeClaims(contractId: string) {
        const rows = await this.prisma.depositClaim.findMany({ where: { AND: [{ contractId }, freeClaimWhere] }, orderBy: { createdAt: "asc" }, select: { id: true, sourceCode: true, reason: true, amount: true, createdByName: true, createdAt: true } });
        return rows.map((c) => ({ ...c, amount: toNum(c.amount)! }));
    }

    // The booking deposit of an offer page (null = none yet)
    async ofOffer(companyCode: string, userId: string, offerId: string) {
        const actor = await this.scopes.actor(userId);
        const offer = await this.findOffer(companyCode, actor, offerId);
        const deposit = await this.prisma.deposit.findUnique({ where: { offerId }, include: DEPOSIT_INCLUDE });
        return { canReceive: offer.status === "ACCEPTED", deposit: deposit ? toRow(deposit) : null };
    }

    // ---------- Receive ----------

    async receiveForOffer(companyCode: string, userId: string, offerId: string, dto: ReceiveDepositDto) {
        const actor = await this.scopes.actor(userId);
        const offer = await this.findOffer(companyCode, actor, offerId);
        await this.assertNotFuture(companyCode, dto.receivedOn);
        return withCodeRetry(() =>
            this.prisma.$transaction(async (tx) => {
                await lockOffer(tx, offer.id);
                const now = await tx.leaseOffer.findUniqueOrThrow({ where: { id: offer.id }, select: { status: true } });
                if (now.status !== "ACCEPTED") throw new ConflictException(`A booking deposit is taken on an accepted offer — ${offer.code} isn't (any more)`);
                const deposit = (await tx.deposit.findUnique({ where: { offerId } })) ?? (await tx.deposit.create({ data: { companyId: offer.companyId, kind: "BOOKING", offerId } }));
                if (deposit.status !== "HELD") throw new ConflictException("This booking deposit is already closed");
                const receipt = await this.take(tx, deposit, dto, offer.enquiry.prospectName, actor);
                await addEvent(tx, offer.companyId, { offerId }, "RENT", `Booking deposit ${qar(dto.amount)} received (${receipt.code})`, actor);
                await this.log(tx, deposit.id, offer.code, `Booking deposit ${qar(dto.amount)} received on ${offer.code} from ${offer.enquiry.prospectName} (${receipt.code})`, placesOfOffer(offer), "CREATE");
                return { ok: true, receiptId: receipt.id, receiptCode: receipt.code };
            }),
        );
    }

    async receiveForLease(companyCode: string, userId: string, contractId: string, dto: ReceiveDepositDto) {
        const actor = await this.scopes.actor(userId);
        const lease = await this.ledger.findLease(companyCode, actor, contractId);
        await this.assertNotFuture(companyCode, dto.receivedOn);
        return withCodeRetry(() =>
            this.prisma.$transaction(async (tx) => {
                await lockContract(tx, lease.id);
                const status = await this.ledger.statusNow(tx, lease.id);
                if (!["SIGNED", "ACTIVE"].includes(status)) throw new ConflictException("A security deposit is taken on a signed or active lease");
                const deposit = (await tx.deposit.findUnique({ where: { contractId } })) ?? (await tx.deposit.create({ data: { companyId: lease.companyId, kind: "SECURITY", contractId } }));
                if (deposit.status !== "HELD") throw new ConflictException("This deposit is already closed");
                // Not more than is still due (a typing mistake otherwise)
                const old = lease.renewalOfId && status === "SIGNED" ? await tx.deposit.findUnique({ where: { contractId: lease.renewalOfId }, select: { heldAmount: true, status: true } }) : null;
                const due = topUpDue(toNum(lease.depositAmount), toNum(deposit.heldAmount)!, old?.status === "HELD" ? toNum(old.heldAmount)! : 0);
                if (toCents(lease.depositAmount) > 0 && toCents(dto.amount) > toCents(due)) {
                    throw new BadRequestException(due > 0 ? `Only ${qar(due)} of the deposit is still due` : "The agreed deposit is already held in full");
                }
                const receipt = await this.take(tx, deposit, dto, lease.tenantParty?.name ?? "Tenant", actor);
                await addEvent(tx, lease.companyId, { contractId }, "RENT", `Security deposit ${qar(dto.amount)} received (${receipt.code})`, actor);
                await this.log(tx, deposit.id, lease.code, `Security deposit ${qar(dto.amount)} received on ${lease.code} (${receipt.code})`, placesOfLease(lease), "CREATE");
                return { ok: true, receiptId: receipt.id, receiptCode: receipt.code };
            }),
        );
    }

    // A wrong receipt: a REVERSED row, only while the money is still held here and no settlement is open
    async voidEntry(companyCode: string, userId: string, depositId: string, entryId: string, dto: ReasonDto) {
        const actor = await this.scopes.actor(userId);
        const d = await this.findVisible(companyCode, actor, depositId);
        const today = await this.today(companyCode);
        await this.prisma.$transaction(async (tx) => {
            await this.lock(tx, d);
            const entry = await tx.depositEntry.findFirst({ where: { id: entryId, depositId } });
            if (!entry) throw new NotFoundException("Receipt not found");
            if (entry.type !== "RECEIVED") throw new BadRequestException("Only a received amount can be voided");
            const reversed = await tx.depositEntry.count({ where: { reversesId: entryId } });
            if (reversed) throw new ConflictException("This receipt is already voided");
            await this.assertNoOpenSettlement(tx, depositId);
            await this.move(tx, d, "REVERSED", -toCents(entry.amount), { onDate: today, note: dto.reason, reversesId: entryId }, actor);
            await addEvent(tx, d.companyId, targetOf(d), "RENT", `Deposit receipt of ${qar(entry.amount)} voided: ${dto.reason}`, actor);
            await this.log(tx, depositId, codeOf(d), `Deposit receipt of ${qar(entry.amount)} on ${codeOf(d)} voided: ${dto.reason}`, placesOf(d), "UPDATE");
        });
        return { ok: true };
    }

    // ---------- Booking deposit of an offer that is off ----------

    async refundBooking(companyCode: string, userId: string, depositId: string, dto: RefundBookingDto) {
        await this.assertNotFuture(companyCode, dto.refundedOn);
        return this.closeBooking(companyCode, userId, depositId, "REFUNDED", dto.reason, { onDate: dto.refundedOn, method: dto.method, reference: dto.reference });
    }

    async forfeitBooking(companyCode: string, userId: string, depositId: string, dto: ReasonDto) {
        return this.closeBooking(companyCode, userId, depositId, "FORFEITED", dto.reason, { onDate: await this.today(companyCode) });
    }

    // ---------- Settlement of a security deposit ----------

    // The lease ended: deductions (with reasons) + the refund, waiting for an approver
    async requestSettlement(companyCode: string, userId: string, depositId: string, dto: SettlementDto) {
        const actor = await this.scopes.actor(userId);
        const d = await this.findVisible(companyCode, actor, depositId);
        if (!d.contract) throw new BadRequestException("A booking deposit is refunded or forfeited on its offer");
        const lease = d.contract;
        const today = await this.today(companyCode);
        const id = await this.prisma.$transaction(async (tx) => {
            await lockContract(tx, lease.id);
            const status = await this.ledger.statusNow(tx, lease.id);
            if (!(ENDED_CONTRACT_STATUSES as readonly string[]).includes(status)) throw new ConflictException(`${lease.code} is still running — the deposit is settled after the lease ends`);
            await this.assertNoOpenSettlement(tx, depositId);
            const held = toNum((await tx.deposit.findUniqueOrThrow({ where: { id: depositId } })).heldAmount)!;
            const sums = settlementAmounts(held, dto.deductions, await this.ledger.rentOwed(tx, lease.id, today));
            if (sums.problem !== null) throw new BadRequestException(sums.problem);
            // Proposed deductions must be of this lease and still free (Step 43); the lease row is locked
            const claimIds = dto.deductions.flatMap((x) => (x.claimId ? [x.claimId] : []));
            if (claimIds.length) {
                const free = await tx.depositClaim.count({ where: { AND: [{ id: { in: claimIds }, contractId: lease.id }, freeClaimWhere] } });
                if (free !== claimIds.length) throw new ConflictException("A proposed deduction was already used or dismissed — reload the page");
            }
            const settlement = await tx.depositSettlement.create({
                data: {
                    companyId: d.companyId,
                    depositId,
                    heldAmount: held,
                    deductionTotal: sums.deducted,
                    refundAmount: sums.refund,
                    notes: dto.notes || null,
                    requestedById: actor.userId,
                    requestedByName: actor.name,
                    deductions: { create: dto.deductions.map((x) => ({ companyId: d.companyId, kind: x.kind, amount: x.amount, reason: x.reason, workOrderCode: x.workOrderCode || null, ...(x.claimId ? { claimId: x.claimId } : {}) })) },
                },
                select: { id: true },
            });
            const text = `Deposit refund asked: held ${qar(held)}, deductions ${qar(sums.deducted)}, refund ${qar(sums.refund)}`;
            await addEvent(tx, d.companyId, { contractId: lease.id }, "RENT", text, actor);
            await this.log(tx, depositId, lease.code, `${lease.code} — ${text}`, placesOfLease(lease), "UPDATE");
            return settlement.id;
        });
        return { ok: true, id };
    }

    async approveSettlement(companyCode: string, userId: string, settlementId: string, dto: ApproveSettlementDto) {
        const { actor, settlement, d } = await this.findSettlement(companyCode, userId, settlementId);
        const { refundFourEyes } = await this.settings.getSetting(companyCode, "rent");
        const problem = approverProblem(refundFourEyes, settlement.requestedById, actor.userId);
        if (problem) throw new ForbiddenException(problem);
        return this.decide(d, settlementId, ["REQUESTED"], "APPROVED", dto.note || null, actor, `Deposit refund of ${qar(settlement.refundAmount)} approved`);
    }

    // Also an APPROVED one (e.g. the rent was paid meanwhile → ask again with the new amounts)
    async rejectSettlement(companyCode: string, userId: string, settlementId: string, dto: ReasonDto) {
        const { actor, d } = await this.findSettlement(companyCode, userId, settlementId);
        return this.decide(d, settlementId, ["REQUESTED", "APPROVED"], "REJECTED", dto.reason, actor, `Deposit refund rejected: ${dto.reason}`);
    }

    // APPROVED → REFUNDED: the ledger rows, the unpaid rent, and the money paid out
    async payOut(companyCode: string, userId: string, settlementId: string, dto: PayOutDto) {
        const { actor, d } = await this.findSettlement(companyCode, userId, settlementId);
        const lease = d.contract!;
        const today = await this.today(companyCode);
        await this.assertNotFuture(companyCode, dto.refundedOn);
        await this.prisma.$transaction(async (tx) => {
            await lockContract(tx, lease.id);
            const s = await tx.depositSettlement.findUniqueOrThrow({ where: { id: settlementId } });
            if (s.status !== "APPROVED") throw new ConflictException(s.status === "REQUESTED" ? "An approver must approve this refund first" : "This refund is already closed");
            const deductions = await tx.depositDeduction.findMany({ where: { settlementId } });
            const held = toNum((await tx.deposit.findUniqueOrThrow({ where: { id: d.id } })).heldAmount)!;
            if (toCents(held) !== toCents(s.heldAmount)) throw new ConflictException("The deposit changed since this refund was asked — reject it and ask again");
            const sums = settlementAmounts(held, deductions.map((x) => ({ kind: x.kind, amount: toNum(x.amount)! })), await this.ledger.rentOwed(tx, lease.id, today));
            if (sums.problem !== null) throw new ConflictException(`${sums.problem} — reject this refund and ask again`);
            if (sums.refund > 0 && !dto.method) throw new BadRequestException("Select how the refund was paid");

            for (const x of deductions) {
                await this.move(tx, d, "DEDUCTED", -toCents(x.amount), { onDate: dto.refundedOn, note: `${DEDUCTION_LABEL[x.kind]}: ${x.reason}`, relatedCode: x.workOrderCode }, actor);
            }
            if (sums.unpaidRent > 0) {
                const open = (await this.ledger.openInstallments(tx, lease.id)).filter((i) => i.dueDate <= today);
                const { lines } = allocateOldestFirst(sums.unpaidRent, open);
                await this.ledger.pay(tx, lease, { receivedOn: dto.refundedOn, amount: sums.unpaidRent, method: "DEPOSIT", notes: "Unpaid rent taken from the security deposit", settlementId, payerName: lease.tenantParty?.name ?? "Tenant" }, lines, actor);
            }
            if (sums.refund > 0) await this.move(tx, d, "REFUNDED", -toCents(sums.refund), { onDate: dto.refundedOn, method: dto.method, reference: dto.reference }, actor);
            await tx.deposit.update({ where: { id: d.id }, data: { status: "SETTLED" } });
            await tx.depositSettlement.update({
                where: { id: settlementId },
                data: { status: "REFUNDED", closedAt: new Date(), refundedOn: toDateCol(dto.refundedOn), method: sums.refund > 0 ? dto.method : null, reference: dto.reference || null, refundedById: actor.userId, refundedByName: actor.name },
            });
            const text = sums.refund > 0 ? `Deposit settled: ${qar(sums.refund)} refunded on ${dto.refundedOn}, ${qar(sums.deducted)} deducted` : `Deposit settled: ${qar(sums.deducted)} deducted, nothing to refund`;
            await addEvent(tx, d.companyId, { contractId: lease.id }, "RENT", text, actor);
            await this.log(tx, d.id, lease.code, `${lease.code} — ${text}`, placesOfLease(lease), "STATUS_CHANGE");
        });
        return { ok: true };
    }

    // ---------- Used by contracts (inside THEIR transaction) ----------

    // A lease made from an accepted offer takes over its booking deposit; returns the amount moved
    async moveFromOffer(tx: Tx, offer: { id: string; code: string }, contract: { id: string; code: string }, date: string, actor: Who): Promise<number> {
        const booking = await tx.deposit.findUnique({ where: { offerId: offer.id } });
        return booking ? this.moveTo(tx, booking, offer.code, contract, date, actor) : 0;
    }

    // An activated renewal takes over what the old lease holds; a lower agreed deposit → the extra stays held
    async moveFromRenewed(tx: Tx, old: { id: string; code: string }, renewal: { id: string; code: string }, date: string, actor: Who): Promise<number> {
        await lockContract(tx, old.id);
        const held = await tx.deposit.findUnique({ where: { contractId: old.id } });
        return held ? this.moveTo(tx, held, old.code, renewal, date, actor) : 0;
    }

    // ---------- Private ----------

    private async moveTo(tx: Tx, from: { id: string; companyId: string; heldAmount: { toString(): string }; status: string }, fromCode: string, to: { id: string; code: string }, date: string, actor: Who): Promise<number> {
        const cents = toCents(from.heldAmount);
        if (from.status !== "HELD" || cents <= 0) return 0;
        const target = (await tx.deposit.findUnique({ where: { contractId: to.id } })) ?? (await tx.deposit.create({ data: { companyId: from.companyId, kind: "SECURITY", contractId: to.id } }));
        await this.move(tx, from, "MOVED_OUT", -cents, { onDate: date, relatedCode: to.code }, actor);
        await this.move(tx, target, "MOVED_IN", cents, { onDate: date, relatedCode: fromCode }, actor);
        await tx.deposit.update({ where: { id: from.id }, data: { status: "MOVED" } });
        return fromCents(cents);
    }

    // THE ledger write: one entry + heldAmount, conditional so it never goes below 0 (409)
    private async move(
        tx: Tx,
        deposit: { id: string; companyId: string },
        type: DepositEntryType,
        cents: number,
        data: { onDate: string; method?: RentPaymentMethod | null; reference?: string | null; relatedCode?: string | null; note?: string | null; reversesId?: string },
        actor: Who,
    ) {
        const amount = fromCents(cents);
        const moved = await tx.deposit.updateMany({ where: { id: deposit.id, status: "HELD", ...(cents < 0 ? { heldAmount: { gte: -amount } } : {}) }, data: { heldAmount: { increment: amount } } });
        if (moved.count === 0) throw new ConflictException("This deposit isn't held here any more — reload and try again");
        return tx.depositEntry.create({
            data: {
                companyId: deposit.companyId,
                depositId: deposit.id,
                type,
                amount,
                onDate: toDateCol(data.onDate)!,
                method: data.method ?? null,
                reference: data.reference || null,
                relatedCode: data.relatedCode || null,
                note: data.note || null,
                reversesId: data.reversesId ?? null,
                actorId: actor.userId,
                actorName: actor.name,
            },
            select: { id: true },
        });
    }

    // RECEIVED + its receipt
    private async take(tx: Tx, deposit: { id: string; companyId: string }, dto: ReceiveDepositDto, payer: string, actor: Who) {
        const entry = await this.move(tx, deposit, "RECEIVED", toCents(dto.amount), { onDate: dto.receivedOn, method: dto.method, reference: dto.reference }, actor);
        return this.ledger.receipt(tx, deposit.companyId, { depositEntryId: entry.id }, payer);
    }

    private async closeBooking(companyCode: string, userId: string, depositId: string, type: "REFUNDED" | "FORFEITED", reason: string, data: { onDate: string; method?: RentPaymentMethod; reference?: string | null }) {
        const actor = await this.scopes.actor(userId);
        const d = await this.findVisible(companyCode, actor, depositId);
        if (!d.offer) throw new BadRequestException("A security deposit is settled on its lease");
        const offer = d.offer;
        await this.prisma.$transaction(async (tx) => {
            await lockOffer(tx, offer.id);
            const now = await tx.leaseOffer.findUniqueOrThrow({ where: { id: offer.id }, select: { status: true } });
            if (!(OFF_OFFER_STATUSES as readonly string[]).includes(now.status)) throw new ConflictException(`Withdraw ${offer.code} first — its booking deposit belongs to an offer that is still on`);
            const held = toCents((await tx.deposit.findUniqueOrThrow({ where: { id: depositId } })).heldAmount);
            if (held <= 0) throw new ConflictException("Nothing is held for this deposit any more");
            await this.move(tx, d, type, -held, { ...data, note: reason }, actor);
            await tx.deposit.update({ where: { id: depositId }, data: { status: type === "REFUNDED" ? "SETTLED" : "FORFEITED" } });
            const text = `Booking deposit ${qar(fromCents(held))} ${type === "REFUNDED" ? `refunded on ${data.onDate}` : "forfeited"}: ${reason}`;
            await addEvent(tx, d.companyId, { offerId: offer.id }, "RENT", text, actor);
            await this.log(tx, depositId, offer.code, `${offer.code} — ${text}`, placesOfOffer(offer), "STATUS_CHANGE");
        });
        return { ok: true };
    }

    // Approve / reject (conditional on the status → 409)
    private async decide(d: DepositRow, settlementId: string, from: ("REQUESTED" | "APPROVED")[], to: "APPROVED" | "REJECTED", note: string | null, actor: Actor, text: string) {
        const lease = d.contract!;
        await this.prisma.$transaction(async (tx) => {
            const moved = await tx.depositSettlement.updateMany({
                where: { id: settlementId, status: { in: from } },
                data: { status: to, decidedById: actor.userId, decidedByName: actor.name, decidedAt: new Date(), decisionNote: note, ...(to === "REJECTED" ? { closedAt: new Date() } : {}) },
            });
            if (moved.count === 0) throw new ConflictException("This refund was already decided — reload the page");
            await addEvent(tx, d.companyId, { contractId: lease.id }, "RENT", text, actor);
            await this.log(tx, d.id, lease.code, `${lease.code} — ${text}`, placesOfLease(lease), to === "REJECTED" ? "REJECT" : "STATUS_CHANGE");
        });
        return { ok: true };
    }

    private async findVisible(companyCode: string, actor: Actor, id: string): Promise<DepositRow> {
        const d = await this.prisma.deposit.findFirst({ where: { AND: [{ id, company: { code: companyCode } }, depositScope(actor.scope)] }, include: DEPOSIT_INCLUDE });
        if (!d) throw new NotFoundException("Deposit not found");
        return d;
    }

    private async findSettlement(companyCode: string, userId: string, settlementId: string) {
        const actor = await this.scopes.actor(userId);
        const settlement = await this.prisma.depositSettlement.findFirst({ where: { id: settlementId, company: { code: companyCode } } });
        if (!settlement) throw new NotFoundException("Deposit refund not found");
        return { actor, settlement, d: await this.findVisible(companyCode, actor, settlement.depositId) }; // scope → 404
    }

    private async findOffer(companyCode: string, actor: Actor, id: string) {
        const offer = await this.prisma.leaseOffer.findFirst({ where: { AND: [{ id, company: { code: companyCode } }, offerScopeFilter(actor.scope)] }, select: OFFER_SELECT });
        if (!offer) throw new NotFoundException("Offer not found");
        return offer;
    }

    private lock = (tx: Tx, d: DepositRow) => (d.contractId ? lockContract(tx, d.contractId) : lockOffer(tx, d.offerId!));

    private async assertNoOpenSettlement(tx: Tx, depositId: string) {
        const open = await tx.depositSettlement.count({ where: { depositId, closedAt: null } });
        if (open) throw new ConflictException("A refund of this deposit is already waiting — finish or reject it first");
    }

    private async assertNotFuture(companyCode: string, date: string) {
        if (date > (await this.today(companyCode))) throw new BadRequestException("The date can't be in the future");
    }

    private async today(companyCode: string) {
        return plain(await this.settings.companyToday(companyCode))!;
    }

    // ONE audit row per write, on the deposit
    private log(tx: Tx, id: string, code: string, summary: string, places: { buildingId: string; unitId: string }[], action: "CREATE" | "UPDATE" | "STATUS_CHANGE" | "REJECT") {
        return this.audit.log(tx, { action, entityType: AUDIT_ENTITY.leaseDeposit, entityId: id, entityCode: code, summary, places });
    }
}

// ---------- Helpers ----------

const placesOfOffer = (o: { buildingId: string; unitId: string }) => [{ buildingId: o.buildingId, unitId: o.unitId }];
const placesOf = (d: DepositRow) => (d.contract ? placesOfLease(d.contract) : placesOfOffer(d.offer!));
const codeOf = (d: DepositRow) => d.contract?.code ?? d.offer!.code;
const targetOf = (d: DepositRow) => (d.contractId ? { contractId: d.contractId } : { offerId: d.offerId! });

// List / card row: amounts as numbers, dates "YYYY-MM-DD", what it waits for (depositState)
function toRow(d: DepositRow) {
    const heldAmount = toNum(d.heldAmount)!;
    const place = d.contract ?? d.offer!;
    return {
        id: d.id,
        kind: d.kind,
        status: d.status,
        state: depositState({ status: d.status, heldAmount, contractStatus: d.contract?.status, offerStatus: d.offer?.status }),
        heldAmount,
        agreedAmount: toNum(d.contract?.depositAmount),
        contract: d.contract ? { id: d.contract.id, code: d.contract.code, status: d.contract.status } : null,
        offer: d.offer ? { id: d.offer.id, code: d.offer.code, status: d.offer.status } : null,
        partyName: d.contract ? (d.contract.tenantParty?.name ?? "") : d.offer!.enquiry.prospectName,
        unitNumber: d.contract ? unitOf(d.contract) : d.offer!.unit.number,
        buildingId: place.building.id,
        buildingName: place.building.name,
        createdAt: d.createdAt,
        entries: d.entries.map((e) => ({
            id: e.id,
            type: e.type,
            amount: toNum(e.amount)!,
            onDate: plain(e.onDate)!,
            method: e.method,
            reference: e.reference,
            relatedCode: e.relatedCode,
            note: e.note,
            actorName: e.actorName,
            receipt: e.receipt,
            voided: !!e.reversedBy,
        })),
        settlements: d.settlements.map((s) => ({
            id: s.id,
            status: s.status,
            heldAmount: toNum(s.heldAmount)!,
            deductionTotal: toNum(s.deductionTotal)!,
            refundAmount: toNum(s.refundAmount)!,
            notes: s.notes,
            requestedByName: s.requestedByName,
            decidedByName: s.decidedByName,
            decisionNote: s.decisionNote,
            refundedOn: plain(s.refundedOn),
            method: s.method,
            reference: s.reference,
            createdAt: s.createdAt,
            deductions: s.deductions.map((x) => ({ id: x.id, kind: x.kind, amount: toNum(x.amount)!, reason: x.reason, workOrderCode: x.workOrderCode })),
        })),
    };
}
