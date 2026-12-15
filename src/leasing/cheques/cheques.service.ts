/**
 * File: src/leasing/cheques/cheques.service.ts
 * Purpose: The post-dated cheque register (Step 39, requirement #12). Flow: cheque-status.ts.
 *          - receive several at once for one lease, each linked to an installment; a SIGNED lease has no schedule yet → the
 *            installment NUMBER is kept and linked on activation (it can't be deposited before that)
 *          - deposit: only while its installment is still to pay (returnReason → 409 "return it to the tenant")
 *          - clear: creates the payment (method CHEQUE) + receipt in the same transaction — the linked installment first, then
 *            the oldest; what is left over = tenant credit
 *          - bounce: reason + bank charge (recorded only); a cleared one → its payment is voided (the rent is due again)
 *          - replace: BOUNCED → REPLACED + the new cheque for the same installment · return to the tenant · cancel (mistake)
 *          - every write locks the lease and is conditional (status + updatedAt → 409); one audit row with places + a RENT
 *            timeline line; data scope through the lease (outside → 404)
 */
import { BadRequestException, ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import type { Prisma } from "../../generated/prisma/client.js";
import { AuditService } from "../../audit/audit.service.js";
import { AUDIT_ENTITY } from "../../audit/audit.types.js";
import { DataScopeService, type Actor } from "../../auth/data-scope.js";
import { withCodeRetry } from "../../common/codes.js";
import { PrismaService } from "../../prisma/prisma.service.js";
import { SettingsService } from "../../settings/settings.service.js";
import { addEvent, plain, toDateCol, toNum, type Tx } from "../leasing-scope.js";
import type { ReasonDto } from "../leasing.schema.js";
import { allocateOldestFirst } from "../rent/allocation.js";
import { OPEN_INSTALLMENT_STATUSES } from "../rent/arrears-rules.js";
import { qar, sumMoney } from "../rent/money.js";
import { ArrearsRestrictionService, blockChanges, blockText } from "../rent/arrears-restriction.service.js";
import { LEASE_SELECT, placesOfLease, RentLedgerService, termsOfLease, unitOf, type LeaseRow } from "../rent/rent-ledger.service.js";
import { rentSchedule } from "../rent/rent-schedule.js";
import { chequeListWhere, chequeScope, lockContract } from "../rent/rent-scope.js";
import { CHEQUE_STATUS_LABEL, chequeMoveProblem, LIVE_CHEQUE_STATUSES, returnReason, type ChequeStatus } from "./cheque-status.js";
import type { BounceChequeDto, ChequeFilterDto, ClearChequeDto, DepositChequeDto, ReceiveChequesDto, ReplaceChequeDto, ReturnChequeDto } from "./cheque.schema.js";

export const CHEQUE_INCLUDE = {
    contract: { select: LEASE_SELECT },
    installment: { select: { id: true, number: true, dueDate: true, status: true } },
    payment: { select: { id: true, receipt: { select: { id: true, code: true } } } },
    replaces: { select: { id: true, chequeNumber: true } },
    replacedBy: { select: { id: true, chequeNumber: true } },
} satisfies Prisma.RentChequeInclude;
export type ChequeRow = Prisma.RentChequeGetPayload<{ include: typeof CHEQUE_INCLUDE }>;

@Injectable()
export class ChequesService {
    constructor(
        private readonly prisma: PrismaService,
        private readonly audit: AuditService,
        private readonly scopes: DataScopeService,
        private readonly settings: SettingsService,
        private readonly ledger: RentLedgerService,
        private readonly restriction: ArrearsRestrictionService, // Step 40: facility block for overdue rent
    ) { }

    // ---------- Reads ----------

    async findAll(companyCode: string, userId: string, filter: ChequeFilterDto) {
        const actor = await this.scopes.actor(userId);
        const today = await this.today(companyCode);
        const rows = await this.prisma.rentCheque.findMany({
            where: { AND: [{ company: { code: companyCode } }, chequeScope(actor.scope), ...chequeListWhere(filter, today)] },
            include: CHEQUE_INCLUDE,
            orderBy: [{ chequeDate: "asc" }, { chequeNumber: "asc" }],
        });
        return rows.map(toChequeRow);
    }

    // ---------- Receive ----------

    async receive(companyCode: string, userId: string, contractId: string, dto: ReceiveChequesDto) {
        const actor = await this.scopes.actor(userId);
        const lease = await this.ledger.findLease(companyCode, actor, contractId);
        await this.assertNotFuture(companyCode, dto.receivedOn);
        const numbers = dto.cheques.map((c) => c.chequeNumber);
        const twice = numbers.find((n, i) => numbers.indexOf(n) !== i);
        if (twice) throw new BadRequestException(`Cheque ${twice} is in the list twice`);

        await this.prisma.$transaction(async (tx) => {
            await lockContract(tx, lease.id);
            await this.assertNumbersFree(tx, lease.id, dto.bankName, numbers);
            const ids = await this.installmentIds(tx, lease, dto.cheques.map((c) => c.installmentNumber));
            await tx.rentCheque.createMany({
                data: dto.cheques.map((c) => ({
                    companyId: lease.companyId,
                    contractId: lease.id,
                    installmentNumber: c.installmentNumber,
                    installmentId: ids.get(c.installmentNumber) ?? null,
                    chequeNumber: c.chequeNumber,
                    bankName: dto.bankName,
                    drawerName: dto.drawerName,
                    amount: c.amount,
                    chequeDate: toDateCol(c.chequeDate)!,
                    receivedOn: toDateCol(dto.receivedOn)!,
                    notes: dto.notes || null,
                    recordedById: actor.userId,
                    recordedByName: actor.name,
                })),
            });
            const text = `${dto.cheques.length} cheque(s) received from ${dto.drawerName} (${dto.bankName}), total ${qar(sumMoney(dto.cheques.map((c) => c.amount)))}`;
            await addEvent(tx, lease.companyId, { contractId: lease.id }, "RENT", text, actor);
            await this.audit.log(tx, { action: "CREATE", entityType: AUDIT_ENTITY.rentCheque, entityId: lease.id, entityCode: lease.code, summary: `${lease.code}: ${text} — no. ${numbers.slice(0, 12).join(", ")}${numbers.length > 12 ? "…" : ""}`, places: placesOfLease(lease) });
        });
        return { ok: true, count: dto.cheques.length };
    }

    // ---------- Flow ----------

    // In hand → at the bank
    async deposit(companyCode: string, userId: string, id: string, dto: DepositChequeDto) {
        const { actor, cheque } = await this.load(companyCode, userId, id);
        await this.assertNotFuture(companyCode, dto.depositedOn);
        if (dto.depositedOn < plain(cheque.receivedOn)!) throw new BadRequestException("The deposit date can't be before the cheque was received");
        await this.move(cheque, "DEPOSITED", actor, async (tx) => {
            if (!cheque.installmentId) throw new ConflictException(`${cheque.contract.code} hasn't started yet — activate the lease before depositing its cheques`);
            const installment = await tx.rentInstallment.findUniqueOrThrow({ where: { id: cheque.installmentId }, select: { status: true } });
            const why = returnReason({ status: "RECEIVED", contractStatus: await this.ledger.statusNow(tx, cheque.contractId), installmentNumber: cheque.installmentNumber, installmentStatus: installment.status });
            if (why) throw new ConflictException(`${why} — return this cheque to the tenant`);
            return { data: { depositedOn: toDateCol(dto.depositedOn) }, message: `deposited on ${dto.depositedOn}` };
        });
        return { ok: true };
    }

    // At the bank → cleared = a payment with its receipt
    async clear(companyCode: string, userId: string, id: string, dto: ClearChequeDto) {
        const { actor, cheque } = await this.load(companyCode, userId, id);
        await this.assertNotFuture(companyCode, dto.clearedOn);
        if (dto.clearedOn < plain(cheque.chequeDate)!) throw new BadRequestException(`The cheque is dated ${plain(cheque.chequeDate)} — it can't clear before that`);
        if (cheque.depositedOn && dto.clearedOn < plain(cheque.depositedOn)!) throw new BadRequestException("The cheque can't clear before it was deposited");
        let receipt: { id: string; code: string } | null = null;
        let credit = 0;
        await withCodeRetry(() =>
            this.move(cheque, "CLEARED", actor, async (tx) => {
                const amount = toNum(cheque.amount)!;
                const { lines, left } = allocateOldestFirst(amount, await this.ledger.openInstallments(tx, cheque.contractId), cheque.installmentId);
                const paid = await this.ledger.pay(tx, cheque.contract, { receivedOn: dto.clearedOn, amount, method: "CHEQUE", reference: cheque.chequeNumber, chequeId: cheque.id, payerName: cheque.contract.tenantParty?.name ?? cheque.drawerName }, lines, actor);
                receipt = paid.receipt;
                credit = left;
                return { data: { clearedOn: toDateCol(dto.clearedOn) }, message: `cleared on ${dto.clearedOn} — receipt ${paid.receipt!.code}${left > 0 ? `, ${qar(left)} kept as tenant credit` : ""}` };
            }),
        );
        return { ok: true, receiptId: receipt!.id, receiptCode: receipt!.code, credit };
    }

    // At the bank (or cleared, returned late) → bounced: its payment, if any, is voided in the same transaction
    async bounce(companyCode: string, userId: string, id: string, dto: BounceChequeDto) {
        const { actor, cheque } = await this.load(companyCode, userId, id);
        await this.assertNotFuture(companyCode, dto.bouncedOn);
        if (cheque.depositedOn && dto.bouncedOn < plain(cheque.depositedOn)!) throw new BadRequestException("The cheque can't bounce before it was deposited");
        const { bouncedChequeFee } = await this.settings.getSetting(companyCode, "rent");
        await this.move(cheque, "BOUNCED", actor, async (tx) => {
            if (cheque.status === "CLEARED" && cheque.payment) await this.ledger.voidPayment(tx, cheque.payment.id, `Cheque ${cheque.chequeNumber} bounced: ${dto.reason}`, actor);
            return {
                data: { bouncedOn: toDateCol(dto.bouncedOn), bounceReason: dto.reason, bankCharge: dto.bankCharge ?? bouncedChequeFee },
                message: `bounced on ${dto.bouncedOn}: ${dto.reason}${cheque.status === "CLEARED" ? " — its payment is reversed, the rent is due again" : ""}`,
            };
        });
        return { ok: true };
    }

    // Bounced → replaced by a new cheque for the same installment
    async replace(companyCode: string, userId: string, id: string, dto: ReplaceChequeDto) {
        const { actor, cheque } = await this.load(companyCode, userId, id);
        await this.assertNotFuture(companyCode, dto.receivedOn);
        await this.move(cheque, "REPLACED", actor, async (tx) => {
            await this.assertNumbersFree(tx, cheque.contractId, dto.bankName, [dto.chequeNumber]);
            const ids = await this.installmentIds(tx, cheque.contract, [cheque.installmentNumber]);
            await tx.rentCheque.create({
                data: {
                    companyId: cheque.companyId,
                    contractId: cheque.contractId,
                    installmentNumber: cheque.installmentNumber,
                    installmentId: ids.get(cheque.installmentNumber) ?? null,
                    chequeNumber: dto.chequeNumber,
                    bankName: dto.bankName,
                    drawerName: dto.drawerName,
                    amount: dto.amount,
                    chequeDate: toDateCol(dto.chequeDate)!,
                    receivedOn: toDateCol(dto.receivedOn)!,
                    replacesId: cheque.id,
                    recordedById: actor.userId,
                    recordedByName: actor.name,
                },
                select: { id: true },
            });
            return { data: {}, message: `replaced by cheque ${dto.chequeNumber} (${dto.bankName}), ${qar(dto.amount)} dated ${dto.chequeDate}` };
        });
        return { ok: true };
    }

    async returnToTenant(companyCode: string, userId: string, id: string, dto: ReturnChequeDto) {
        const { actor, cheque } = await this.load(companyCode, userId, id);
        await this.assertNotFuture(companyCode, dto.returnedOn);
        await this.move(cheque, "RETURNED_TO_TENANT", actor, async () => ({ data: { closedOn: toDateCol(dto.returnedOn), closeNote: dto.note || null }, message: `returned to the tenant on ${dto.returnedOn}${dto.note ? `: ${dto.note}` : ""}` }));
        return { ok: true };
    }

    // Recorded by mistake
    async cancel(companyCode: string, userId: string, id: string, dto: ReasonDto) {
        const { actor, cheque } = await this.load(companyCode, userId, id);
        const today = await this.today(companyCode);
        await this.move(cheque, "CANCELLED", actor, async () => ({ data: { closedOn: toDateCol(today), closeNote: dto.reason }, message: `cancelled: ${dto.reason}` }));
        return { ok: true };
    }

    // ---------- Private ----------

    private async load(companyCode: string, userId: string, id: string): Promise<{ actor: Actor; cheque: ChequeRow }> {
        const actor = await this.scopes.actor(userId);
        const cheque = await this.prisma.rentCheque.findFirst({ where: { AND: [{ id, company: { code: companyCode } }, chequeScope(actor.scope)] }, include: CHEQUE_INCLUDE });
        if (!cheque) throw new NotFoundException("Cheque not found");
        return { actor, cheque };
    }

    // The move itself: flow check → lock the lease → conditional update → work → timeline + ONE audit row
    private async move(cheque: ChequeRow, to: ChequeStatus, actor: Actor, work: (tx: Tx) => Promise<{ data: Prisma.RentChequeUncheckedUpdateManyInput; message: string }>) {
        const problem = chequeMoveProblem(cheque.status, to);
        if (problem) throw new ConflictException(problem);
        const lease = cheque.contract;
        await this.prisma.$transaction(async (tx) => {
            await lockContract(tx, cheque.contractId);
            const { data, message } = await work(tx);
            const moved = await tx.rentCheque.updateMany({ where: { id: cheque.id, status: cheque.status, updatedAt: cheque.updatedAt }, data: { ...data, status: to } });
            if (moved.count === 0) throw new ConflictException("This cheque was just changed by someone else — reload and try again");
            const text = `Cheque ${cheque.chequeNumber} (${qar(cheque.amount)}) ${message}`;
            await addEvent(tx, cheque.companyId, { contractId: lease.id }, "RENT", text, actor);
            // Cleared = rent paid, bounced = due again → the facility block follows (Step 40)
            const block = to === "CLEARED" || to === "BOUNCED" ? await this.restriction.sync(tx, lease.id) : null;
            await this.audit.log(tx, {
                action: "STATUS_CHANGE",
                entityType: AUDIT_ENTITY.rentCheque,
                entityId: cheque.id,
                entityCode: cheque.chequeNumber,
                summary: `${lease.code}: ${text}${blockText(block)}`,
                changes: { status: { from: CHEQUE_STATUS_LABEL[cheque.status], to: CHEQUE_STATUS_LABEL[to] }, ...blockChanges(block) },
                places: placesOfLease(lease),
            });
        });
    }

    // Installment numbers → ids, each still to pay (400). A SIGNED lease: only checked against the schedule it will get
    private async installmentIds(tx: Tx, lease: LeaseRow, numbers: number[]): Promise<Map<number, string>> {
        const rows = await tx.rentInstallment.findMany({ where: { contractId: lease.id }, select: { id: true, number: true, status: true } });
        const status = await this.ledger.statusNow(tx, lease.id);
        if (!rows.length) {
            if (status !== "SIGNED") throw new ConflictException(status === "DRAFT" ? `Sign ${lease.code} first` : `${lease.code} has no rent schedule — generate it first`);
            const planned = rentSchedule(termsOfLease(lease)).length;
            const wrong = numbers.find((n) => n > planned);
            if (wrong) throw new BadRequestException(`This lease will have ${planned} installment(s) — there is no number ${wrong}`);
            return new Map();
        }
        for (const n of numbers) {
            const row = rows.find((r) => r.number === n);
            if (!row) throw new BadRequestException(`There is no installment ${n}`);
            if (!OPEN_INSTALLMENT_STATUSES.includes(row.status)) throw new BadRequestException(`Installment ${n} is not open any more`);
        }
        return new Map(rows.map((r) => [r.number, r.id]));
    }

    // The same cheque (bank + number) can't be in the register of this lease twice
    private async assertNumbersFree(tx: Tx, contractId: string, bankName: string, numbers: string[]) {
        const used = await tx.rentCheque.findFirst({
            where: { contractId, bankName: { equals: bankName, mode: "insensitive" }, chequeNumber: { in: numbers }, status: { in: [...LIVE_CHEQUE_STATUSES, "BOUNCED", "REPLACED"] } },
            select: { chequeNumber: true },
        });
        if (used) throw new ConflictException(`Cheque ${used.chequeNumber} (${bankName}) is already in the register of this lease`);
    }

    private async assertNotFuture(companyCode: string, date: string) {
        if (date > (await this.today(companyCode))) throw new BadRequestException("The date can't be in the future");
    }

    private async today(companyCode: string) {
        return plain(await this.settings.companyToday(companyCode))!;
    }
}

// List / lease row: amounts as numbers, dates "YYYY-MM-DD", why it must go back to the tenant (from the rule)
export function toChequeRow(c: ChequeRow) {
    return {
        id: c.id,
        contractId: c.contractId,
        contractCode: c.contract.code,
        tenantName: c.contract.tenantParty?.name ?? "",
        unitNumber: unitOf(c.contract),
        buildingId: c.contract.building.id,
        buildingName: c.contract.building.name,
        chequeNumber: c.chequeNumber,
        bankName: c.bankName,
        drawerName: c.drawerName,
        amount: toNum(c.amount)!,
        chequeDate: plain(c.chequeDate)!,
        status: c.status,
        installmentNumber: c.installmentNumber,
        installmentDue: plain(c.installment?.dueDate),
        scheduled: !!c.installmentId, // false = the lease isn't active yet
        returnReason: returnReason({ status: c.status, contractStatus: c.contract.status, installmentNumber: c.installmentNumber, installmentStatus: c.installment?.status ?? null }),
        receivedOn: plain(c.receivedOn)!,
        depositedOn: plain(c.depositedOn),
        clearedOn: plain(c.clearedOn),
        bouncedOn: plain(c.bouncedOn),
        bounceReason: c.bounceReason,
        bankCharge: toNum(c.bankCharge),
        closedOn: plain(c.closedOn),
        closeNote: c.closeNote,
        notes: c.notes,
        receipt: c.status === "CLEARED" ? (c.payment?.receipt ?? null) : null,
        replaces: c.replaces,
        replacedBy: c.replacedBy,
        recordedByName: c.recordedByName,
    };
}
