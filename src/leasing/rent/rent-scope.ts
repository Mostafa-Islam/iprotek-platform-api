/**
 * File: src/leasing/rent/rent-scope.ts
 * Purpose: Data scope, list filters and the lock of the rent parts (Step 39), in ONE place:
 *          - scope: through the lease (contractScopeFilter: assigned = my buildings, own = contracts I created); a booking
 *            deposit through its offer (offerScopeFilter)
 *          - installmentListWhere / chequeListWhere / depositListWhere: ONE "where" for the lists, the dashboard and the
 *            reports (the same rules as arrears-rules.ts, cheque-status.ts returnReason and deposit-rules.ts depositState)
 *          - lockContract / lockOffer: EVERY money write locks its lease (or offer) row first, then re-reads — two payments
 *            can't pay the same installment and a deposit can't be refunded twice
 */
import type { Prisma } from "../../generated/prisma/client.js";
import type { DataScope } from "../../auth/data-scope.js";
import type { ChequeFilterDto } from "../cheques/cheque.schema.js";
import { addDaysIso, addMonthsIso } from "../contracts/lease-rules.js";
import { ENDED_CONTRACT_STATUSES, OFF_OFFER_STATUSES } from "../deposits/deposit-rules.js";
import type { DepositFilterDto } from "../deposits/deposit.schema.js";
import { contractScopeFilter, offerScopeFilter, toDateCol, type Tx } from "../leasing-scope.js";
import { arrearsDueDates, OPEN_INSTALLMENT_STATUSES, type AgingBucket } from "./arrears-rules.js";
import type { RentFilterDto } from "./rent.schema.js";

// Cheques to bring to the bank: cheque date today + N days or earlier
export const TO_DEPOSIT_DAYS = 7;

// ---------- Scope ----------

export const installmentScope = (scope: DataScope): Prisma.RentInstallmentWhereInput => ({ contract: { is: contractScopeFilter(scope) } });
export const chequeScope = (scope: DataScope): Prisma.RentChequeWhereInput => ({ contract: { is: contractScopeFilter(scope) } });
export const paymentScope = (scope: DataScope): Prisma.RentPaymentWhereInput => ({ contract: { is: contractScopeFilter(scope) } });
export const depositScope = (scope: DataScope): Prisma.DepositWhereInput =>
    scope.kind === "all" ? {} : { OR: [{ contract: { is: contractScopeFilter(scope) } }, { offer: { is: offerScopeFilter(scope) } }] };

// ---------- Search (through the lease) ----------

const contractSearch = (search: string): Prisma.ContractWhereInput => ({
    OR: [
        { code: { contains: search, mode: "insensitive" } },
        { tenantParty: { is: { name: { contains: search, mode: "insensitive" } } } },
        { units: { some: { unit: { is: { number: { contains: search, mode: "insensitive" } } } } } },
    ],
});

// ---------- Installments ----------

// THE arrears rule as a filter (arrears-rules.ts arrearsDueDates)
export function arrearsWhere(today: string, graceDays: number, bucket?: AgingBucket): Prisma.RentInstallmentWhereInput {
    const { from, before } = arrearsDueDates(today, graceDays, bucket);
    return { status: { in: OPEN_INSTALLMENT_STATUSES }, dueDate: { lt: toDateCol(before)!, ...(from ? { gte: toDateCol(from)! } : {}) } };
}

// First day of this month and of the next one
export const monthRange = (today: string) => {
    const first = `${today.slice(0, 7)}-01`;
    return { first, next: addMonthsIso(first, 1) };
};

export function installmentListWhere(filter: Partial<RentFilterDto>, today: string, graceDays: number): Prisma.RentInstallmentWhereInput[] {
    const { first, next } = monthRange(today);
    const view: Prisma.RentInstallmentWhereInput =
        filter.view === "overdue"
            ? arrearsWhere(today, graceDays, filter.aging)
            : filter.view === "month"
              ? { status: { in: ["DUE", "PART_PAID", "PAID"] }, dueDate: { gte: toDateCol(first)!, lt: toDateCol(next)! } }
              : filter.view === "upcoming"
                ? { status: { in: OPEN_INSTALLMENT_STATUSES }, dueDate: { gte: toDateCol(today)!, lte: toDateCol(addDaysIso(today, 30))! } }
                : {};
    return [
        view,
        filter.buildingId ? { contract: { is: { buildingId: filter.buildingId } } } : {},
        filter.contractId ? { contractId: filter.contractId } : {},
        filter.search ? { contract: { is: contractSearch(filter.search) } } : {},
    ];
}

// ---------- Cheques ----------

export function chequeListWhere(filter: Partial<ChequeFilterDto>, today: string): Prisma.RentChequeWhereInput[] {
    const open: Prisma.RentChequeWhereInput = { installment: { is: { status: { in: OPEN_INSTALLMENT_STATUSES } } } };
    const views: Record<NonNullable<ChequeFilterDto["view"]>, Prisma.RentChequeWhereInput> = {
        "to-deposit": { status: "RECEIVED", chequeDate: { lte: toDateCol(addDaysIso(today, TO_DEPOSIT_DAYS))! }, ...open },
        // In hand but not needed any more (returnReason)
        "to-return": { status: "RECEIVED", OR: [{ contract: { is: { status: "CANCELLED" } } }, { installment: { is: { status: { in: ["CANCELLED", "WAIVED", "PAID"] } } } }] },
        bounced: { status: "BOUNCED", ...open }, // paid another way → off the list
        "in-hand": { status: "RECEIVED" },
        deposited: { status: "DEPOSITED" },
    };
    const search = filter.search;
    return [
        filter.view ? views[filter.view] : {},
        filter.buildingId ? { contract: { is: { buildingId: filter.buildingId } } } : {},
        filter.contractId ? { contractId: filter.contractId } : {},
        search
            ? {
                  OR: [
                      { chequeNumber: { contains: search, mode: "insensitive" } },
                      { bankName: { contains: search, mode: "insensitive" } },
                      { drawerName: { contains: search, mode: "insensitive" } },
                      { contract: { is: contractSearch(search) } },
                  ],
              }
            : {},
    ];
}

// ---------- Deposits ----------

export function depositListWhere(filter: Partial<DepositFilterDto>): Prisma.DepositWhereInput[] {
    const held: Prisma.DepositWhereInput = { status: "HELD", heldAmount: { gt: 0 } };
    // The lease ended, or the offer is off (depositState)
    const over: Prisma.DepositWhereInput = { OR: [{ contract: { is: { status: { in: [...ENDED_CONTRACT_STATUSES] } } } }, { offer: { is: { status: { in: [...OFF_OFFER_STATUSES] } } } }] };
    const search = filter.search;
    return [
        filter.view ? held : {},
        filter.view === "to-refund" ? over : {},
        filter.kind ? { kind: filter.kind } : {},
        filter.buildingId ? { OR: [{ contract: { is: { buildingId: filter.buildingId } } }, { offer: { is: { buildingId: filter.buildingId } } }] } : {},
        search
            ? {
                  OR: [
                      { contract: { is: contractSearch(search) } },
                      { offer: { is: { code: { contains: search, mode: "insensitive" } } } },
                      { offer: { is: { enquiry: { is: { prospectName: { contains: search, mode: "insensitive" } } } } } },
                      { offer: { is: { unit: { is: { number: { contains: search, mode: "insensitive" } } } } } },
                  ],
              }
            : {},
    ];
}

// ---------- Locks ----------

export async function lockContract(tx: Tx, id: string) {
    await tx.$queryRaw`SELECT id FROM "Contract" WHERE id = ${id} FOR UPDATE`;
}

export async function lockOffer(tx: Tx, id: string) {
    await tx.$queryRaw`SELECT id FROM "LeaseOffer" WHERE id = ${id} FOR UPDATE`;
}
