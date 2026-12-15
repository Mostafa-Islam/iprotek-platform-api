/**
 * File: src/leasing/leasing-scope.ts
 * Purpose: Data scope, shared list filters and small database helpers of the Leasing module (Step 38), in ONE place:
 *          - scope: assigned = my buildings; own = enquiries assigned to / created by me, offers I created or of my
 *            enquiries, contracts I created; parties = the ones linked to records I may see (or created by me)
 *          - contractListWhere(): kind / status / place / party / ?expiring=90|60|30|ended / search → ONE "where" for
 *            the list, the dashboard and the reports (the same expiry rule as lease-rules.ts expiryInfo)
 *          - offerListWhere(): the quick views (to-approve, open, expired)
 *          - lockUnits / lockBuilding: THE concurrency guard — every write that can make an overlap (offer submit /
 *            approve / accept, contract create / sign / activate / renew) locks the unit rows (in id order) or, for a
 *            management agreement, the building row, then re-reads the holders (SELECT … FOR UPDATE, parameterised)
 *          - nextLeasingCode, addEvent, plain dates, Decimal → number
 *          Records outside the scope → 404 in the services.
 */
import type { LeasingEventType, Prisma } from "../generated/prisma/client.js";
import { scopeWhere, type Actor, type DataScope } from "../auth/data-scope.js";
import { zonedMidnight } from "../common/time-zone.js";
import { fromPlainDate, toPlainDate } from "../residents/stay-rules.js";
import { addDaysIso, MAX_EXPIRY_DAYS } from "./contracts/lease-rules.js";
import type { ContractFilterDto } from "./contracts/contract.schema.js";
import { EXPIRABLE_OFFER_STATUSES, OPEN_OFFER_STATUSES } from "./leasing-status.js";
import type { OfferFilterDto } from "./offers/offer.schema.js";

export type Tx = Prisma.TransactionClient;

// ---------- Scope ----------

export const enquiryScopeFilter = (scope: DataScope): Prisma.LeaseEnquiryWhereInput =>
    scopeWhere<Prisma.LeaseEnquiryWhereInput>(scope, {
        byBuildings: (ids) => ({ buildingId: { in: ids } }),
        byOwn: ({ userId }) => ({ OR: [{ assignedToId: userId }, { createdById: userId }] }),
    }) ?? {};

export const offerScopeFilter = (scope: DataScope): Prisma.LeaseOfferWhereInput =>
    scopeWhere<Prisma.LeaseOfferWhereInput>(scope, {
        byBuildings: (ids) => ({ buildingId: { in: ids } }),
        byOwn: ({ userId }) => ({ OR: [{ createdById: userId }, { enquiry: { is: { assignedToId: userId } } }] }),
    }) ?? {};

export const contractScopeFilter = (scope: DataScope): Prisma.ContractWhereInput =>
    scopeWhere<Prisma.ContractWhereInput>(scope, {
        byBuildings: (ids) => ({ buildingId: { in: ids } }),
        byOwn: ({ userId }) => ({ createdById: userId }),
    }) ?? {};

// Parties hold personal data → only the ones linked to records in scope (or created by me)
export function partyScopeFilter(actor: Actor): Prisma.LeasePartyWhereInput {
    const contracts = contractScopeFilter(actor.scope);
    const enquiries = enquiryScopeFilter(actor.scope);
    if (actor.scope.kind === "all") return {};
    return {
        OR: [
            { createdById: actor.userId },
            { ownerContracts: { some: contracts } },
            { tenantContracts: { some: contracts } },
            { enquiries: { some: enquiries } },
            // Agents of what I may see (Step 40)
            { agentContracts: { some: contracts } },
            { agentEnquiries: { some: enquiries } },
        ],
    };
}

// ---------- Contracts list / dashboard / reports ----------

// Contracts whose (planned) end date is in a range — the planned end (notice) wins when there is one
export const effectiveEndIn = (range: Prisma.DateTimeFilter): Prisma.ContractWhereInput => ({
    OR: [{ plannedEndDate: null, endDate: range }, { plannedEndDate: range }],
});

// THE expiry filter (same rule as expiryInfo): ACTIVE, renewal not signed, (planned) end within N days / already passed
export function expiringWhere(band: ContractFilterDto["expiring"], today: string): Prisma.ContractWhereInput {
    if (!band) return {};
    const notRenewed: Prisma.ContractWhereInput = { NOT: { renewal: { is: { status: "SIGNED" } } } };
    const range: Prisma.DateTimeFilter =
        band === "ended" ? { lt: toPlainDate(today) } : { gte: toPlainDate(today), lte: toPlainDate(addDaysIso(today, Number(band))) };
    return { AND: [{ status: "ACTIVE" }, notRenewed, effectiveEndIn(range)] };
}

export function contractListWhere(filter: Partial<ContractFilterDto>, today: string): Prisma.ContractWhereInput[] {
    const search = filter.search;
    return [
        filter.kind ? { kind: filter.kind } : {},
        filter.status ? { status: { in: filter.status } } : {},
        filter.buildingId ? { buildingId: filter.buildingId } : {},
        filter.unitId ? { units: { some: { unitId: filter.unitId } } } : {},
        filter.partyId ? { OR: [{ ownerPartyId: filter.partyId }, { tenantPartyId: filter.partyId }] } : {},
        expiringWhere(filter.expiring, today),
        search
            ? {
                  OR: [
                      { code: { contains: search, mode: "insensitive" } },
                      { registrationNumber: { contains: search, mode: "insensitive" } },
                      { ownerParty: { is: { name: { contains: search, mode: "insensitive" } } } },
                      { tenantParty: { is: { name: { contains: search, mode: "insensitive" } } } },
                      { units: { some: { unit: { is: { number: { contains: search, mode: "insensitive" } } } } } },
                  ],
              }
            : {},
    ];
}

// Dashboard "Leases expiring": the widest band
export const EXPIRING_DASHBOARD_DAYS = MAX_EXPIRY_DAYS;

// ---------- Offers ----------

// to-approve = waiting for an approver · open = not final · expired = waiting / approved past "valid until"
export function offerListWhere(filter: Partial<OfferFilterDto>, today: string): Prisma.LeaseOfferWhereInput[] {
    const view: Prisma.LeaseOfferWhereInput =
        filter.view === "to-approve"
            ? { status: "PENDING_APPROVAL" }
            : filter.view === "open"
              ? { status: { in: OPEN_OFFER_STATUSES } }
              : filter.view === "expired"
                ? { status: { in: EXPIRABLE_OFFER_STATUSES }, validUntil: { lt: toPlainDate(today) } }
                : {};
    const search = filter.search;
    return [
        view,
        filter.status ? { status: { in: filter.status } } : {},
        filter.buildingId ? { buildingId: filter.buildingId } : {},
        filter.unitId ? { unitId: filter.unitId } : {},
        filter.enquiryId ? { enquiryId: filter.enquiryId } : {},
        search
            ? {
                  OR: [
                      { code: { contains: search, mode: "insensitive" } },
                      { enquiry: { is: { prospectName: { contains: search, mode: "insensitive" } } } },
                      { unit: { is: { number: { contains: search, mode: "insensitive" } } } },
                  ],
              }
            : {},
    ];
}

// An open offer past "valid until" (computed — no scheduler)
export const isOfferExpired = (o: { status: string; validUntil: Date }, today: string) =>
    (EXPIRABLE_OFFER_STATUSES as string[]).includes(o.status) && fromPlainDate(o.validUntil) < today;

// ---------- Locks ----------

// Locks the unit rows until the transaction ends, always in id order (two writers never wait for each other in a circle)
export async function lockUnits(tx: Tx, unitIds: string[]) {
    for (const id of [...new Set(unitIds)].sort()) {
        await tx.$queryRaw`SELECT id FROM "Unit" WHERE id = ${id} FOR UPDATE`;
    }
}

// Management agreements: the building row (whole-building and unit agreements of one building wait for each other)
export async function lockBuilding(tx: Tx, buildingId: string) {
    await tx.$queryRaw`SELECT id FROM "Building" WHERE id = ${buildingId} FOR UPDATE`;
}

// ---------- Codes ----------

// ENQ-000001 / OFR-000001 / LSE-000001 / MGT-0001 / PTY-0001: highest code with this prefix + 1. Codes are zero-padded,
// so the highest string is the highest number; a race → withCodeRetry.
export async function nextLeasingCode(
    find: (args: { where: { companyId: string; code: { startsWith: string } }; orderBy: { code: "desc" }; select: { code: true } }) => Promise<{ code: string } | null>,
    companyId: string,
    prefix: string,
    digits: number,
): Promise<string> {
    const last = await find({ where: { companyId, code: { startsWith: prefix } }, orderBy: { code: "desc" }, select: { code: true } });
    const n = last ? Number(last.code.slice(prefix.length)) : 0;
    return prefix + String((Number.isInteger(n) ? n : 0) + 1).padStart(digits, "0");
}

// ---------- Timeline ----------

export type EventTarget = { enquiryId: string } | { offerId: string } | { contractId: string };

// One line in the leasing timeline (inside the caller's transaction)
export async function addEvent(tx: Tx, companyId: string, target: EventTarget, type: LeasingEventType, message: string, actor: { userId: string | null; name: string }) {
    await tx.leasingEvent.create({ data: { companyId, ...target, type, message, actorId: actor.userId, actorName: actor.name } });
}

// ---------- Company time zone ----------

// "YYYY-MM-DD" + "HH:MM" in the company time zone → the instant (midnight of that day + the minutes, as bookings do)
export function zonedInstant(date: string, time: string, timeZone: string): Date {
    const [h, m] = time.split(":").map(Number);
    return new Date(zonedMidnight(date, timeZone).getTime() + (h * 60 + m) * 60_000);
}

// An instant → its local "YYYY-MM-DD" and "HH:MM" in the company time zone (edit forms get them from the API)
export function localDateTime(instant: Date, timeZone: string): { date: string; time: string } {
    const parts = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(instant);
    const get = (type: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === type)?.value ?? "00";
    return { date: `${get("year")}-${get("month")}-${get("day")}`, time: `${get("hour")}:${get("minute")}` };
}

// ---------- Values ----------

// Decimal (or null) → number for the JSON answers
export const toNum = (d: { toString(): string } | null | undefined) => (d === null || d === undefined ? null : Number(d.toString()));

// Date column → "YYYY-MM-DD" (or null)
export const plain = (d: Date | null | undefined) => (d ? fromPlainDate(d) : null);

// "YYYY-MM-DD" (or null / undefined) → Date column value
export const toDateCol = (d: string | null | undefined) => (d ? toPlainDate(d) : null);
