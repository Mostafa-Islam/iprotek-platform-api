/**
 * File: prisma/seed.ts
 * Purpose: Fills the database with starting data for development:
 *          the IMS company, its 4 default roles (src/roles/default-roles.ts), buildings, levels
 *          and units, residents, staff (2 technicians with a portal login), categories (asset, part,
 *          work order, PM), assets, ~25 work orders with their activity timeline, one resident with a
 *          portal login (Requester role), 11 work requests in every status (2 converted to work orders) and
 *          8 PPM plans (2 paused) with their generated work orders (on time, late, overdue, "previous still open"),
 *          6 vendors (1 inactive), 2 stores, 32 parts (some low / out of stock) with receipts, a transfer, a count
 *          correction, parts issued on 10 work orders (one cancelled → returned) and 4 work orders done by vendors.
 *          Super Admin portal (Step 26): 2 platform logins (Platform Owner + Platform Support), IMS with the
 *          "maintenance" module enabled, and a second demo company TNT-0002 WITHOUT maintenance (1 building,
 *          1 admin) to check isolation and module hiding.
 *          Audit log (Step 27): ~15 sample rows for IMS over the last 7 days (logins, a building edit, work-order
 *          status changes, a settings change, a stock receipt, a support visit with one change, an import), so the
 *          Audit Log page isn't empty — real changes made in the app add their own rows.
 *          Stops at once if a default role uses a permission missing from src/auth/permission-list.ts.
 *          Safe to run again: it deletes IMS, TNT-0002 and the 2 platform logins first, then recreates them.
 *          At the end unit.occupied is recomputed from the residents (≥1 ACTIVE resident).
 *          Resident stays (Step 31, unit / building history): one per resident (moved-out residents closed in the
 *          past), a former occupant on every 4th lived-in unit (resident deleted since → name only) and 3 residents
 *          who moved from another unit of their building.
 *          Warranty and due dates are relative to TODAY, so "expired" / "overdue" stay true on every run.
 *          Assets with a work order IN_PROGRESS / ON_HOLD end up UNDER_MAINTENANCE (same rule as the API).
 *          Tenant appointments (Step 35): PPM-0009 "needs a tenant appointment" on the resident login's unit (an older visit
 *          DONE, the next one PROPOSED for the resident to confirm), a resident-requested change, a NO_ACCESS visit with its
 *          new TO_BOOK one (work order on hold), a visit CONFIRMED for today (technician Rajesh Kumar) and one to book.
 *          DLP tracking (Step 36): 8 defect categories, a main contractor (VEN-0007), DLP-0001 Pearl Tower (whole building,
 *          ends in 50 days → "Ending soon"), DLP-0002 Lusail Residence levels 01–03 (MEP contractor, ended 60 days ago, not
 *          closed → "Ended"), 10 defects in every state (to assess — from the resident login's request —, eligible, overdue,
 *          inspected, rectified, closed, reopened, not eligible by override, converted after the DLP ended, back-charged).
 *          Facility Booking (Step 37): the "facilities" module for IMS, 5 facilities (Pearl Tower: Gym in the gym area — shared,
 *          10 places —, Swimming Pool — shared, free times —, BBQ Area — exclusive, approval, deposit; Lusail Residence: Function
 *          Hall — exclusive, approval, fee + deposit —, Tennis Court), a Pool closure in 5 days that flags one booking, one blocked
 *          unit in Lusail and 17 bookings in every state (5 of the resident login), relative to today in Doha time.
 *          Leasing & Contracts (Step 38): the "leasing" module for IMS, leasing data on 15 units (2 off the market), 2 owners
 *          (a company for Pearl Tower, a person for Lusail) + 4 tenants + the 5 Master Tenants as parties, 11 enquiries in
 *          every stage (viewings; offers draft / waiting — submitted by the technician so the admin can approve — / approved /
 *          accepted / rejected / contracted; 2 lost), 8 tenant leases on EXISTING Master Tenants (2 running, 1 ending in 45
 *          days, 1 renewed + its active renewal, 1 terminated 20 days ago — the tenant moved out —, 1 signed from the accepted
 *          offer starting in 10 days, 1 draft) and 2 management agreements (MGT-0001 Pearl Tower whole building 8 %, MGT-0002
 *          Lusail levels 01–02 fixed QAR). The terminated lease never uses the resident login's unit or a unit with
 *          appointments / facility bookings.
 *          Rent, cheques, deposits (Step 39, seedRent — made with the app's own RentLedgerService): schedules on the 4 active
 *          leases + the renewed and the terminated one; LSE-000001 = 12 cheques (cleared, 1 deposited, 1 bounced + replaced, the
 *          rest in hand); LSE-000002 = bank transfers (2 late), 1 part-paid, 1 bounced cheque not settled, 1 unpaid → overdue in
 *          three age groups; LSE-000003 paid; LSE-000005 (renewal) took over the old deposit → QAR 400 top-up due, its first
 *          rent is late; LSE-000006 (terminated) = deposit settled (unpaid rent + cleaning deducted, the rest refunded);
 *          LSE-000007 (signed) = its booking deposit moved to the security deposit + 12 cheques waiting for the activation; the
 *          accepted offer holds a booking deposit of QAR 2,000.
 *          Owner billing (Step 40, seedOwnerBilling — made with the app's own services): the agent Doha Homes Brokerage with 2
 *          commissions (COM-000001 owner-paid, paid to the agent, on the first invoice; COM-000002 tenant-paid, due), MGT-0001
 *          invoiced for the last 2 months (the older one settled by the remittance to the owner, the newer one unpaid), MGT-0002 a
 *          draft for its last finished quarter; the units with old arrears can't book facilities (LSE-000001 and LSE-000002).
 *          Communication (Step 42, seedCommunication): the "communication" module for IMS; 6 announcements (pinned, for Pearl Tower,
 *          scheduled, expired, archived, draft), a sent memo with its stored recipients (no emails) + a newsletter draft, 4 events
 *          (answers with limited places, for Pearl Tower, cancelled, draft). The email switches stay OFF: the sample addresses aren't real.
 *          Resident Services (Step 43, seedServices): the "services" module for IMS; 4 services, requests in every state (one of the
 *          resident login is done and waits for a rating, one today for Rajesh), ratings (one low), an open move-in form ready to sign
 *          and an open move-out form.
 *          Resident experience (Step 44): prisma/seed-resident-experience.ts — privilege cards & classes, AI assistant and WhatsApp, both with
 *          the DEMO provider (no network, no real account).
 */
import "dotenv/config";
import { PrismaPg } from "@prisma/adapter-pg";
import {
    PrismaClient,
    type AssetCriticality,
    type AssetStatus,
    type CategoryType,
    type Prisma,
    type RecordStatus,
    type ResidentType,
    type ServiceRequest,
    type WorkOrderPriority,
    type PartUnit,
    type WorkOrderStatus,
} from "../src/generated/prisma/client.js";
import { hash } from "bcryptjs";
import { createDefaultRoles, unknownDefaultPermissions } from "../src/roles/default-roles.js";
import { addDays, indexOnOrAfter, isoDate, occurrence, type FrequencyUnit } from "../src/maintenance/ppm/ppm-schedule.js";
import { applyMove, UNIT_LABEL, type StockLevels, type StockMove } from "../src/maintenance/parts/stock-math.js";
import { zonedMidnight } from "../src/common/time-zone.js";
import { dayText } from "../src/maintenance/dlp-periods/dlp-rules.js";
import { allocateOldestFirst } from "../src/leasing/rent/allocation.js";
import { LEASE_SELECT, RentLedgerService, termsOfLease } from "../src/leasing/rent/rent-ledger.service.js";
import { rentSchedule } from "../src/leasing/rent/rent-schedule.js";
import type { AuditService } from "../src/audit/audit.service.js";
import type { DataScopeService } from "../src/auth/data-scope.js";
import { CommissionsService } from "../src/leasing/commissions/commissions.service.js";
import { lastFinishedPeriod } from "../src/leasing/owner-billing/billing-period.js";
import { AGREEMENT_SELECT, datesOf, OwnerFiguresService } from "../src/leasing/owner-billing/owner-figures.service.js";
import { OwnerInvoicesService } from "../src/leasing/owner-billing/owner-invoices.service.js";
import { OwnerStatementsService } from "../src/leasing/owner-billing/owner-statements.service.js";
import { ArrearsRestrictionService } from "../src/leasing/rent/arrears-restriction.service.js";
import type { RentService } from "../src/leasing/rent/rent.service.js";
import { UnitRestrictionsService } from "../src/locations/restrictions/unit-restrictions.service.js";
import { SETTINGS, type SettingKey } from "../src/settings/settings.registry.js";
import type { SettingsService } from "../src/settings/settings.service.js";
import type { SubscriptionsService } from "../src/subscriptions/subscriptions.service.js";
import type { PrismaService } from "../src/prisma/prisma.service.js";
import { removeSeedFiles, seedResidentExperience } from "./seed-resident-experience.js";
// Same connection setup as PrismaService
const prisma = new PrismaClient({
    adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL! }),
});

// Shape of one building in the seed list
type BuildingSeed = {
    code: string;
    name: string;
    nameAr: string;
    type: string;
    zone: string;
    street: string;
    buildingNo: string;
    basements: number;
    floors: number;
    unitsPerFloor: number;
    hasRoof: boolean;
};

// Buildings to create (same style as the front-end mock)
const BUILDINGS: BuildingSeed[] = [
    { code: "BLD-001", name: "Pearl Tower", nameAr: "برج اللؤلؤة", type: "residential", zone: "66", street: "Porto Arabia", buildingNo: "12", basements: 2, floors: 12, unitsPerFloor: 6, hasRoof: true },
    { code: "BLD-002", name: "West Bay Plaza", nameAr: "بلازا الخليج الغربي", type: "commercial", zone: "61", street: "Al Corniche", buildingNo: "45", basements: 3, floors: 20, unitsPerFloor: 4, hasRoof: true },
    { code: "BLD-003", name: "Lusail Residence", nameAr: "سكن لوسيل", type: "residential", zone: "69", street: "Marina Blvd", buildingNo: "7", basements: 1, floors: 8, unitsPerFloor: 8, hasRoof: false },
    { code: "BLD-004", name: "Msheireb Heights", nameAr: "مرتفعات مشيرب", type: "mixed", zone: "3", street: "Msheireb St", buildingNo: "21", basements: 2, floors: 10, unitsPerFloor: 5, hasRoof: true },
];

// Two-digit numbers: 3 → "03"
const pad2 = (n: number) => String(n).padStart(2, "0");

// Builds the level list for one building, from bottom to top
function buildLevels(b: BuildingSeed) {
    const levels: { code: string; name: string; sortOrder: number }[] = [];

    // Basements: B2, B1 (negative order so they sort under ground)
    for (let i = b.basements; i >= 1; i--) {
        levels.push({ code: `B${i}`, name: `Basement ${i}`, sortOrder: -i });
    }

    // Ground floor
    levels.push({ code: "G", name: "Ground Floor", sortOrder: 0 });

    // Normal floors: 01, 02, 03...
    for (let i = 1; i <= b.floors; i++) {
        levels.push({ code: pad2(i), name: `Floor ${i}`, sortOrder: i });
    }

    // Roof
    if (b.hasRoof) {
        levels.push({ code: "R", name: "Roof", sortOrder: b.floors + 1 });
    }

    return levels;
}

// ---------- Rent, cheques, deposits (Step 39) ----------
// The leases of seedLeasing by code. Schedules, payments and receipts go through the app's own RentLedgerService, so the paid
// amounts, statuses and allocations are exactly what the app would write. Dates are relative to today in Doha.

async function seedRent(companyId: string) {
    const today = dohaToday();
    const day = (iso: string) => new Date(`${iso}T00:00:00.000Z`);
    const notAfterToday = (iso: string) => (iso > today ? today : iso);
    const admin = await prisma.user.findFirstOrThrow({ where: { companyId, email: "admin@ims.qa" }, select: { id: true, name: true } });
    const tech = await prisma.user.findFirstOrThrow({ where: { companyId, email: "rajesh.kumar@ims.qa" }, select: { id: true, name: true } });
    const who = { userId: admin.id, name: admin.name };
    const ledger = new RentLedgerService(prisma as unknown as PrismaService);

    const lease = (no: number) => prisma.contract.findFirstOrThrow({ where: { companyId, code: `LSE-${String(no).padStart(6, "0")}` }, select: LEASE_SELECT });
    type Lease = Awaited<ReturnType<typeof lease>>;
    const line = (contractId: string, message: string, at: string) => prisma.leasingEvent.create({ data: { companyId, contractId, type: "RENT", message, at: new Date(`${notAfterToday(at)}T07:00:00.000Z`), actorId: admin.id, actorName: admin.name } });

    // The schedule of a lease; returns its rows with their ids
    const schedule = async (l: Lease) => {
        const { count } = await ledger.generate(prisma, l, who);
        await line(l.id, `Rent schedule generated: ${count} installment(s)`, l.startDate.toISOString().slice(0, 10));
        const rows = await prisma.rentInstallment.findMany({ where: { contractId: l.id }, orderBy: { number: "asc" } });
        return rows.map((r) => ({ id: r.id, number: r.number, due: r.dueDate.toISOString().slice(0, 10), amount: Number(r.amount) }));
    };
    type Installment = Awaited<ReturnType<typeof schedule>>[number];

    // One installment paid "late" days after its due date
    const pay = async (l: Lease, i: Installment, late: number, method: "BANK_TRANSFER" | "CASH" | "CARD" | "CHEQUE", over: { amount?: number; reference?: string; chequeId?: string } = {}) => {
        const amount = over.amount ?? i.amount;
        const on = notAfterToday(plusDays(i.due, late));
        const paid = await ledger.pay(
            prisma,
            l,
            { receivedOn: on, amount, method, reference: over.reference ?? (method === "BANK_TRANSFER" ? `TRF-${i.due.replaceAll("-", "")}` : null), chequeId: over.chequeId, payerName: l.tenantParty?.name ?? "Tenant" },
            [{ installmentId: i.id, amount }],
            who,
        );
        await line(l.id, `QAR ${amount} received for installment ${i.number} — receipt ${paid.receipt!.code}`, on);
    };

    // One cheque of the register
    let chequeNo = 410200;
    const cheque = (l: Lease, i: { id?: string; number: number; due: string; amount: number }, status: "RECEIVED" | "DEPOSITED" | "CLEARED" | "BOUNCED" | "REPLACED", over: Partial<Prisma.RentChequeUncheckedCreateInput> = {}) =>
        prisma.rentCheque.create({
            data: {
                companyId,
                contractId: l.id,
                installmentNumber: i.number,
                installmentId: i.id ?? null,
                chequeNumber: String(++chequeNo),
                bankName: "Qatar National Bank",
                drawerName: l.tenantParty?.name ?? "Tenant",
                amount: i.amount,
                chequeDate: day(i.due),
                status,
                receivedOn: day(notAfterToday(l.startDate.toISOString().slice(0, 10))),
                depositedOn: status === "RECEIVED" ? null : day(i.due),
                clearedOn: status === "CLEARED" ? day(notAfterToday(plusDays(i.due, 2))) : null,
                bouncedOn: status === "BOUNCED" || status === "REPLACED" ? day(notAfterToday(plusDays(i.due, 3))) : null,
                bounceReason: status === "BOUNCED" || status === "REPLACED" ? "Insufficient funds" : null,
                bankCharge: status === "BOUNCED" || status === "REPLACED" ? 150 : null,
                recordedById: admin.id,
                recordedByName: admin.name,
                ...over,
            },
            select: { id: true, chequeNumber: true },
        });

    // ---------- Deposits: one ledger row = one entry + the running total ----------
    const entry = async (depositId: string, type: "RECEIVED" | "MOVED_IN" | "MOVED_OUT" | "DEDUCTED" | "REFUNDED", amount: number, on: string, over: Partial<Prisma.DepositEntryUncheckedCreateInput> = {}) => {
        await prisma.deposit.update({ where: { id: depositId }, data: { heldAmount: { increment: amount } } });
        return prisma.depositEntry.create({ data: { companyId, depositId, type, amount, onDate: day(notAfterToday(on)), actorId: admin.id, actorName: admin.name, at: new Date(`${notAfterToday(on)}T07:00:00.000Z`), ...over }, select: { id: true } });
    };
    const received = async (depositId: string, amount: number, on: string, payer: string) => {
        const e = await entry(depositId, "RECEIVED", amount, on, { method: "BANK_TRANSFER", reference: `DEP-${on.replaceAll("-", "")}` });
        await ledger.receipt(prisma, companyId, { depositEntryId: e.id }, payer);
    };
    const security = async (l: Lease, amount: number, on: string) => {
        const deposit = await prisma.deposit.create({ data: { companyId, kind: "SECURITY", contractId: l.id }, select: { id: true } });
        if (amount) await received(deposit.id, amount, on, l.tenantParty?.name ?? "Tenant");
        return deposit.id;
    };
    const startOf = (l: Lease) => l.startDate.toISOString().slice(0, 10);

    // ---------- LSE-000001: 12 cheques in every state ----------
    const one = await lease(1);
    await security(one, Number(one.depositAmount), startOf(one));
    const oneRows = await schedule(one);
    const dueOne = oneRows.filter((i) => i.due <= today).length; // about 8 by now
    for (const i of oneRows) {
        if (i.number < dueOne - 1) {
            const c = await cheque(one, i, "CLEARED");
            await pay(one, i, 2, "CHEQUE", { reference: c.chequeNumber, chequeId: c.id });
        } else if (i.number === dueOne - 1) {
            // Bounced, replaced by a new cheque to deposit in 3 days → this month's rent is late until it clears
            const bounced = await cheque(one, i, "REPLACED");
            await cheque(one, i, "RECEIVED", { replacesId: bounced.id, chequeDate: day(plusDays(today, 3)), receivedOn: day(notAfterToday(plusDays(i.due, 6))) });
            await line(one.id, `Cheque ${bounced.chequeNumber} bounced: Insufficient funds — replaced`, plusDays(i.due, 6));
        } else {
            await cheque(one, i, i.number === dueOne ? "DEPOSITED" : "RECEIVED");
        }
    }

    // ---------- LSE-000002: bank transfers, some late; part-paid, a bounced cheque, unpaid ----------
    const two = await lease(2);
    await security(two, Number(two.depositAmount), startOf(two));
    const twoRows = await schedule(two);
    const dueTwo = twoRows.filter((i) => i.due <= today).length; // about 11 by now
    for (const i of twoRows.slice(0, dueTwo)) {
        const left = dueTwo - i.number; // 0 = the latest one
        if (left > 2) await pay(two, i, i.number === 3 ? 12 : i.number === 6 ? 20 : 1, "BANK_TRANSFER");
        else if (left === 2) await pay(two, i, 9, "CASH", { amount: 5000 });
        else if (left === 1) {
            const c = await cheque(two, i, "BOUNCED", { bankName: "Commercial Bank of Qatar" });
            await line(two.id, `Cheque ${c.chequeNumber} bounced: Insufficient funds`, plusDays(i.due, 3));
        }
    }

    // ---------- LSE-000003: always paid ----------
    const three = await lease(3);
    await security(three, Number(three.depositAmount), startOf(three));
    for (const i of (await schedule(three)).filter((r) => r.due <= today)) await pay(three, i, 0, i.number % 2 ? "CARD" : "BANK_TRANSFER");

    // ---------- LSE-000004 (renewed) → LSE-000005 (its renewal): the deposit moved over, QAR 400 top-up due ----------
    const old = await lease(4);
    const oldDeposit = await security(old, Number(old.depositAmount), startOf(old));
    for (const i of await schedule(old)) await pay(old, i, i.number % 5 === 0 ? 8 : 1, "BANK_TRANSFER");
    const renewal = await lease(5);
    await schedule(renewal); // its first rent isn't paid → overdue
    const moved = Number(old.depositAmount);
    const renewalDeposit = await security(renewal, 0, startOf(renewal));
    await entry(oldDeposit, "MOVED_OUT", -moved, startOf(renewal), { relatedCode: renewal.code });
    await prisma.deposit.update({ where: { id: oldDeposit }, data: { status: "MOVED" } });
    await entry(renewalDeposit, "MOVED_IN", moved, startOf(renewal), { relatedCode: old.code });
    await line(renewal.id, `Security deposit QAR ${moved} taken over from ${old.code}`, startOf(renewal));

    // ---------- LSE-000006 (terminated): later rent cancelled, deposit settled ----------
    const ended = await lease(6);
    const endedOn = ended.endedOn!.toISOString().slice(0, 10);
    const held = Number(ended.depositAmount);
    const endedDeposit = await security(ended, held, startOf(ended));
    const endedRows = (await schedule(ended)).filter((r) => r.due <= endedOn);
    for (const i of endedRows) await pay(ended, i, 1, "BANK_TRANSFER", i === endedRows.at(-1) ? { amount: 8000 } : {}); // QAR 800 short at the end
    await ledger.closeWithContract(prisma, ended.id, endedOn, who);
    const settledOn = notAfterToday(plusDays(endedOn, 7));
    const unpaid = (await ledger.openInstallments(prisma, ended.id)).reduce((a, i) => a + i.balance, 0);
    const deductions = [
        { kind: "UNPAID_RENT" as const, amount: unpaid, reason: "Rest of the last month" },
        { kind: "CLEANING" as const, amount: 600, reason: "Deep cleaning after the move-out" },
    ];
    const deducted = deductions.reduce((a, x) => a + x.amount, 0);
    const settlement = await prisma.depositSettlement.create({
        data: {
            companyId, depositId: endedDeposit, status: "REFUNDED", heldAmount: held, deductionTotal: deducted, refundAmount: held - deducted,
            requestedById: tech.id, requestedByName: tech.name, decidedById: admin.id, decidedByName: admin.name, decidedAt: day(settledOn), decisionNote: "Checked with the move-out report",
            refundedOn: day(settledOn), method: "BANK_TRANSFER", reference: "REF-0006", refundedById: admin.id, refundedByName: admin.name, closedAt: day(settledOn),
            deductions: { create: deductions.map((x) => ({ companyId, ...x })) },
        },
        select: { id: true },
    });
    for (const x of deductions) await entry(endedDeposit, "DEDUCTED", -x.amount, settledOn, { note: x.reason });
    await ledger.pay(prisma, ended, { receivedOn: settledOn, amount: unpaid, method: "DEPOSIT", notes: "Unpaid rent taken from the security deposit", settlementId: settlement.id, payerName: ended.tenantParty?.name ?? "Tenant" }, allocateOldestFirst(unpaid, await ledger.openInstallments(prisma, ended.id)).lines, who);
    await entry(endedDeposit, "REFUNDED", -(held - deducted), settledOn, { method: "BANK_TRANSFER", reference: "REF-0006" });
    await prisma.deposit.update({ where: { id: endedDeposit }, data: { status: "SETTLED" } });
    await line(ended.id, `Deposit settled: QAR ${held - deducted} refunded, QAR ${deducted} deducted`, settledOn);

    // ---------- LSE-000007 (signed): booking deposit moved, cheques waiting for the activation ----------
    const signed = await lease(7);
    const contracted = await prisma.leaseOffer.findFirstOrThrow({ where: { companyId, status: "CONTRACTED" }, select: { id: true, code: true, enquiry: { select: { prospectName: true } } } });
    const booking = await prisma.deposit.create({ data: { companyId, kind: "BOOKING", offerId: contracted.id }, select: { id: true } });
    await received(booking.id, 2000, plusDays(today, -8), contracted.enquiry.prospectName);
    const signedDeposit = await security(signed, 0, today);
    await entry(booking.id, "MOVED_OUT", -2000, plusDays(today, -3), { relatedCode: signed.code });
    await prisma.deposit.update({ where: { id: booking.id }, data: { status: "MOVED" } });
    await entry(signedDeposit, "MOVED_IN", 2000, plusDays(today, -3), { relatedCode: contracted.code });
    await line(signed.id, `Booking deposit QAR 2000 of ${contracted.code} moved to the security deposit`, plusDays(today, -3));
    for (const r of rentSchedule(termsOfLease(signed))) await cheque(signed, { number: r.number, due: r.dueDate, amount: r.amount }, "RECEIVED", { receivedOn: day(plusDays(today, -2)), bankName: "Doha Bank" });

    // ---------- The accepted offer: a booking deposit held ----------
    const accepted = await prisma.leaseOffer.findFirstOrThrow({ where: { companyId, status: "ACCEPTED" }, select: { id: true, enquiry: { select: { prospectName: true } } } });
    const acceptedDeposit = await prisma.deposit.create({ data: { companyId, kind: "BOOKING", offerId: accepted.id }, select: { id: true } });
    await received(acceptedDeposit.id, 2000, plusDays(today, -5), accepted.enquiry.prospectName);

    return {
        installments: await prisma.rentInstallment.count({ where: { companyId } }),
        payments: await prisma.rentPayment.count({ where: { companyId } }),
        cheques: await prisma.rentCheque.count({ where: { companyId } }),
        deposits: await prisma.deposit.count({ where: { companyId } }),
    };
}

// ---------- Owner invoices, commissions, facility block for overdue rent (Step 40) ----------
// Through the app's own services (as the admin, default settings), so every figure is what the app would write.
// No audit rows: there is no request — the Audit Log has its own samples.

async function seedOwnerBilling(companyId: string) {
    const code = "TNT-0001";
    const today = dohaToday();
    const admin = await prisma.user.findFirstOrThrow({ where: { companyId, email: "admin@ims.qa" }, select: { id: true, name: true } });
    const tech = await prisma.user.findFirstOrThrow({ where: { companyId, email: "rajesh.kumar@ims.qa" }, select: { id: true, name: true } });

    const db = prisma as unknown as PrismaService;
    const audit = { log: async () => undefined } as unknown as AuditService;
    const scopes = { actor: async () => ({ userId: admin.id, name: admin.name, staffId: null, permissions: ["*"], scope: { kind: "all" } }) } as unknown as DataScopeService;
    const settings = { companyToday: async () => new Date(`${today}T00:00:00.000Z`), getSetting: async (_code: string, key: SettingKey) => SETTINGS[key].defaults } as unknown as SettingsService;
    const figures = new OwnerFiguresService();
    const invoices = new OwnerInvoicesService(db, audit, scopes, settings, figures, new RentLedgerService(db), {} as RentService);
    const statements = new OwnerStatementsService(db, scopes, settings, invoices, figures, {} as RentService);
    const commissions = new CommissionsService(db, audit, scopes, settings);

    const agreement = (no: string) => prisma.contract.findFirstOrThrow({ where: { companyId, code: no }, select: AGREEMENT_SELECT });
    const [pearl, lusail] = [await agreement("MGT-0001"), await agreement("MGT-0002")];

    // ---------- The agent and 2 commissions (the technician "activated" the leases, so the admin may approve) ----------
    const parties = await prisma.leaseParty.count({ where: { companyId } });
    const agent = await prisma.leaseParty.create({
        data: {
            companyId, code: `PTY-${String(parties + 1).padStart(4, "0")}`, type: "COMPANY", name: "Doha Homes Brokerage WLL", nameAr: "دوحة هومز للوساطة العقارية", crNumber: "77881", phone: "+974 44112233", email: "deals@dohahomes.qa",
            contactName: "Nadia Rahman", contactPhone: "+974 55440011", contactIdType: "QID", contactIdNumber: "28463400055", isAgent: true, createdById: admin.id, createdByName: admin.name,
        },
        select: { id: true },
    });
    const leases = await prisma.contract.findMany({ where: { companyId, kind: "TENANT_LEASE", status: "ACTIVE", renewalOfId: null }, orderBy: { code: "asc" }, select: { id: true, buildingId: true } });
    const ownerPaid = leases.find((l) => l.buildingId === pearl.buildingId); // its owner gets the invoices below
    const tenantPaid = leases.find((l) => l.id !== ownerPaid?.id);
    const commission = async (leaseId: string, payer: "OWNER" | "TENANT") => {
        const lease = await prisma.contract.update({ where: { id: leaseId }, data: { agentPartyId: agent.id, commissionBasis: "MONTHS_OF_RENT", commissionValue: 0.5, commissionPayer: payer } });
        await commissions.createForActivation(prisma, lease, false, { userId: tech.id, name: tech.name });
        return prisma.commission.findUniqueOrThrow({ where: { contractId: leaseId }, select: { id: true } });
    };
    if (ownerPaid) {
        const first = await commission(ownerPaid.id, "OWNER");
        await commissions.approve(code, admin.id, first.id);
        await commissions.pay(code, admin.id, first.id, { paidOn: plusDays(today, -20), method: "BANK_TRANSFER", reference: "TRF-AGENT-01" });
    }
    if (tenantPaid) await commission(tenantPaid.id, "TENANT");

    // ---------- Invoices ----------
    const make = async (agreementId: string, month: string) => (await invoices.generate(code, admin.id, { month, agreementIds: [agreementId] })).created[0]?.id;
    const month = (back: number) => {
        const [y, m] = today.split("-").map(Number);
        return new Date(Date.UTC(y, m - 1 - back, 1)).toISOString().slice(0, 7);
    };
    // Two months ago: issued, then settled from the rent paid over to the owner
    const older = await make(pearl.id, month(2));
    if (older) {
        await invoices.issue(code, admin.id, older);
        const read = () => prisma.ownerInvoice.findUniqueOrThrow({ where: { id: older }, select: { rentCollected: true, total: true, paidAmount: true } });
        if (Number((await read()).rentCollected) > 0) await statements.remit(code, admin.id, older, { paidOn: plusDays(today, -5), deductInvoice: true, method: "BANK_TRANSFER", reference: "TRF-OWNER-01" });
        // What that month's rent didn't cover: the owner transferred it, so this invoice is always PAID
        const i = await read();
        const left = (Math.round(Number(i.total) * 100) - Math.round(Number(i.paidAmount) * 100)) / 100;
        if (left > 0) await invoices.pay(code, admin.id, older, { paidOn: plusDays(today, -4), amount: left, method: "BANK_TRANSFER", reference: "TRF-OWNER-02" });
    }
    // Last month: issued, not paid
    const newer = await make(pearl.id, month(1));
    if (newer) await invoices.issue(code, admin.id, newer);
    // Lusail (quarterly, fixed fee): a draft with extra works
    const quarter = lastFinishedPeriod(datesOf(lusail), today);
    const draft = quarter ? await make(lusail.id, quarter.end.slice(0, 7)) : undefined;
    if (draft) await invoices.update(code, admin.id, draft, { extraWorks: [{ description: "Repainting of the level 01 corridor", amount: 1850, reference: "WO-000004" }], notes: "Photos sent to the owner" });

    // ---------- Facility block: the same run as the hourly job ----------
    const restrictions = new ArrearsRestrictionService(db, audit, settings, { hasModule: async () => true } as unknown as SubscriptionsService, new UnitRestrictionsService(db));
    const { blocked } = await restrictions.runCompany({ id: companyId, code });
    return { invoices: await prisma.ownerInvoice.count({ where: { companyId } }), commissions: await prisma.commission.count({ where: { companyId } }), remittances: await prisma.ownerRemittance.count({ where: { companyId } }), blocked };
}

async function main() {
    // Safety check: the permission list lives in two places (front + API) — CLAUDE.md §6.8
    const unknown = unknownDefaultPermissions();
    if (unknown.length > 0) {
        throw new Error(`Default roles use permissions missing from src/auth/permission-list.ts: ${unknown.join(", ")}`);
    }

    // Remove old data of the seeded companies (IMS and the demo company). Stock movements, work requests, work orders,
    // assets and residents first (their links are NoAction), then the company (cascade deletes buildings, levels,
    // units, roles, users, staff, categories, parts, stores, vendors, modules, support visits)
    for (const code of ["TNT-0001", DEMO_COMPANY.code]) {
        const where = { company: { code } };
        // Privileges (Step 44): redemptions → cards → tiers, offers → partners, seats → dates are NoAction; the rest goes with the company
        await removeSeedFiles(prisma, code);
        await prisma.offerRedemption.deleteMany({ where });
        await prisma.privilegeOffer.deleteMany({ where });
        await prisma.privilegeCard.deleteMany({ where });
        await prisma.classBooking.deleteMany({ where });
        await prisma.communityClass.deleteMany({ where });
        await prisma.partMovement.deleteMany({ where });
        await prisma.workRequest.deleteMany({ where });
        // Owner reports and rent notices (Step 41) point to contracts / installments (NoAction); emails go with the company
        await prisma.rentNotice.deleteMany({ where });
        await prisma.ownerReport.deleteMany({ where });
        // Owner billing (Step 40): payments / remittances / commissions point to invoices, all of them to contracts (NoAction)
        await prisma.ownerInvoicePayment.deleteMany({ where });
        await prisma.ownerRemittance.deleteMany({ where });
        await prisma.ownerInvoiceLine.deleteMany({ where });
        await prisma.commission.deleteMany({ where });
        await prisma.ownerInvoice.deleteMany({ where });
        // Rent (Step 39): money points to contracts / offers (NoAction) → before them (allocations, entries, receipts cascade)
        await prisma.rentPayment.deleteMany({ where });
        await prisma.rentCheque.deleteMany({ where });
        await prisma.rentInstallment.deleteMany({ where });
        await prisma.deposit.deleteMany({ where });
        // Leasing (Step 38): contracts → offers → enquiries → parties point to units / buildings / residents (NoAction)
        await prisma.contract.deleteMany({ where });
        await prisma.leaseOffer.deleteMany({ where });
        await prisma.leaseEnquiry.deleteMany({ where });
        await prisma.leaseParty.deleteMany({ where });
        // Facility Booking (Step 37): bookings point to facilities, units and buildings (NoAction) → before them
        await prisma.facilityBooking.deleteMany({ where });
        await prisma.facility.deleteMany({ where });
        // DLP (Step 36): defects point to work orders, periods and vendors (NoAction) → before them
        await prisma.defect.deleteMany({ where });
        await prisma.dlpPeriod.deleteMany({ where });
        await prisma.workOrder.deleteMany({ where });
        await prisma.ppmPlan.deleteMany({ where });
        await prisma.part.deleteMany({ where });
        await prisma.store.deleteMany({ where });
        await prisma.vendor.deleteMany({ where });
        await prisma.asset.deleteMany({ where });
        await prisma.resident.deleteMany({ where });
        await prisma.company.deleteMany({ where: { code } });
    }
    // Platform logins (no company → not removed by the cascade)
    await prisma.user.deleteMany({ where: { email: { in: PLATFORM_USERS.map((u) => u.email) } } });

    // The first company on the platform (profile as the Super Admin portal shows it)
    const company = await prisma.company.create({
        data: {
            code: "TNT-0001",
            name: "IMS Facilities & Projects Management",
            nameAr: "آي إم إس لإدارة المرافق والمشاريع",
            crNumber: "123456",
            contactName: "IMS Admin",
            contactEmail: "admin@ims.qa",
            phone: "+974 44001122",
            city: "Doha",
            zone: "25",
            street: "C Ring Road",
            buildingNo: "88",
        },
    });
    // Subscription: Asset & Maintenance (the only built sellable module)
    await prisma.companyModule.create({ data: { companyId: company.id, module: "maintenance", enabled: true, notes: "Seed: full IMS demo" } });
    // Facility Booking (Step 37)
    await prisma.companyModule.create({ data: { companyId: company.id, module: "facilities", enabled: true, notes: "Seed: facility booking demo" } });
    // Leasing & Contracts (Step 38)
    await prisma.companyModule.create({ data: { companyId: company.id, module: "leasing", enabled: true, notes: "Seed: leasing & contracts demo" } });
    // Communication (Step 42)
    await prisma.companyModule.create({ data: { companyId: company.id, module: "communication", enabled: true, notes: "Seed: communication demo" } });
    // Resident Services (Step 43)
    await prisma.companyModule.create({ data: { companyId: company.id, module: "services", enabled: true, notes: "Seed: resident services demo" } });
    // The 4 default roles (same function the Super Admin "create company" will use);
    // returns the locked Full Access role
    const fullAccess = await createDefaultRoles(prisma, company.id);

    // First login account for IMS (change the password after the first login)
    await prisma.user.create({
        data: {
            companyId: company.id,
            roleId: fullAccess.id,
            email: "admin@ims.qa",
            name: "IMS Admin",
            jobTitle: "Company Administrator",
            passwordHash: await hash("Admin@123", 10),
        },
    });
    let unitCount = 0;

    for (const b of BUILDINGS) {
        // Create the building (without the layout fields)
        const building = await prisma.building.create({
            data: {
                companyId: company.id,
                code: b.code,
                name: b.name,
                nameAr: b.nameAr,
                type: b.type,
                city: "Doha",
                zone: b.zone,
                street: b.street,
                buildingNo: b.buildingNo,
            },
        });

        for (const lv of buildLevels(b)) {
            const level = await prisma.level.create({
                data: { companyId: company.id, buildingId: building.id, ...lv },
            });

            // Decide which units go on this level
            let units: { number: string; category: "UNIT" | "AREA"; type: string }[] = [];

            if (lv.code.startsWith("B")) {
                // Basements: 10 parking spaces each
                units = Array.from({ length: 10 }, (_, i) => ({
                    number: `P-${lv.code}${pad2(i + 1)}`,
                    category: "UNIT",
                    type: "parking",
                }));
            } else if (lv.code === "G") {
                // Ground: common areas
                units = [
                    { number: "A-G01", category: "AREA", type: "lobby" },
                    { number: "A-G02", category: "AREA", type: "gym" },
                    { number: "A-G03", category: "AREA", type: "plant-room" },
                ];
            } else if (lv.code !== "R") {
                // Normal floors: apartments or offices
                const unitType = b.type === "commercial" ? "office" : "apartment";
                units = Array.from({ length: b.unitsPerFloor }, (_, i) => ({
                    number: `U-${lv.code}${pad2(i + 1)}`,
                    category: "UNIT",
                    type: unitType,
                }));
            }

            if (units.length === 0) continue;

            // Insert all units of the level in one query.
            // About 70% of rentable units are occupied (fixed pattern, same on every run).
            await prisma.unit.createMany({
                data: units.map((u, i) => ({
                    companyId: company.id,
                    buildingId: building.id,
                    levelId: level.id,
                    ...u,
                    occupied: u.category === "UNIT" && u.type !== "parking" && (i + lv.sortOrder) % 10 < 7,
                })),
            });

            unitCount += units.length;
        }
    }

    const { residents: residentCount, stays: stayCount } = await seedResidents(company.id);
    const occupiedCount = await refreshAllOccupancy(company.id);
    const staffCount = await seedStaff(company.id);
    const assetCount = await seedAssets(company.id);
    const logins = await seedTechnicianLogins(company.id);
    const workOrderCount = await seedWorkOrders(company.id);
    const resident = await seedResidentLogin(company.id);
    const requestCount = await seedWorkRequests(company.id, resident);
    const ppm = await seedPpm(company.id);
    const stock = await seedParts(company.id);
    const visits = await seedAppointments(company.id, resident);
    const dlp = await seedDlp(company.id, resident);
    const fac = await seedFacilities(company.id, resident);
    const leasing = await seedLeasing(company.id, resident);
    const rent = await seedRent(company.id);
    const owner = await seedOwnerBilling(company.id);
    const community = await seedCommunication(company.id, resident);
    const services = await seedServices(company.id, resident);
    const extra = await seedResidentExperience(prisma, company.id, resident);

    console.log(
        `Seeded ${company.name}: ${BUILDINGS.length} buildings, ${unitCount} units, ` +
            `${residentCount} residents (${stayCount} stays), ${occupiedCount} occupied units, ` +
            `${staffCount} staff (${logins} with portal login), ${CATEGORIES.length + OTHER_CATEGORIES.length} categories, ` +
            `${assetCount} assets, ${workOrderCount + 2 + ppm.workOrders} work orders, ${requestCount} work requests, ` +
            `${ppm.plans + 1} PPM plans, ${stock.vendors} vendors, ${stock.stores} stores, ${stock.parts} parts (${stock.issued} issued on work orders), ` +
            `${visits.appointments} tenant appointments (+${visits.workOrders} work orders)`,
    );
    console.log(`DLP (Step 36): ${dlp.periods} DLP periods (DLP-0001 ending in 50 days, DLP-0002 ended), ${dlp.defects} defects (+${dlp.workOrders} work orders, 1 from the resident's request)`);
    console.log(`Facility Booking (Step 37): ${fac.facilities} facilities, ${fac.bookings} bookings (${fac.mine} of the resident login), 1 closure, 1 blocked unit`);
    console.log(
        `Leasing (Step 38): ${leasing.parties} parties, ${leasing.enquiries} enquiries, ${leasing.offers} offers (${leasing.accepted} accepted), ` +
            `${leasing.leases} tenant leases (one ending in 45 days, one renewed, one terminated, one signed from an offer, one draft), ` +
            `${leasing.agreements} management agreements, leasing data on ${leasing.units} units`,
    );
    console.log(`Rent (Step 39): ${rent.installments} installments, ${rent.payments} payments, ${rent.cheques} cheques, ${rent.deposits} deposits (1 top-up due, 1 settled, 1 booking deposit)`);
    console.log(`Owner billing (Step 40): ${owner.invoices} owner invoices, ${owner.remittances} remittance, ${owner.commissions} commissions, ${owner.blocked} unit(s) blocked for overdue rent`);
    console.log(`Communication (Step 42): ${community.announcements} announcements, ${community.newsletters} newsletters (1 sent to ${community.recipients} residents), ${community.events} events, ${community.answers} answers`);
    console.log(`Resident Services (Step 43): ${services.services} services, ${services.requests} service requests, ${services.ratings} ratings (1 low, waiting for the office), ${services.forms} open move-in / move-out forms`);
    console.log(
        `Resident experience (Step 44): ${extra.tiers} card tiers, ${extra.cards} cards, ${extra.partners} partners with ${extra.offers} offers (${extra.redemptions} uses), ${extra.classes} weekly classes (${extra.seats} seats taken), ` +
            `${extra.documents} assistant documents, ${extra.contacts} WhatsApp conversations (+${extra.requests} work requests) — assistant and WhatsApp use the demo provider`,
    );
    console.log(`Logins: admin@ims.qa / Admin@123 · rajesh.kumar@ims.qa / Tech@1234 · ${resident.email} / Resident@123 (resident, Requester)`);

    // ---------- Super Admin portal ----------
    await seedPlatformUsers();
    const demo = await seedDemoCompany();
    console.log(`Seeded ${DEMO_COMPANY.name} (${DEMO_COMPANY.code}, no Asset & Maintenance): 1 building, ${demo.units} units`);
    console.log(`Platform logins: ${PLATFORM_USERS.map((u) => `${u.email} / ${u.password} (${u.role})`).join(" · ")} · demo admin: ${DEMO_COMPANY.adminEmail} / Admin@123`);

    // ---------- Audit log samples (after the platform users: one row is a support visit) ----------
    const auditRows = await seedAuditLog(company.id);
    console.log(`Seeded ${auditRows} sample audit log rows for ${company.code}`);
}

// ---------- Communication (Step 42) ----------

// Everything relative to today in Doha. Audiences: the whole company, or Pearl Tower (the resident login lives there)
async function seedCommunication(companyId: string, resident: ResidentLogin) {
    const admin = await prisma.user.findFirstOrThrow({ where: { companyId, email: "admin@ims.qa" }, select: { id: true, name: true } });
    const pearl = await prisma.building.findFirstOrThrow({ where: { companyId, code: "BLD-001" }, select: { id: true, name: true } });
    const area = await prisma.unit.findFirst({ where: { companyId, buildingId: pearl.id, category: "AREA", type: "lobby" }, select: { id: true, number: true } });
    const today = dohaToday();
    const day = (n: number) => new Date(`${plusDays(today, n)}T00:00:00.000Z`);
    const by = { createdById: admin.id, createdByName: admin.name };
    const published = (n: number) => ({ publishedAt: atDoha(n, "09:00"), publishedById: admin.id, publishedByName: admin.name });
    const audience = async (where: "all" | "pearl", residentTypes: ResidentType[] = []) =>
        (await prisma.audience.create({ data: { companyId, wholeCompany: where === "all", residentTypes, targets: where === "pearl" ? { create: { companyId, buildingId: pearl.id } } : undefined }, select: { id: true } })).id;

    // ---------- Announcements ----------
    const announcements: Omit<Prisma.AnnouncementUncheckedCreateInput, "companyId" | "audienceId" | "createdByName">[] = [
        { title: "Welcome to your resident portal", body: "Here you find **news**, messages and events of your community.\n\n- Send a work request\n- Book a facility\n- Answer event invitations", pinned: true, startsOn: day(-20), endsOn: null, status: "PUBLISHED", ...published(-20) },
        { title: "Water tank cleaning", body: "The water is **off on that day from 09:00 to 13:00**. Please store some water before.", priority: "IMPORTANT", startsOn: day(-1), endsOn: day(4), status: "PUBLISHED", ...published(-1) },
        { title: "New parking rules", body: "From next month every unit gets **one** visitor permit.", startsOn: day(6), endsOn: day(40), status: "PUBLISHED", ...published(0) },
        { title: "Lobby painting finished", body: "Thank you for your patience.", startsOn: day(-30), endsOn: day(-10), status: "PUBLISHED", ...published(-30) },
        { title: "Summer pool hours", body: "The pool is open until 23:00 during summer.", startsOn: day(-120), endsOn: null, status: "ARCHIVED", ...published(-120), archivedAt: atDoha(-60, "10:00"), archivedById: admin.id, archivedByName: admin.name },
        { title: "Fire drill", body: "Date to be confirmed with the Civil Defence.", startsOn: day(14), endsOn: day(15), status: "DRAFT" },
    ];
    for (const [i, a] of announcements.entries()) {
        const row = await prisma.announcement.create({ data: { ...a, ...by, companyId, audienceId: await audience(i === 1 || i === 3 ? "pearl" : "all") }, select: { id: true } });
        // The resident login read the old one
        if (i === 3) await prisma.announcementRead.create({ data: { companyId, announcementId: row.id, residentId: resident.id, readAt: atDoha(-28, "19:00") } });
    }

    // ---------- Newsletters: a sent memo (stored recipients, email was off) and a draft ----------
    const memo = await prisma.newsletter.create({
        data: { companyId, audienceId: await audience("pearl"), kind: "MEMO", title: "Garbage collection times", body: "Please use the garbage room on your floor:\n\n- Weekdays **before 20:00**\n- Friday before 18:00", status: "SENT", sentAt: atDoha(-3, "11:00"), sentById: admin.id, sentByName: admin.name, ...by },
        select: { id: true },
    });
    const stays = await prisma.residentStay.findMany({ where: { companyId, buildingId: pearl.id, movedOutOn: null, residentId: { not: null } }, select: { residentId: true, unit: { select: { number: true } }, resident: { select: { name: true, type: true, email: true } } } });
    await prisma.newsletterRecipient.createMany({
        data: stays.map((s) => ({
            companyId, newsletterId: memo.id, residentId: s.residentId, residentName: s.resident!.name, residentType: s.resident!.type, buildingName: pearl.name, unitNumber: s.unit.number,
            emailResult: s.resident!.email ? ("EMAIL_OFF" as const) : ("NO_EMAIL" as const), createdAt: atDoha(-3, "11:00"),
        })),
    });
    await prisma.newsletter.create({ data: { companyId, audienceId: await audience("all", ["owner", "master_tenant"]), title: "Community newsletter", body: "**This month**\n\n- National Day in the garden\n- New gym equipment", ...by } });

    // ---------- Events ----------
    const place = area ? { placeUnitId: area.id, placeText: `Lobby (${area.number}), ${pearl.name}` } : { placeText: `Lobby, ${pearl.name}` };
    const event = async (where: "all" | "pearl", e: Omit<Prisma.CommunityEventUncheckedCreateInput, "companyId" | "audienceId" | "createdByName">) =>
        prisma.communityEvent.create({ data: { ...e, ...by, companyId, audienceId: await audience(where) }, select: { id: true } });
    const dinner = await event("pearl", { title: "Residents' dinner", description: "Meet your neighbours. **Families are welcome.**", ...place, startsAt: atDoha(9, "18:00"), endsAt: atDoha(9, "21:00"), rsvpEnabled: true, rsvpDeadline: atDoha(7, "20:00"), capacity: 40, status: "PUBLISHED", ...published(-2) });
    await event("all", { title: "Community clean-up day", description: "We start at the main gate. Gloves and bags are there.", placeText: "Main gate", startsAt: atDoha(16, "08:00"), endsAt: atDoha(16, "11:00"), status: "PUBLISHED", ...published(-1) });
    const cancelled = await event("pearl", { title: "Open-air cinema", description: "A family film under the stars.", placeText: "Roof garden, Pearl Tower", startsAt: atDoha(5, "19:00"), endsAt: atDoha(5, "22:00"), rsvpEnabled: true, capacity: 60, status: "CANCELLED", ...published(-8), cancelledAt: atDoha(-1, "12:00"), cancelledById: admin.id, cancelledByName: admin.name, cancelReason: "Strong wind is expected" });
    await event("all", { title: "First aid course", description: "With a certified trainer.", placeText: "To be confirmed", startsAt: atDoha(30, "17:00"), endsAt: atDoha(30, "20:00"), rsvpEnabled: true, capacity: 15 });

    // Answers of the neighbours; the resident login was going to the cancelled one and hasn't answered the dinner yet
    const neighbours = stays.filter((s) => s.residentId !== resident.id).slice(0, 6);
    const mine = stays.find((s) => s.residentId === resident.id)!;
    const answers = [
        ...neighbours.map((s, i) => ({ eventId: dinner.id, s, answer: i === 5 ? ("NOT_GOING" as const) : ("GOING" as const), guests: i === 5 ? 0 : i % 3 })),
        { eventId: cancelled.id, s: mine, answer: "GOING" as const, guests: 2 },
    ];
    await prisma.eventRsvp.createMany({ data: answers.map(({ s, ...a }) => ({ ...a, companyId, residentId: s.residentId!, buildingName: pearl.name, unitNumber: s.unit.number })) });

    return { announcements: announcements.length, newsletters: 2, recipients: stays.length, events: 4, answers: answers.length };
}

// ---------- Resident Services + ratings (Step 43) ----------

async function seedServices(companyId: string, resident: ResidentLogin) {
    const admin = await prisma.user.findFirstOrThrow({ where: { companyId, email: "admin@ims.qa" }, select: { id: true, name: true } });
    const pearl = await prisma.building.findFirstOrThrow({ where: { companyId, code: "BLD-001" }, select: { id: true } });
    const rajesh = await prisma.staff.findFirstOrThrow({ where: { companyId, user: { is: { email: "rajesh.kumar@ims.qa" } } }, select: { id: true, name: true } });
    const vendor = await prisma.vendor.findFirstOrThrow({ where: { companyId, status: "ACTIVE" }, orderBy: { vendorCode: "asc" }, select: { id: true, name: true } });
    const all = ["owner", "member", "master_tenant", "tenant_member"] as ResidentType[];
    const today = dohaToday();

    // ---------- Catalogue ----------
    const specs: Omit<Prisma.ServiceUncheckedCreateInput, "companyId" | "code">[] = [
        { name: "Home cleaning", nameAr: "تنظيف المنزل", category: "CLEANING", description: "Two cleaners with their own materials.", price: 150, durationMinutes: 120, openingHours: week("08:00", "18:00"), capacity: 2, minNoticeHours: 12, maxAdvanceDays: 30, cancelCutoffHours: 12, allowedTypes: all, requiresApproval: true },
        { name: "Car wash", nameAr: "غسيل السيارة", category: "CAR_WASH", description: "Outside and inside, at your parking spot.", price: 35, durationMinutes: 30, openingHours: week("07:00", "20:00"), capacity: 1, minNoticeHours: 1, maxAdvanceDays: 14, cancelCutoffHours: 2, allowedTypes: all, requiresApproval: false },
        { name: "Bulky waste pick-up", category: "OTHER", description: "Furniture and large boxes, free of charge.", price: null, durationMinutes: 60, openingHours: week("09:00", "15:00"), capacity: 3, minNoticeHours: 24, maxAdvanceDays: 30, cancelCutoffHours: 24, allowedTypes: all, requiresApproval: false },
        { name: "Curtain cleaning", category: "CLEANING", price: 80, durationMinutes: 60, openingHours: week("09:00", "17:00"), capacity: 1, minNoticeHours: 24, maxAdvanceDays: 30, cancelCutoffHours: 24, allowedTypes: all, requiresApproval: true, status: "INACTIVE" },
    ];
    const services = [];
    for (const [i, s] of specs.entries()) services.push(await prisma.service.create({ data: { ...s, companyId, code: `SVC-${String(i + 1).padStart(4, "0")}`, createdById: admin.id } }));
    const [cleaning, carWash, waste] = services;

    // ---------- Requests: [service, who, day, start, status, assignee, options] ----------
    const neighbours = await prisma.residentStay.findMany({ where: { companyId, buildingId: pearl.id, movedOutOn: null, residentId: { not: resident.id }, resident: { is: { status: "ACTIVE" } } }, orderBy: { residentName: "asc" }, take: 3, select: { residentId: true, residentName: true, unitId: true } });
    const me = { residentId: resident.id, residentName: resident.name, unitId: resident.unitId };
    const car = { carPlate: "245 871", parkingSpot: "B1-14" };
    type Assignee = "rajesh" | "vendor" | null;
    const rows: [(typeof services)[number], typeof me, number, string, Prisma.ServiceRequestCreateInput["status"], Assignee, object?][] = [
        [cleaning, me, -3, "10:00", "DONE", "vendor", { doneNotes: "Kitchen and both bathrooms done" }],
        [carWash, { ...neighbours[0], residentId: neighbours[0].residentId! }, -5, "08:00", "DONE", "rajesh", { ...car, charged: true, chargedAt: atDoha(-4, "09:00"), chargedByName: admin.name }],
        [cleaning, { ...neighbours[1], residentId: neighbours[1].residentId! }, -6, "14:00", "DONE", "vendor"],
        [carWash, me, 0, "19:00", "SCHEDULED", "rajesh", car],
        [waste, { ...neighbours[2], residentId: neighbours[2].residentId! }, 2, "09:00", "APPROVED", null],
        [cleaning, me, 4, "10:00", "REQUESTED", null, { notes: "We have a cat" }],
        [cleaning, { ...neighbours[0], residentId: neighbours[0].residentId! }, 4, "10:00", "REQUESTED", null],
        [waste, { ...neighbours[1], residentId: neighbours[1].residentId! }, -8, "10:00", "CANCELLED", null, { reason: "Cancelled by the resident" }],
    ];
    const made: ServiceRequest[] = [];
    for (const [i, [s, who, n, start, status, assignee, more]] of rows.entries()) {
        const startsAt = atDoha(n, start);
        const endsAt = new Date(startsAt.getTime() + s.durationMinutes * 60_000);
        const done = status === "DONE";
        const r = await prisma.serviceRequest.create({
            data: {
                companyId, code: `SRV-${String(i + 1).padStart(6, "0")}`, serviceId: s.id, serviceName: s.name, buildingId: pearl.id, ...who, startsAt, endsAt,
                day: new Date(`${plusDays(today, n)}T00:00:00.000Z`), status: status!, price: s.price, source: "RESIDENT", createdByName: who.residentName, createdAt: atDoha(Math.min(n - 2, -1), "12:00"),
                ...(assignee === "rajesh" ? { staffId: rajesh.id, assigneeName: rajesh.name } : assignee === "vendor" ? { vendorId: vendor.id, assigneeName: vendor.name } : {}),
                ...(done ? { startedAt: startsAt, completedAt: endsAt } : {}),
                ...(done || status === "CANCELLED" ? { closedAt: endsAt } : {}),
                ...more,
            },
        });
        const event = (type: "CREATED" | "APPROVED" | "ASSIGNED" | "STARTED" | "DONE" | "CANCELLED", at: Date, note: string | null = null) =>
            prisma.serviceRequestEvent.create({ data: { companyId, requestId: r.id, type, note, at, actorType: type === "CREATED" || type === "CANCELLED" ? "RESIDENT" : "OFFICE", actorName: type === "CREATED" || type === "CANCELLED" ? who.residentName : admin.name } });
        await event("CREATED", r.createdAt, status === "REQUESTED" ? "Waiting for approval" : null);
        if (r.assigneeName) await event("ASSIGNED", new Date(r.createdAt.getTime() + 3_600_000), r.assigneeName);
        if (done) await event("STARTED", startsAt);
        if (done) await event("DONE", endsAt);
        if (status === "CANCELLED") await event("CANCELLED", new Date(r.createdAt.getTime() + 3_600_000));
        made.push(r);
    }

    // ---------- Ratings: a good and a low one of service requests, and one of a finished work order (when there is one) ----------
    const rate = (r: (typeof made)[number], stars: number, comment: string | null, at: Date) =>
        prisma.rating.create({
            data: {
                companyId, sourceType: "SERVICE_REQUEST", sourceId: r.id, sourceCode: r.code, sourceTitle: r.serviceName, sourceDoneAt: r.completedAt!, buildingId: r.buildingId, unitId: r.unitId, residentId: r.residentId, residentName: r.residentName, stars, comment,
                vendorId: r.vendorId, vendorName: r.vendorId ? r.assigneeName : null, categoryName: r.serviceId === carWash.id ? "Car wash" : "Cleaning", serviceId: r.serviceId, serviceName: r.serviceName, createdAt: at,
                staff: r.staffId ? { create: { companyId, staffId: r.staffId, staffName: r.assigneeName! } } : undefined,
            },
        });
    await rate(made[1], 5, "Very clean, thank you", atDoha(-4, "18:00"));
    await rate(made[2], 2, "They came one hour late and left early", atDoha(-5, "18:00"));
    let ratings = 2;
    const wo = await prisma.workOrder.findFirst({
        where: { companyId, completedAt: { not: null }, request: { is: { requesterResidentId: { not: null } } } },
        include: { assignees: { select: { id: true, name: true } }, category: { select: { id: true, name: true } }, vendor: { select: { id: true, name: true } }, request: { select: { requesterResidentId: true, requesterName: true } } },
    });
    if (wo) {
        await prisma.rating.create({
            data: {
                companyId, sourceType: "WORK_ORDER", sourceId: wo.id, sourceCode: wo.woNumber, sourceTitle: wo.title, sourceDoneAt: wo.completedAt!, buildingId: wo.buildingId, unitId: wo.unitId, residentId: wo.request!.requesterResidentId, residentName: wo.request!.requesterName, stars: 4,
                categoryId: wo.category?.id, categoryName: wo.category?.name, vendorId: wo.vendor?.id, vendorName: wo.vendor?.name, createdAt: new Date(wo.completedAt!.getTime() + 3_600_000),
                staff: { create: wo.assignees.map((s) => ({ companyId, staffId: s.id, staffName: s.name })) },
            },
        });
        ratings++;
    }

    // ---------- Forms: a move-in ready to sign (LSE-000001) and a move-out still to fill in (LSE-000006, moved out) ----------
    const { rooms, keys } = SETTINGS.inspections.defaults;
    const form = async (code: string, leaseCode: string, kind: "MOVE_IN" | "MOVE_OUT", filled: boolean) => {
        const lease = await prisma.contract.findFirstOrThrow({ where: { companyId, code: leaseCode }, select: { residentId: true } });
        const stay = await prisma.residentStay.findFirstOrThrow({ where: { residentId: lease.residentId }, orderBy: { movedInOn: "desc" } });
        const f = await prisma.inspection.create({ data: { companyId, code, kind, stayId: stay.id, buildingId: stay.buildingId, unitId: stay.unitId, residentId: stay.residentId, residentName: stay.residentName, createdByName: "System", inspectedOn: filled ? new Date(`${today}T00:00:00.000Z`) : null } });
        const own = { companyId, inspectionId: f.id };
        await prisma.inspectionItem.createMany({ data: rooms.flatMap((r) => r.items.map((name) => ({ room: r.name, name }))).map((i, sortOrder) => ({ ...own, ...i, sortOrder, condition: filled ? ("GOOD" as const) : null })) });
        await prisma.inspectionKey.createMany({ data: keys.map((name, sortOrder) => ({ ...own, name, sortOrder, count: filled ? 2 : null })) });
        await prisma.inspectionMeter.createMany({ data: [{ ...own, type: "ELECTRICITY", meterNumber: "E-20417", reading: filled ? 10250.5 : null }, { ...own, type: "WATER", meterNumber: "W-8821", reading: filled ? 342.25 : null }] });
    };
    await form("INS-000001", "LSE-000001", "MOVE_IN", true);
    await form("INS-000002", "LSE-000006", "MOVE_OUT", false);

    return { services: services.length, requests: made.length, ratings, forms: 2 };
}

// ---------- Audit log (Step 27) ----------

// ~15 sample rows over the last 7 days, written like AuditService.log() writes them (redacted, readable codes).
// The company delete at the top of main() removes them again (AuditLog → Company is Cascade).
async function seedAuditLog(companyId: string) {
    const [adminUser, techUser, ownerUser, building, workOrder, part, store, settings] = await Promise.all([
        prisma.user.findFirstOrThrow({ where: { companyId, email: "admin@ims.qa" }, select: { id: true, name: true, email: true } }),
        prisma.user.findFirstOrThrow({ where: { companyId, email: "rajesh.kumar@ims.qa" }, select: { id: true, name: true, email: true } }),
        prisma.user.findFirstOrThrow({ where: { email: "platform@iprotek.qa" }, select: { id: true, name: true } }),
        prisma.building.findFirstOrThrow({ where: { companyId }, orderBy: { code: "asc" }, select: { id: true, code: true, name: true } }),
        prisma.workOrder.findFirstOrThrow({ where: { companyId, status: "IN_PROGRESS", ppmPlanId: null }, orderBy: { woNumber: "asc" }, select: { id: true, woNumber: true, title: true } }),
        prisma.part.findFirstOrThrow({ where: { companyId }, orderBy: { partCode: "asc" }, select: { id: true, partCode: true, name: true } }),
        prisma.store.findFirstOrThrow({ where: { companyId }, orderBy: { name: "asc" }, select: { name: true } }),
        prisma.companySetting.findFirst({ where: { companyId, key: "work-orders" }, select: { id: true } }),
    ]);

    // A finished support visit of the Platform Owner (FULL, with a reason)
    const visitStart = daysAgo(2, 10);
    const visit = await prisma.supportSession.create({
        data: {
            companyId,
            platformUserId: ownerUser.id,
            userName: ownerUser.name,
            mode: "FULL",
            reason: "Ticket 1042: building name typo reported by IMS",
            startedAt: visitStart,
            expiresAt: new Date(visitStart.getTime() + 60 * 60 * 1000),
            endedAt: new Date(visitStart.getTime() + 12 * 60 * 1000),
        },
        select: { id: true },
    });

    const admin = { actorType: "ADMIN" as const, actorId: adminUser.id, actorName: adminUser.name, ip: "10.0.0.21" };
    const tech = { actorType: "STAFF" as const, actorId: techUser.id, actorName: techUser.name, ip: "10.0.0.47" };
    const support = { actorType: "SUPPORT" as const, actorId: ownerUser.id, actorName: `${ownerUser.name} (iProtek support)`, supportSessionId: visit.id, ip: "10.0.0.99" };

    const rows: Omit<Prisma.AuditLogCreateManyInput, "companyId">[] = [
        { ...admin, action: "LOGIN", entityType: "user", entityId: adminUser.id, entityCode: adminUser.email, summary: `${adminUser.name} logged in`, createdAt: daysAgo(6, 8) },
        {
            ...admin, action: "UPDATE", entityType: "building", entityId: building.id, entityCode: building.code, summary: `Edited building ${building.name}`,
            changes: { street: { from: "Al Sadd St", to: "Al Sadd Street" }, buildingNo: { from: "12", to: "14" } }, createdAt: daysAgo(6, 9),
        },
        {
            ...admin, action: "UPDATE", entityType: "setting", entityId: settings?.id ?? null, entityCode: "work-orders", summary: "Changed work-orders settings",
            changes: { autoAssignCreator: { from: false, to: true } }, createdAt: daysAgo(5, 11),
        },
        { ...tech, action: "LOGIN", entityType: "user", entityId: techUser.id, entityCode: techUser.email, summary: `${techUser.name} logged in`, createdAt: daysAgo(4, 7) },
        {
            ...tech, action: "STATUS_CHANGE", entityType: "work-order", entityId: workOrder.id, entityCode: workOrder.woNumber,
            summary: `${workOrder.woNumber}: Open → In Progress — Started on site`, changes: { status: { from: "OPEN", to: "IN_PROGRESS" } }, createdAt: daysAgo(4, 8),
        },
        {
            ...admin, action: "ASSIGN", entityType: "work-order", entityId: workOrder.id, entityCode: workOrder.woNumber,
            summary: `${workOrder.woNumber}: Added ${techUser.name}`, changes: { assignees: { from: [], to: [techUser.name] } }, createdAt: daysAgo(4, 9),
        },
        {
            ...admin, action: "STOCK_MOVEMENT", entityType: "part", entityId: part.id, entityCode: part.partCode,
            summary: `Received 20 pcs of ${part.partCode} ${part.name} into ${store.name} — INV-2291`,
            changes: { [`Stock in ${store.name}`]: { from: 5, to: 25 } }, createdAt: daysAgo(3, 10),
        },
        { ...admin, action: "IMPORT", entityType: "import", entityCode: "staff-import.xlsx", summary: `Imported 3 staff row(s) from "staff-import.xlsx"`, createdAt: daysAgo(3, 14) },
        { ...support, action: "SUPPORT_VISIT", entityType: "support-visit", entityId: visit.id, summary: "iProtek support entered the company (full access) — Ticket 1042: building name typo reported by IMS", createdAt: visitStart },
        {
            ...support, action: "UPDATE", entityType: "building", entityId: building.id, entityCode: building.code, summary: `Edited building ${building.name}`,
            changes: { name: { from: `${building.name} Towr`, to: building.name } }, createdAt: new Date(visitStart.getTime() + 5 * 60 * 1000),
        },
        { ...support, action: "SUPPORT_VISIT", entityType: "support-visit", entityId: visit.id, summary: "iProtek support left the company", createdAt: new Date(visitStart.getTime() + 12 * 60 * 1000) },
        { ...admin, action: "LOGIN", entityType: "user", entityId: adminUser.id, entityCode: adminUser.email, summary: `${adminUser.name} logged in`, createdAt: daysAgo(1, 8) },
        {
            ...admin, action: "UPDATE", entityType: "work-order", entityId: workOrder.id, entityCode: workOrder.woNumber, summary: `Edited work order ${workOrder.woNumber}`,
            changes: { priority: { from: "MEDIUM", to: "HIGH" } }, createdAt: daysAgo(1, 9),
        },
        { ...admin, action: "EXPORT", entityType: "audit-log", summary: "Exported 12 audit log row(s) to Excel", createdAt: daysAgo(1, 16) },
        { ...tech, action: "LOGIN", entityType: "user", entityId: techUser.id, entityCode: techUser.email, summary: `${techUser.name} logged in`, createdAt: daysAgo(0, 7) },
    ];
    await prisma.auditLog.createMany({ data: rows.map((r) => ({ ...r, companyId })) });
    return rows.length;
}

// A time "n days ago at hh:00" (server time; sample data only)
function daysAgo(n: number, hour: number) {
    const d = new Date();
    d.setDate(d.getDate() - n);
    d.setHours(hour, 0, 0, 0);
    return d;
}

// ---------- Super Admin portal: platform logins + demo company ----------

// iProtek staff (companyId null): Platform Owner (everything) and Platform Support (view + read-only visits)
const PLATFORM_USERS = [
    { email: "platform@iprotek.qa", name: "iProtek Platform Owner", password: "Platform@123", role: "OWNER" as const },
    { email: "support@iprotek.qa", name: "iProtek Support", password: "Support@123", role: "SUPPORT" as const },
];

async function seedPlatformUsers() {
    for (const u of PLATFORM_USERS) {
        await prisma.user.create({
            data: { email: u.email, name: u.name, jobTitle: "iProtek", platformRole: u.role, passwordHash: await hash(u.password, 10) },
        });
    }
}

// Second company WITHOUT the maintenance module: proves isolation (IMS never sees it) and module hiding
const DEMO_COMPANY = { code: "TNT-0002", name: "Demo Facilities W.L.L.", adminEmail: "admin@demo.qa" };

async function seedDemoCompany() {
    const company = await prisma.company.create({
        data: { code: DEMO_COMPANY.code, name: DEMO_COMPANY.name, contactName: "Demo Admin", contactEmail: DEMO_COMPANY.adminEmail, phone: "+974 44009900", city: "Doha", zone: "40" },
    });
    // Same default roles as every company; the admin gets Full Access (no CompanyModule row → core only)
    const fullAccess = await createDefaultRoles(prisma, company.id);
    await prisma.user.create({
        data: {
            companyId: company.id,
            roleId: fullAccess.id,
            email: DEMO_COMPANY.adminEmail,
            name: "Demo Admin",
            jobTitle: "Company Administrator",
            passwordHash: await hash("Admin@123", 10),
        },
    });

    // One building: Ground (lobby) + 2 floors of 4 apartments (same numbering style as IMS)
    const building = await prisma.building.create({
        data: { companyId: company.id, code: "BLD-001", name: "Demo Tower", type: "residential", city: "Doha", zone: "40", street: "Al Waab St", buildingNo: "5" },
    });
    let units = 0;
    for (const lv of [
        { code: "G", name: "Ground Floor", sortOrder: 0 },
        { code: "01", name: "Level 1", sortOrder: 1 },
        { code: "02", name: "Level 2", sortOrder: 2 },
    ]) {
        const level = await prisma.level.create({ data: { companyId: company.id, buildingId: building.id, ...lv } });
        const rows =
            lv.code === "G"
                ? [{ number: "A-G01", category: "AREA" as const, type: "lobby" }]
                : Array.from({ length: 4 }, (_, i) => ({ number: `U-${lv.code}${pad2(i + 1)}`, category: "UNIT" as const, type: "apartment" }));
        await prisma.unit.createMany({ data: rows.map((u) => ({ companyId: company.id, buildingId: building.id, levelId: level.id, ...u })) });
        units += rows.length;
    }
    return { units };
}

// ---------- Residents ----------

// Names used to build residents (mix of local and expat names)
const FIRST = ["Abdullah", "Maryam", "Omar", "Noora", "Hamad", "Aisha", "Yousef", "Sara", "Ali", "Latifa", "John", "Priya", "Ahmed", "Hessa", "David", "Reem"];
const LAST = ["Al-Marri", "Al-Sulaiti", "Al-Kuwari", "Al-Mohannadi", "Al-Naimi", "Haddad", "Smith", "Nair", "Al-Hajri", "Khan"];

// Day n after 2025-01-01 as a date (for move-in and lease dates)
const dayAfter = (n: number) => new Date(Date.UTC(2025, 0, 1 + n));

// Builds one resident (fixed patterns → same data on every run)
function makeResident(n: number, unit: { id: string; buildingId: string }, type: ResidentType, status: RecordStatus, companyId: string) {
    const first = FIRST[n % FIRST.length];
    const last = LAST[(n * 7) % LAST.length];
    const isTenant = type === "master_tenant" || type === "tenant_member";
    const start = (n * 37) % 600; // lease / move-in somewhere in 2025–2026

    return {
        companyId,
        buildingId: unit.buildingId,
        unitId: unit.id,
        type,
        status,
        name: `${first} ${last}`,
        // number in the email keeps it unique per company
        email: `${first}.${last}${n}`.toLowerCase().replace(/[^a-z0-9.]/g, "") + "@mail.qa",
        // Qatar mobile: +974 then 8 digits starting with 3, 5, 6 or 7
        phone: `+974 ${[3, 5, 6, 7][n % 4]}${String(1_000_000 + ((n * 7919) % 8_999_999)).padStart(7, "0")}`,
        // About a third have a QID (11 digits, starts with 2 or 3)
        idType: n % 3 === 0 ? "QID" : null,
        idNumber: n % 3 === 0 ? `${2 + (n % 2)}${String(8_400_000_000 + n * 104_729).slice(-10)}` : null,
        tags: n % 9 === 0 ? ["VIP"] : [],
        appMember: n % 4 !== 3, // most residents use the app
        moveInDate: dayAfter(start),
        leaseStart: isTenant ? dayAfter(start) : null,
        leaseEnd: isTenant ? dayAfter(start + 365) : null,
    } satisfies Prisma.ResidentCreateManyInput;
}

// Residents for about half of the occupied apartments / offices, following the API rules:
// one primary (Owner or Master Tenant) per unit; members only under a current primary.
async function seedResidents(companyId: string) {
    const occupied = await prisma.unit.findMany({
        where: { companyId, category: "UNIT", occupied: true },
        orderBy: [{ building: { code: "asc" } }, { number: "asc" }],
        select: { id: true, buildingId: true },
    });

    const rows: Prisma.ResidentCreateManyInput[] = [];
    let n = 0; // running person number (names, phones, emails)

    // Every other occupied unit gets residents
    occupied.forEach((unit, i) => {
        if (i % 2 !== 0) return;
        const k = i / 2; // unit counter

        // Primary: owners and master tenants alternate; some pending (invited) or inactive (moved out)
        const primary: ResidentType = k % 2 === 0 ? "owner" : "master_tenant";
        const status: RecordStatus = k % 15 === 14 ? "INACTIVE" : k % 10 === 9 ? "PENDING" : "ACTIVE";
        rows.push(makeResident(n++, unit, primary, status, companyId));

        // Members only when the primary is current (ACTIVE / PENDING): 1 on every 3rd unit, 2 on every 6th
        if (status === "INACTIVE") return;
        const memberType: ResidentType = primary === "owner" ? "member" : "tenant_member";
        const members = k % 6 === 0 ? 2 : k % 3 === 0 ? 1 : 0;
        for (let m = 0; m < members; m++) {
            rows.push(makeResident(n++, unit, memberType, k % 5 === 0 && m === 1 ? "INACTIVE" : "ACTIVE", companyId));
        }
    });

    const created = await prisma.resident.createManyAndReturn({
        data: rows,
        select: { id: true, name: true, type: true, status: true, unitId: true, buildingId: true, moveInDate: true },
    });
    const stays = await seedStays(companyId, created);
    return { residents: rows.length, stays };
}

// Resident stays = the move-in / move-out history of the units (what ResidentsService writes in the app):
// - every resident: a stay from their move-in date; moved-out (INACTIVE) residents leave 2–6 months later (never after today)
// - every 4th lived-in unit: a former occupant who left a month before the current one came (record deleted → name only)
// - 3 current residents: an earlier stay in another unit of the same building (moved within the building)
async function seedStays(
    companyId: string,
    residents: { id: string; name: string; type: ResidentType; status: RecordStatus; unitId: string; buildingId: string; moveInDate: Date | null }[],
) {
    const todayUtc = new Date(`${new Date().toISOString().slice(0, 10)}T00:00:00.000Z`);
    const shift = (d: Date, days: number) => new Date(d.getTime() + days * 86_400_000);
    const notAfterToday = (d: Date) => (d > todayUtc ? todayUtc : d);
    const stays: Prisma.ResidentStayCreateManyInput[] = [];

    // ---------- One stay per resident ----------
    residents.forEach((r, i) => {
        const movedIn = r.moveInDate ?? todayUtc;
        const movedOut = r.status === "INACTIVE" ? notAfterToday(shift(movedIn, 60 + (i % 5) * 30)) : null;
        stays.push({ companyId, residentId: r.id, residentName: r.name, type: r.type, buildingId: r.buildingId, unitId: r.unitId, movedInOn: movedIn, movedOutOn: movedOut });
    });

    // ---------- Former occupants (their records were deleted: no residentId) ----------
    const primaries = residents.filter((r) => r.type === "owner" || r.type === "master_tenant");
    primaries.forEach((r, i) => {
        if (i % 4 !== 1) return;
        const movedIn = r.moveInDate ?? todayUtc;
        stays.push({
            companyId,
            residentId: null,
            residentName: `${FIRST[(i + 5) % FIRST.length]} ${LAST[(i + 3) % LAST.length]}`,
            type: r.type,
            buildingId: r.buildingId,
            unitId: r.unitId,
            movedInOn: shift(movedIn, -700),
            movedOutOn: shift(movedIn, -30),
        });
    });

    // ---------- Moved within the building: an earlier stay in a unit nobody lives in now ----------
    const lived = new Set(residents.map((r) => r.unitId));
    const movers = residents.filter((r) => r.status === "ACTIVE" && r.type === "owner").slice(0, 3);
    for (const r of movers) {
        const other = await prisma.unit.findFirst({
            where: { companyId, buildingId: r.buildingId, category: "UNIT", id: { notIn: [...lived] } },
            orderBy: { number: "asc" },
            select: { id: true },
        });
        if (!other) continue;
        lived.add(other.id); // each mover gets a different old unit
        const movedIn = r.moveInDate ?? todayUtc;
        stays.push({ companyId, residentId: r.id, residentName: r.name, type: r.type, buildingId: r.buildingId, unitId: other.id, movedInOn: shift(movedIn, -400), movedOutOn: movedIn });
    }

    await prisma.residentStay.createMany({ data: stays });
    return stays.length;
}

// Makes unit.occupied match the residents: occupied = at least one ACTIVE resident
async function refreshAllOccupancy(companyId: string) {
    await prisma.unit.updateMany({ where: { companyId }, data: { occupied: false } });
    const result = await prisma.unit.updateMany({
        where: { companyId, residents: { some: { status: "ACTIVE" } } },
        data: { occupied: true },
    });
    return result.count;
}

// ---------- Staff (core) ----------

// Staff members: skills + the buildings they work in (index into BUILDINGS)
const STAFF: { name: string; jobTitle: string; department: string; skills: string[]; buildings: number[]; qid?: boolean; inactive?: boolean }[] = [
    { name: "Rajesh Kumar", jobTitle: "HVAC Technician", department: "Maintenance", skills: ["HVAC", "Electrical"], buildings: [0, 1], qid: true },
    { name: "Mohammed Rafiq", jobTitle: "Electrician", department: "Maintenance", skills: ["Electrical", "General"], buildings: [0, 2] },
    { name: "Suresh Pillai", jobTitle: "Plumber", department: "Maintenance", skills: ["Plumbing"], buildings: [1, 3], qid: true },
    { name: "Ahmed Saeed", jobTitle: "Maintenance Supervisor", department: "Maintenance", skills: ["General", "HVAC", "Plumbing"], buildings: [0, 1, 2, 3] },
    { name: "Joseph Mathew", jobTitle: "Fire Safety Officer", department: "Security", skills: ["Fire Safety"], buildings: [0, 1, 2] },
    { name: "Khalid Hassan", jobTitle: "Lift Technician", department: "Maintenance", skills: ["Elevator", "Electrical"], buildings: [1, 3], qid: true },
    { name: "Ramon Santos", jobTitle: "Carpenter", department: "Maintenance", skills: ["Carpentry", "Painting"], buildings: [2, 3] },
    { name: "Bikash Thapa", jobTitle: "Cleaner", department: "Cleaning", skills: ["Cleaning"], buildings: [0] },
    { name: "Grace Mensah", jobTitle: "Cleaning Supervisor", department: "Cleaning", skills: ["Cleaning", "General"], buildings: [0, 1, 2, 3], qid: true },
    { name: "Imran Ali", jobTitle: "Security Guard", department: "Security", skills: ["Fire Safety", "General"], buildings: [3], inactive: true },
];

async function seedStaff(companyId: string) {
    const buildings = await prisma.building.findMany({ where: { companyId }, orderBy: { code: "asc" }, select: { id: true } });

    // One by one: the building links (many-to-many) need nested "connect"
    for (const [i, s] of STAFF.entries()) {
        await prisma.staff.create({
            data: {
                companyId,
                employeeId: `EMP-${String(i + 1).padStart(4, "0")}`,
                name: s.name,
                jobTitle: s.jobTitle,
                department: s.department,
                phone: `+974 ${[3, 5, 6, 7][i % 4]}${String(2_100_000 + i * 104_729).slice(-7)}`,
                email: s.name.toLowerCase().replace(" ", ".") + "@ims.qa",
                idType: s.qid ? "QID" : null,
                idNumber: s.qid ? `2${String(8_560_000_000 + i * 7_919).slice(-10)}` : null,
                skills: s.skills,
                status: s.inactive ? "INACTIVE" : "ACTIVE",
                buildings: { connect: s.buildings.map((b) => ({ id: buildings[b].id })) },
            },
        });
    }
    return STAFF.length;
}

// ---------- Categories (4 types) + assets (Maintenance module) ----------

// Asset categories (type ASSET), with codes used by the asset list below
const CATEGORIES = [
    { code: "HVAC", name: "HVAC", color: "teal", description: "Air conditioning, chillers, ventilation" },
    { code: "ELEC", name: "Electrical", color: "warning", description: "Distribution boards, lighting, cabling" },
    { code: "PLMB", name: "Plumbing", color: "primary", description: "Pipes, valves, water heaters" },
    { code: "FIRE", name: "Fire Safety", color: "danger", description: "Fire alarm panels, sprinklers, extinguishers" },
    { code: "ELEV", name: "Elevator", color: "indigo", description: "Passenger and service lifts" },
    { code: "GEN", name: "Generator", color: "purple", description: "Standby diesel generators" },
    { code: "CCTV", name: "CCTV & Access", color: "indigo", description: "Cameras, recorders, access control" },
    { code: "PUMP", name: "Pumps", color: "primary", description: "Booster, transfer and sump pumps" },
    { code: "FURN", name: "Furniture & Fixtures", color: "success", description: "Furniture, gym equipment, fixtures" },
    { code: "IT", name: "IT & Network", color: "teal", description: "Switches, Wi-Fi, servers" },
];

// One asset per building: where it goes (level code + optional unit number) and its details
type AssetSeed = {
    name: string;
    category: string;
    level: string;
    unit?: string;
    brand: string;
    model: string;
    cost: number;
    criticality: AssetCriticality;
    only?: number[]; // only in these buildings (index into BUILDINGS)
};

const ASSETS: AssetSeed[] = [
    { name: "Passenger Elevator 1", category: "ELEV", level: "G", brand: "KONE", model: "MonoSpace 500", cost: 285000, criticality: "HIGH" },
    { name: "Passenger Elevator 2", category: "ELEV", level: "G", brand: "Schindler", model: "3300", cost: 260000, criticality: "HIGH" },
    { name: "Standby Generator", category: "GEN", level: "G", unit: "A-G03", brand: "Caterpillar", model: "C15 500 kVA", cost: 410000, criticality: "CRITICAL" },
    { name: "Fire Alarm Control Panel", category: "FIRE", level: "G", unit: "A-G01", brand: "Honeywell", model: "Notifier NFS2-3030", cost: 48000, criticality: "CRITICAL" },
    { name: "Domestic Water Booster Pump", category: "PUMP", level: "G", unit: "A-G03", brand: "Grundfos", model: "Hydro MPC-E", cost: 36500, criticality: "HIGH" },
    { name: "Sump Pump", category: "PUMP", level: "B1", brand: "Wilo", model: "Drain TS 40", cost: 6800, criticality: "MEDIUM" },
    { name: "CCTV Network Video Recorder", category: "CCTV", level: "G", unit: "A-G01", brand: "Hikvision", model: "DS-9664NI-M8", cost: 14200, criticality: "MEDIUM" },
    { name: "Main LV Distribution Board", category: "ELEC", level: "B1", brand: "Schneider", model: "Prisma P", cost: 92000, criticality: "CRITICAL" },
    { name: "Split AC Unit", category: "HVAC", level: "03", unit: "U-0301", brand: "Daikin", model: "FTKF50", cost: 3900, criticality: "LOW" },
    { name: "Rooftop Chiller", category: "HVAC", level: "R", brand: "Carrier", model: "AquaEdge 23XRV", cost: 520000, criticality: "CRITICAL", only: [0, 1, 3] },
    { name: "Chiller", category: "HVAC", level: "G", unit: "A-G03", brand: "Trane", model: "CenTraVac CVHF", cost: 480000, criticality: "CRITICAL", only: [2] },
    { name: "Gym Treadmill", category: "FURN", level: "G", unit: "A-G02", brand: "Technogym", model: "Run 700", cost: 31000, criticality: "LOW", only: [0, 2] },
    { name: "Core Network Switch", category: "IT", level: "G", unit: "A-G01", brand: "Cisco", model: "Catalyst 9300", cost: 18500, criticality: "MEDIUM", only: [1, 3] },
];

// Default categories for the other 3 types (TimeTec-like lists)
const OTHER_CATEGORIES: { type: CategoryType; code: string; name: string; color: string }[] = [
    // Parts (Step 24): trade groups first, then the general ones
    { type: "PART", code: "HVACP", name: "HVAC Parts", color: "teal" },
    { type: "PART", code: "ELECP", name: "Electrical Parts", color: "warning" },
    { type: "PART", code: "PLMBP", name: "Plumbing Parts", color: "primary" },
    { type: "PART", code: "FIREP", name: "Fire & Safety Parts", color: "danger" },
    { type: "PART", code: "MECHP", name: "Mechanical Parts", color: "indigo" },
    { type: "PART", code: "ACC", name: "Accessories", color: "teal" },
    { type: "PART", code: "COMP", name: "Components", color: "indigo" },
    { type: "PART", code: "CONS", name: "Consumables", color: "warning" },
    { type: "PART", code: "SPARE", name: "Spare Parts", color: "primary" },
    { type: "PART", code: "HW", name: "Hardware", color: "purple" },
    { type: "PART", code: "TOOL", name: "Tools", color: "success" },
    { type: "PART", code: "OTH", name: "Others", color: "primary" },
    // Work orders (Step 21)
    { type: "WORK_ORDER", code: "MAINT", name: "Maintenance", color: "primary" },
    { type: "WORK_ORDER", code: "REP", name: "Repairs", color: "danger" },
    { type: "WORK_ORDER", code: "SERV", name: "Service", color: "teal" },
    { type: "WORK_ORDER", code: "INSP", name: "Inspections", color: "indigo" },
    { type: "WORK_ORDER", code: "INST", name: "Installations", color: "purple" },
    { type: "WORK_ORDER", code: "TRBL", name: "Troubleshooting", color: "warning" },
    { type: "WORK_ORDER", code: "CLEAN", name: "Cleaning", color: "success" },
    { type: "WORK_ORDER", code: "TEST", name: "Testing", color: "teal" },
    { type: "WORK_ORDER", code: "OTH", name: "Others", color: "primary" },
    // Preventive maintenance (PPM later)
    { type: "PM", code: "PINSP", name: "Planned Inspections", color: "indigo" },
    { type: "PM", code: "SCHED", name: "Scheduled Maintenance", color: "primary" },
    { type: "PM", code: "ROUT", name: "Routine Checkups", color: "teal" },
    { type: "PM", code: "PSERV", name: "Preventive Servicing", color: "success" },
    { type: "PM", code: "CALIB", name: "Calibration", color: "purple" },
    { type: "PM", code: "OTH", name: "Others", color: "primary" },
    // Defects after handover, by trade (DLP tracking, Step 36)
    { type: "DEFECT", code: "CIVIL", name: "Civil & Structural", color: "indigo" },
    { type: "DEFECT", code: "WATER", name: "Waterproofing & Leaks", color: "primary" },
    { type: "DEFECT", code: "ELEC", name: "MEP – Electrical", color: "warning" },
    { type: "DEFECT", code: "PLMB", name: "MEP – Plumbing & Drainage", color: "teal" },
    { type: "DEFECT", code: "HVAC", name: "HVAC", color: "success" },
    { type: "DEFECT", code: "FIN", name: "Finishes (paint, tiles, joinery)", color: "purple" },
    { type: "DEFECT", code: "FACADE", name: "Doors, Windows & Façade", color: "indigo" },
    { type: "DEFECT", code: "FIRE", name: "Fire & Life Safety", color: "danger" },
];

const SUPPLIERS = ["Al Jazeera Technical Services", "Qatar Engineering Supplies", "Doha MEP Trading", "Gulf Facility Solutions"];

// Today (UTC, no time) + n days → warranty dates stay relative to the day the seed runs
const fromToday = (n: number) => {
    const now = new Date();
    return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + n));
};

async function seedAssets(companyId: string) {
    // Part / work order / PM categories in one insert
    await prisma.category.createMany({ data: OTHER_CATEGORIES.map((c) => ({ companyId, ...c })) });

    // Asset categories by code → id (used by the assets below)
    const categoryId = new Map<string, string>();
    for (const c of CATEGORIES) {
        const created = await prisma.category.create({ data: { companyId, type: "ASSET", ...c } });
        categoryId.set(c.code, created.id);
    }

    const buildings = await prisma.building.findMany({
        where: { companyId },
        orderBy: { code: "asc" },
        select: { id: true, code: true, levels: { select: { id: true, code: true } }, units: { select: { id: true, number: true } } },
    });

    const rows: Prisma.AssetCreateManyInput[] = [];
    buildings.forEach((b, bi) => {
        for (const a of ASSETS) {
            if (a.only && !a.only.includes(bi)) continue;
            const level = b.levels.find((l) => l.code === a.level);
            if (!level) continue; // e.g. no roof
            const unit = a.unit ? b.units.find((u) => u.number === a.unit) : undefined;

            // i = asset counter → fixed patterns for warranty and status
            const i = rows.length;
            const warranty = i % 9 === 0 ? -(15 + i) : i % 9 === 4 ? 5 + (i % 20) : 200 + ((i * 53) % 700);
            // UNDER_MAINTENANCE is never set here: the work orders below set it (like the API)
            const status: AssetStatus = i === 25 ? "DISPOSED" : i === 15 || i === 33 ? "OUT_OF_SERVICE" : "ACTIVE";
            const purchase = new Date(Date.UTC(2021 + (i % 4), i % 12, 1 + (i % 27)));

            rows.push({
                companyId,
                assetCode: `AST-${String(i + 1).padStart(5, "0")}`,
                name: a.name,
                categoryId: categoryId.get(a.category)!,
                buildingId: b.id,
                levelId: level.id,
                unitId: unit?.id ?? null,
                brand: a.brand,
                model: a.model,
                serialNumber: `${a.category}-${b.code.slice(-3)}-${String(1000 + i * 37)}`,
                supplier: SUPPLIERS[i % SUPPLIERS.length],
                purchaseDate: purchase,
                purchaseCost: a.cost,
                installDate: new Date(purchase.getTime() + 30 * 86_400_000),
                warrantyExpiry: fromToday(warranty),
                status,
                criticality: a.criticality,
                notes: status === "OUT_OF_SERVICE" ? "Waiting for spare parts from the supplier" : null,
            });
        }
    });

    await prisma.asset.createMany({ data: rows });
    return rows.length;
}

// ---------- Staff portal logins (core) ----------

// EMP-0001 Rajesh Kumar and EMP-0002 Mohammed Rafiq log in as technicians (password Tech@1234)
async function seedTechnicianLogins(companyId: string) {
    const technician = await prisma.role.findFirstOrThrow({ where: { companyId, name: "Technician" }, select: { id: true } });
    const staff = await prisma.staff.findMany({
        where: { companyId, employeeId: { in: ["EMP-0001", "EMP-0002"] } },
        select: { id: true, name: true, email: true, phone: true, jobTitle: true, buildings: { select: { id: true } } },
    });
    const passwordHash = await hash("Tech@1234", 10);

    for (const s of staff) {
        const user = await prisma.user.create({
            data: {
                companyId,
                roleId: technician.id,
                email: s.email!,
                name: s.name,
                jobTitle: s.jobTitle,
                phone: s.phone,
                passwordHash,
                status: "ACTIVE",
                buildings: { connect: s.buildings }, // same buildings as the staff record
            },
        });
        await prisma.staff.update({ where: { id: s.id }, data: { userId: user.id } });
    }
    return staff.length;
}

// ---------- Work orders (Maintenance module) ----------

// One seeded work order. "where": an asset name (its place is used), a unit number, or a level code.
type WorkOrderSeed = {
    title: string;
    category: string; // WORK_ORDER category code
    status: WorkOrderStatus;
    priority: WorkOrderPriority;
    building: number; // index into BUILDINGS
    asset?: string;
    unit?: string;
    level?: string;
    due?: number; // days from today (negative = past)
    assign: number[]; // index into STAFF
    requester?: "resident" | string; // a resident of the building, or a typed name
};

const WORK_ORDERS: WorkOrderSeed[] = [
    { title: "AC not cooling in U-0301", category: "REP", status: "IN_PROGRESS", priority: "HIGH", building: 0, asset: "Split AC Unit", due: 2, assign: [0], requester: "resident" },
    { title: "Chiller high-pressure alarm", category: "TRBL", status: "IN_PROGRESS", priority: "URGENT", building: 1, asset: "Rooftop Chiller", due: -1, assign: [0, 3], requester: "Building manager" },
    { title: "Quarterly generator load test", category: "TEST", status: "OPEN", priority: "MEDIUM", building: 0, asset: "Standby Generator", due: 7, assign: [1] },
    { title: "Fire alarm panel fault light", category: "INSP", status: "ON_HOLD", priority: "HIGH", building: 0, asset: "Fire Alarm Control Panel", due: -3, assign: [4], requester: "Security desk" },
    { title: "Elevator 2 door sensor", category: "REP", status: "IN_PROGRESS", priority: "HIGH", building: 1, asset: "Passenger Elevator 2", due: 1, assign: [5], requester: "resident" },
    { title: "Booster pump making noise", category: "MAINT", status: "OPEN", priority: "MEDIUM", building: 2, asset: "Domestic Water Booster Pump", due: -5, assign: [1] },
    { title: "Lobby lights flickering", category: "REP", status: "COMPLETED", priority: "LOW", building: 0, unit: "A-G01", due: -2, assign: [1], requester: "Front desk" },
    { title: "Replace AC filters — Floor 3", category: "SERV", status: "CLOSED", priority: "LOW", building: 0, asset: "Split AC Unit", due: -10, assign: [0] },
    { title: "Water leak under kitchen sink", category: "REP", status: "OPEN", priority: "HIGH", building: 2, unit: "U-0502", due: 1, assign: [], requester: "resident" },
    { title: "CCTV camera offline in the lobby", category: "TRBL", status: "OPEN", priority: "MEDIUM", building: 3, asset: "CCTV Network Video Recorder", due: 3, assign: [3], requester: "Security desk" },
    { title: "Sump pump float switch", category: "REP", status: "CANCELLED", priority: "LOW", building: 0, asset: "Sump Pump", assign: [0] },
    { title: "Network switch port failures", category: "TRBL", status: "IN_PROGRESS", priority: "MEDIUM", building: 1, asset: "Core Network Switch", due: 4, assign: [0], requester: "IT team" },
    { title: "Main LV board thermal scan", category: "INSP", status: "COMPLETED", priority: "MEDIUM", building: 1, asset: "Main LV Distribution Board", due: -4, assign: [0, 3] },
    { title: "Gym treadmill belt slipping", category: "REP", status: "OPEN", priority: "LOW", building: 2, asset: "Gym Treadmill", due: 10, assign: [6], requester: "resident" },
    { title: "Repaint corridor walls — Floor 5", category: "MAINT", status: "OPEN", priority: "LOW", building: 3, level: "05", due: 14, assign: [6] },
    { title: "Deep cleaning after renovation", category: "CLEAN", status: "COMPLETED", priority: "MEDIUM", building: 0, unit: "U-0401", due: -1, assign: [7, 8], requester: "resident" },
    { title: "Install new door lock", category: "INST", status: "OPEN", priority: "MEDIUM", building: 3, unit: "U-0702", due: -2, assign: [6], requester: "resident" },
    { title: "Chiller annual service", category: "SERV", status: "ON_HOLD", priority: "MEDIUM", building: 2, asset: "Chiller", due: 5, assign: [3] },
    { title: "Elevator emergency phone test", category: "TEST", status: "CLOSED", priority: "MEDIUM", building: 3, asset: "Passenger Elevator 2", due: -8, assign: [5] },
    { title: "Fire panel battery replacement", category: "MAINT", status: "COMPLETED", priority: "HIGH", building: 1, asset: "Fire Alarm Control Panel", due: -6, assign: [4, 0] },
    { title: "Blocked drain in parking B1", category: "REP", status: "IN_PROGRESS", priority: "MEDIUM", building: 3, level: "B1", due: 0, assign: [2], requester: "Parking attendant" },
    { title: "Booster pump pressure check", category: "INSP", status: "OPEN", priority: "LOW", building: 1, asset: "Domestic Water Booster Pump", due: 6, assign: [2] },
    { title: "Office AC thermostat reset", category: "REP", status: "CANCELLED", priority: "LOW", building: 1, asset: "Split AC Unit", assign: [0], requester: "resident" },
    { title: "Rooftop chiller vibration", category: "TRBL", status: "IN_PROGRESS", priority: "HIGH", building: 0, asset: "Rooftop Chiller", due: -2, assign: [0] },
    { title: "Generator fuel top-up", category: "SERV", status: "CLOSED", priority: "MEDIUM", building: 2, asset: "Standby Generator", due: -12, assign: [1] },
];

async function seedWorkOrders(companyId: string) {
    const HOUR = 3_600_000;
    const admin = await prisma.user.findFirstOrThrow({ where: { companyId, email: "admin@ims.qa" }, select: { id: true, name: true } });
    const categories = await prisma.category.findMany({ where: { companyId, type: "WORK_ORDER" }, select: { id: true, code: true } });
    const staff = await prisma.staff.findMany({ where: { companyId }, orderBy: { employeeId: "asc" }, select: { id: true, name: true, user: { select: { id: true, name: true } } } });
    const buildings = await prisma.building.findMany({
        where: { companyId },
        orderBy: { code: "asc" },
        select: {
            id: true,
            levels: { select: { id: true, code: true } },
            units: { select: { id: true, number: true, levelId: true } },
            assets: { select: { id: true, name: true, assetCode: true, levelId: true, unitId: true, status: true } },
            residents: { where: { status: "ACTIVE" }, orderBy: { name: "asc" }, select: { id: true } },
        },
    });
    const busyAssets = new Set<string>();

    for (const [i, w] of WORK_ORDERS.entries()) {
        const b = buildings[w.building];

        // Place: from the asset, the unit or the level
        const asset = w.asset ? b.assets.find((a) => a.name === w.asset) : undefined;
        const unit = w.unit ? b.units.find((u) => u.number === w.unit) : undefined;
        const levelId = asset?.levelId ?? unit?.levelId ?? (w.level ? b.levels.find((l) => l.code === w.level)?.id : undefined) ?? null;
        const unitId = asset?.unitId ?? unit?.id ?? null;

        const assignees = w.assign.map((n) => staff[n]);
        // Status changes are done by the first assignee if they can log in, otherwise by the admin
        const worker = assignees[0]?.user ?? admin;
        const created = new Date(fromToday(-(30 - i)).getTime() + 8 * HOUR);
        const started = new Date(created.getTime() + 24 * HOUR);
        const completed = new Date(fromToday(-(i % 5)).getTime() + 10 * HOUR); // recent → "completed this month"
        const isStarted = w.status !== "OPEN" && w.status !== "CANCELLED";
        const isDone = w.status === "COMPLETED" || w.status === "CLOSED";
        const hours = 1.5 + (i % 4);

        // Timeline rows, oldest first
        const activity: Prisma.WorkOrderActivityCreateWithoutWorkOrderInput[] = [];
        const add = (type: Prisma.WorkOrderActivityCreateWithoutWorkOrderInput["type"], message: string, at: Date, by: { id: string; name: string } | null) =>
            activity.push({ type, message, createdAt: at, actorName: by?.name ?? "System", ...(by ? { user: { connect: { id: by.id } } } : {}) });

        add("CREATED", `Created WO-${String(i + 1).padStart(6, "0")}`, created, admin);
        if (assignees.length) add("ASSIGNED", `Assigned to ${assignees.map((s) => s.name).join(", ")}`, new Date(created.getTime() + HOUR), admin);
        if (w.status === "CANCELLED") add("STATUS_CHANGED", "Open → Cancelled: Not needed any more", new Date(created.getTime() + 3 * HOUR), admin);
        if (isStarted) {
            add("STATUS_CHANGED", "Open → In Progress", started, worker);
            if (asset && asset.status === "ACTIVE") add("UPDATED", `Asset ${asset.assetCode} set to Under Maintenance`, started, null);
        }
        if (w.status === "ON_HOLD") add("STATUS_CHANGED", "In Progress → On Hold: Waiting for spare parts", new Date(started.getTime() + 4 * HOUR), worker);
        if (i % 4 === 0) add("COMMENT", "Please keep the resident updated when the work is done.", new Date(created.getTime() + 2 * HOUR), admin);
        if (isDone) {
            add("STATUS_CHANGED", "In Progress → Completed: Work done and tested", completed, worker);
            if (asset && asset.status === "ACTIVE") add("UPDATED", `Asset ${asset.assetCode} back to Active`, completed, null);
        }
        if (w.status === "CLOSED") add("STATUS_CHANGED", "Completed → Closed", new Date(completed.getTime() + HOUR), admin);

        // A resident of the building, or a typed name
        const resident = w.requester === "resident" ? b.residents[i % Math.max(b.residents.length, 1)] : undefined;

        await prisma.workOrder.create({
            data: {
                companyId,
                woNumber: `WO-${String(i + 1).padStart(6, "0")}`,
                title: w.title,
                description: `${w.title}. Reported on ${created.toISOString().slice(0, 10)}.`,
                categoryId: categories.find((c) => c.code === w.category)?.id ?? null,
                priority: w.priority,
                status: w.status,
                buildingId: b.id,
                levelId,
                unitId,
                assetId: asset?.id ?? null,
                dueDate: w.due === undefined ? null : fromToday(w.due),
                requesterResidentId: resident?.id ?? null,
                requesterName: w.requester && w.requester !== "resident" ? w.requester : null,
                createdById: admin.id,
                createdAt: created,
                startedAt: isStarted ? started : null,
                completedAt: isDone ? completed : null,
                completionNotes: isDone ? "Work done and tested" : null,
                laborHours: isDone ? hours : null,
                laborCost: isDone ? hours * 75 : null,
                closedAt: w.status === "CLOSED" ? new Date(completed.getTime() + HOUR) : null,
                closedById: w.status === "CLOSED" ? admin.id : null,
                assignees: { connect: assignees.map((s) => ({ id: s.id })) },
                activity: { create: activity },
            },
        });

        // Work is happening on the asset → Under Maintenance (same rule as AssetsService.refreshStatus)
        if (asset && (w.status === "IN_PROGRESS" || w.status === "ON_HOLD")) busyAssets.add(asset.id);
    }

    await prisma.asset.updateMany({ where: { id: { in: [...busyAssets] }, status: "ACTIVE" }, data: { status: "UNDER_MAINTENANCE" } });
    return WORK_ORDERS.length;
}

// ---------- Resident portal login (Requester role) ----------

// The first ACTIVE Unit Owner with an email in Pearl Tower gets a login (password Resident@123)
async function seedResidentLogin(companyId: string) {
    const role = await prisma.role.findFirstOrThrow({ where: { companyId, name: "Requester" }, select: { id: true } });
    const resident = await prisma.resident.findFirstOrThrow({
        where: { companyId, type: "owner", status: "ACTIVE", email: { not: null }, building: { code: "BLD-001" } },
        orderBy: { name: "asc" },
        select: { id: true, name: true, email: true, phone: true, buildingId: true, unitId: true, unit: { select: { levelId: true } } },
    });
    const user = await prisma.user.create({
        data: {
            companyId,
            roleId: role.id,
            email: resident.email!,
            name: resident.name,
            phone: resident.phone,
            passwordHash: await hash("Resident@123", 10),
            status: "ACTIVE",
            buildings: { connect: { id: resident.buildingId } },
        },
    });
    await prisma.resident.update({ where: { id: resident.id }, data: { userId: user.id } });
    return { ...resident, email: resident.email!, userId: user.id, levelId: resident.unit.levelId };
}

// ---------- Work requests (Maintenance module) ----------

type ResidentLogin = Awaited<ReturnType<typeof seedResidentLogin>>;

// by: "resident" = the seeded resident (their unit unless "area"), "rajesh" = staff EMP-0001 (Pearl Tower)
type RequestSeed = {
    title: string;
    by: "resident" | "rajesh";
    status: "SUBMITTED" | "APPROVED" | "REJECTED" | "CONVERTED" | "CANCELLED";
    category: string;
    priority?: WorkOrderPriority;
    area?: string; // a common area of Pearl Tower instead of the resident's unit
    reason?: string; // rejection reason
    workOrderStatus?: WorkOrderStatus; // CONVERTED → status of the new work order
};

const WORK_REQUESTS: RequestSeed[] = [
    { title: "Kitchen tap dripping", by: "resident", status: "SUBMITTED", category: "REP", priority: "MEDIUM" },
    { title: "Gym air conditioning too weak", by: "resident", status: "SUBMITTED", category: "SERV", area: "A-G02" },
    { title: "Loose handrail in the staircase", by: "rajesh", status: "SUBMITTED", category: "REP", priority: "HIGH", area: "A-G01" },
    { title: "Lobby door closes too fast", by: "resident", status: "SUBMITTED", category: "REP", area: "A-G01", priority: "LOW" },
    { title: "Balcony door hard to close", by: "resident", status: "APPROVED", category: "REP", priority: "MEDIUM" },
    { title: "Plant room smells of fuel", by: "rajesh", status: "APPROVED", category: "INSP", priority: "URGENT", area: "A-G03" },
    { title: "Paint my living room", by: "resident", status: "REJECTED", category: "MAINT", reason: "Painting inside a unit is the owner's responsibility under the building rules." },
    { title: "Replace the lobby sofa", by: "rajesh", status: "REJECTED", category: "OTH", area: "A-G01", reason: "Not a maintenance item — sent to the facilities budget instead." },
    { title: "No hot water in the bathroom", by: "resident", status: "CONVERTED", category: "REP", priority: "HIGH", workOrderStatus: "IN_PROGRESS" },
    { title: "Water leaking from the ceiling", by: "resident", status: "CONVERTED", category: "REP", priority: "URGENT", workOrderStatus: "COMPLETED" },
    { title: "Doorbell not working", by: "resident", status: "CANCELLED", category: "REP", priority: "LOW" },
];

async function seedWorkRequests(companyId: string, resident: ResidentLogin) {
    const HOUR = 3_600_000;
    const admin = await prisma.user.findFirstOrThrow({ where: { companyId, email: "admin@ims.qa" }, select: { id: true, name: true } });
    const rajesh = await prisma.staff.findFirstOrThrow({ where: { companyId, employeeId: "EMP-0001" }, select: { id: true, name: true, userId: true } });
    const categories = await prisma.category.findMany({ where: { companyId, type: "WORK_ORDER" }, select: { id: true, code: true } });
    const areas = await prisma.unit.findMany({ where: { buildingId: resident.buildingId, category: "AREA" }, select: { id: true, number: true, levelId: true } });
    let woNumber = await prisma.workOrder.count({ where: { companyId } });

    for (const [i, r] of WORK_REQUESTS.entries()) {
        const area = r.area ? areas.find((a) => a.number === r.area) : undefined;
        const byResident = r.by === "resident";
        const created = new Date(fromToday(-(14 - i)).getTime() + 9 * HOUR);
        const reviewed = new Date(created.getTime() + 5 * HOUR);
        const requestNumber = `WR-${String(i + 1).padStart(6, "0")}`;
        const place = {
            buildingId: resident.buildingId,
            levelId: area?.levelId ?? (byResident ? resident.levelId : null),
            unitId: area?.id ?? (byResident ? resident.unitId : null),
        };
        const categoryId = categories.find((c) => c.code === r.category)?.id ?? null;

        // Converted → a new work order created from the request (same data, linked both ways)
        let workOrderId: string | null = null;
        if (r.status === "CONVERTED") {
            woNumber += 1;
            const done = r.workOrderStatus === "COMPLETED";
            const number = `WO-${String(woNumber).padStart(6, "0")}`;
            const wo = await prisma.workOrder.create({
                data: {
                    companyId,
                    woNumber: number,
                    title: r.title,
                    description: `${r.title}. Reported by ${resident.name} (${requestNumber}).`,
                    categoryId,
                    priority: r.priority ?? null,
                    status: r.workOrderStatus ?? "OPEN",
                    ...place,
                    requesterResidentId: resident.id,
                    createdById: admin.id,
                    createdAt: reviewed,
                    startedAt: new Date(reviewed.getTime() + 20 * HOUR),
                    completedAt: done ? new Date(reviewed.getTime() + 30 * HOUR) : null,
                    completionNotes: done ? "Pipe joint replaced and ceiling dried" : null,
                    assignees: { connect: { id: rajesh.id } },
                    activity: {
                        create: [
                            { type: "CREATED", message: `Created ${number}`, actorName: admin.name, user: { connect: { id: admin.id } }, createdAt: reviewed },
                            { type: "UPDATED", message: `Created from request ${requestNumber} (by ${resident.name})`, actorName: admin.name, user: { connect: { id: admin.id } }, createdAt: reviewed },
                            { type: "ASSIGNED", message: `Assigned to ${rajesh.name}`, actorName: admin.name, user: { connect: { id: admin.id } }, createdAt: reviewed },
                            { type: "STATUS_CHANGED", message: "Open → In Progress", actorName: rajesh.name, createdAt: new Date(reviewed.getTime() + 20 * HOUR) },
                            ...(done
                                ? [{ type: "STATUS_CHANGED" as const, message: "In Progress → Completed: Pipe joint replaced and ceiling dried", actorName: rajesh.name, createdAt: new Date(reviewed.getTime() + 30 * HOUR) }]
                                : []),
                        ],
                    },
                },
            });
            workOrderId = wo.id;
        }

        const reviewedStatus = r.status === "APPROVED" || r.status === "REJECTED" || r.status === "CONVERTED";
        await prisma.workRequest.create({
            data: {
                companyId,
                requestNumber,
                title: r.title,
                description: `${r.title}. Please check as soon as possible.`,
                categoryId,
                priority: r.priority ?? null,
                status: r.status,
                ...place,
                requestedById: byResident ? resident.userId : rajesh.userId,
                requesterName: byResident ? resident.name : rajesh.name,
                requesterResidentId: byResident ? resident.id : null,
                requesterStaffId: byResident ? null : rajesh.id,
                reviewedById: reviewedStatus ? admin.id : null,
                reviewedAt: reviewedStatus ? reviewed : null,
                rejectionReason: r.reason ?? null,
                workOrderId,
                createdAt: created,
            },
        });
    }
    return WORK_REQUESTS.length;
}

// ---------- Preventive maintenance (PPM) plans (Maintenance module) ----------

// What happened to each generated work order (oldest first): finished on time / late, still open, in progress, cancelled
type PpmOutcome = "done" | "late" | "open" | "progress" | "cancelled";

type PpmSeed = {
    title: string;
    pm: string; // PM category code
    wo: string; // WORK_ORDER category code
    priority: WorkOrderPriority;
    building: number; // index into BUILDINGS
    assets?: string[]; // asset names in that building
    unit?: string;
    level?: string;
    single?: boolean; // workOrderMode SINGLE (default PER_ASSET)
    staff?: number[]; // index into STAFF (assignmentMode STAFF)…
    skill?: string; // …or a skill (least-busy staff with it)
    unit_: FrequencyUnit;
    every: number;
    start: number; // start date, days from today
    end?: number;
    lead: number;
    paused?: number; // paused this many days ago
    minutes: number;
    tasks: string[];
    history: PpmOutcome[]; // the latest generated due dates (≤ today + lead)
};

const PPM_PLANS: PpmSeed[] = [
    {
        title: "Monthly chiller service", pm: "PSERV", wo: "SERV", priority: "HIGH", building: 0, assets: ["Rooftop Chiller"], staff: [0],
        unit_: "MONTH", every: 1, start: -95, lead: 5, minutes: 180,
        tasks: ["Check refrigerant pressure", "Clean condenser coils", "Inspect belts and bearings", "Record supply / return temperatures"],
        history: ["done", "late", "done", "open"],
    },
    {
        title: "Quarterly fire safety inspection", pm: "PINSP", wo: "INSP", priority: "MEDIUM", building: 1, level: "G", staff: [4],
        unit_: "MONTH", every: 3, start: -200, lead: 7, minutes: 120,
        tasks: ["Check every extinguisher's pressure gauge and seal", "Test emergency lighting", "Check fire exits are clear", "Update the inspection tags"],
        history: ["done", "late", "done"],
    },
    {
        title: "Elevator monthly maintenance", pm: "SCHED", wo: "MAINT", priority: "HIGH", building: 1, assets: ["Passenger Elevator 1", "Passenger Elevator 2"], skill: "Elevator",
        unit_: "MONTH", every: 1, start: -40, lead: 3, minutes: 90,
        tasks: ["Lubricate guide rails", "Test door sensors and safety edges", "Check the emergency phone", "Inspect ropes and sheaves"],
        history: ["done", "progress"],
    },
    {
        title: "Generator load test", pm: "PINSP", wo: "TEST", priority: "MEDIUM", building: 0, assets: ["Standby Generator"], staff: [1, 0],
        unit_: "WEEK", every: 2, start: -50, lead: 2, minutes: 60,
        tasks: ["Run on load for 30 minutes", "Check fuel, oil and coolant levels", "Record voltage and frequency"],
        history: ["done", "done", "open", "open"],
    },
    {
        title: "Water tank cleaning", pm: "PSERV", wo: "CLEAN", priority: "MEDIUM", building: 2, level: "G", unit: "A-G03", skill: "Plumbing",
        unit_: "MONTH", every: 6, start: -170, lead: 14, minutes: 240,
        tasks: ["Drain and scrub the tank", "Disinfect (chlorine)", "Take a water sample for the lab"],
        history: ["done", "open"],
    },
    {
        title: "Lobby deep clean", pm: "ROUT", wo: "CLEAN", priority: "LOW", building: 0, level: "G", unit: "A-G01", staff: [7, 8],
        unit_: "WEEK", every: 1, start: -30, lead: 1, paused: 10, minutes: 120,
        tasks: ["Machine-scrub the floor", "Clean the glass doors", "Polish the reception desk"],
        history: ["done", "done", "late"],
    },
    {
        title: "Pump room annual inspection", pm: "PINSP", wo: "INSP", priority: "MEDIUM", building: 3, assets: ["Domestic Water Booster Pump", "Sump Pump"], single: true, staff: [2],
        unit_: "YEAR", every: 1, start: 20, lead: 30, minutes: 150,
        tasks: ["Check pump pressure and vibration", "Inspect valves and seals", "Test the float switches"],
        history: ["open"],
    },
    {
        title: "Roof drain check", pm: "ROUT", wo: "INSP", priority: "LOW", building: 3, level: "R", staff: [6],
        unit_: "DAY", every: 45, start: -100, end: 60, lead: 3, paused: 5, minutes: 45,
        tasks: ["Clear leaves and debris", "Check the drain grates"],
        history: ["done", "cancelled"],
    },
];

// PPM plans + their generated work orders, built with the same due-date maths as the API (ppm-schedule.ts)
async function seedPpm(companyId: string) {
    const HOUR = 3_600_000;
    const today = fromToday(0);
    const admin = await prisma.user.findFirstOrThrow({ where: { companyId, email: "admin@ims.qa" }, select: { id: true, name: true } });
    const categories = await prisma.category.findMany({ where: { companyId, type: { in: ["PM", "WORK_ORDER"] } }, select: { id: true, type: true, code: true } });
    const staff = await prisma.staff.findMany({
        where: { companyId },
        orderBy: { employeeId: "asc" },
        select: { id: true, name: true, skills: true, status: true, buildings: { select: { id: true } }, user: { select: { id: true, name: true } } },
    });
    const buildings = await prisma.building.findMany({
        where: { companyId },
        orderBy: { code: "asc" },
        select: {
            id: true,
            levels: { select: { id: true, code: true } },
            units: { select: { id: true, number: true, levelId: true } },
            assets: { orderBy: { assetCode: "asc" }, select: { id: true, name: true, assetCode: true, levelId: true, unitId: true, status: true } },
        },
    });
    const used = await prisma.workOrder.findMany({ where: { companyId }, select: { woNumber: true } });
    let woCounter = Math.max(0, ...used.map((w) => Number(w.woNumber.slice(3))));
    const busyAssets = new Set<string>();
    let workOrderCount = 0;

    for (const [i, p] of PPM_PLANS.entries()) {
        const b = buildings[p.building];
        const assets = (p.assets ?? []).map((name) => b.assets.find((a) => a.name === name)).filter((a) => !!a);
        const unit = p.unit ? b.units.find((u) => u.number === p.unit) : undefined;
        const levelId = unit?.levelId ?? (p.level ? b.levels.find((l) => l.code === p.level)?.id : undefined) ?? null;
        const named = (p.staff ?? []).map((n) => staff[n]);
        // Skill plans: the first ACTIVE staff with the skill in the building (the API picks the least busy)
        const bySkill = p.skill ? staff.find((s) => s.status === "ACTIVE" && s.skills.includes(p.skill!) && s.buildings.some((x) => x.id === b.id)) : undefined;
        const assignees = p.skill ? (bySkill ? [bySkill] : []) : named;
        const worker = assignees[0]?.user ?? admin;

        // Due dates already generated: the latest ones up to today + lead (or the pause day)
        const schedule = { frequencyUnit: p.unit_, interval: p.every, startDate: fromToday(p.start) };
        const limit = addDays(p.paused ? fromToday(-p.paused) : today, p.lead);
        const all: Date[] = [];
        for (let k = 0; occurrence(schedule, k) <= limit && (p.end === undefined || occurrence(schedule, k) <= fromToday(p.end)); k++) all.push(occurrence(schedule, k));
        const dues = all.slice(-p.history.length);
        const lastDue = dues[dues.length - 1];
        const nextDueDate = lastDue ? occurrence(schedule, indexOnOrAfter(schedule, addDays(lastDue, 1))) : schedule.startDate;

        const plan = await prisma.ppmPlan.create({
            data: {
                companyId,
                planNumber: `PPM-${String(i + 1).padStart(4, "0")}`,
                title: p.title,
                description: `${p.title} — planned maintenance (${p.tasks.length} checks).`,
                categoryId: categories.find((c) => c.type === "PM" && c.code === p.pm)!.id,
                workOrderCategoryId: categories.find((c) => c.type === "WORK_ORDER" && c.code === p.wo)?.id ?? null,
                priority: p.priority,
                buildingId: b.id,
                levelId,
                unitId: unit?.id ?? null,
                assignmentMode: p.skill ? "SKILL" : "STAFF",
                skill: p.skill ?? null,
                estimatedMinutes: p.minutes,
                workOrderMode: p.single ? "SINGLE" : "PER_ASSET",
                frequencyUnit: p.unit_,
                interval: p.every,
                startDate: schedule.startDate,
                endDate: p.end === undefined ? null : fromToday(p.end),
                leadDays: p.lead,
                nextDueDate,
                status: p.paused ? "PAUSED" : "ACTIVE",
                pausedAt: p.paused ? new Date(fromToday(-p.paused).getTime() + 9 * HOUR) : null,
                pausedById: p.paused ? admin.id : null,
                lastRunAt: lastDue ? new Date(addDays(lastDue, -p.lead).getTime() + 6 * HOUR) : null,
                createdById: admin.id,
                createdAt: new Date(addDays(schedule.startDate, -p.lead - 3).getTime() + 8 * HOUR),
                assets: { connect: assets.map((a) => ({ id: a.id })) },
                assignees: { connect: named.map((s) => ({ id: s.id })) },
                tasks: { create: p.tasks.map((title, sortOrder) => ({ title, sortOrder })) },
            },
        });

        // Work orders: per asset (PER_ASSET), one for all (SINGLE) or one for the place.
        // Out-of-service / disposed assets are skipped (same rule as the generator).
        const serviceable = assets.filter((a) => a.status === "ACTIVE" || a.status === "UNDER_MAINTENANCE");
        const targets: { assetId: string | null; ppmAssetIds: string[]; title: string }[] =
            assets.length === 0
                ? [{ assetId: null, ppmAssetIds: [], title: p.title }]
                : p.single
                  ? serviceable.length === 1
                      ? [{ assetId: serviceable[0].id, ppmAssetIds: [], title: p.title }]
                      : serviceable.length > 1
                        ? [{ assetId: null, ppmAssetIds: serviceable.map((a) => a.id), title: p.title }]
                        : []
                  : serviceable.map((a) => ({ assetId: a.id, ppmAssetIds: [], title: `${p.title} — ${a.assetCode}` }));
        const openByKey = new Map<string, string>(); // still-open work order per asset ("-" = the plan) → "previous still open"

        for (const [d, due] of dues.entries()) {
            const outcome = p.history[d];
            for (const t of targets) {
                const woNumber = `WO-${String(++woCounter).padStart(6, "0")}`;
                const created = new Date(addDays(due, -p.lead).getTime() + 6 * HOUR);
                const started = new Date(due.getTime() + 8 * HOUR);
                const finished = new Date(addDays(due, outcome === "late" ? 3 : 0).getTime() + 13 * HOUR);
                const status: WorkOrderStatus =
                    outcome === "open" ? "OPEN" : outcome === "progress" ? "IN_PROGRESS" : outcome === "cancelled" ? "CANCELLED" : d % 2 === 0 ? "CLOSED" : "COMPLETED";
                const isDone = status === "COMPLETED" || status === "CLOSED";
                const key = t.assetId ?? "-";
                const previousOpen = openByKey.get(key) ?? null;

                // Timeline: System creates it, the worker does it
                const activity: Prisma.WorkOrderActivityCreateWithoutWorkOrderInput[] = [];
                const add = (type: Prisma.WorkOrderActivityCreateWithoutWorkOrderInput["type"], message: string, at: Date, by: { id: string; name: string } | null) =>
                    activity.push({ type, message, createdAt: at, actorName: by?.name ?? "System", ...(by ? { user: { connect: { id: by.id } } } : {}) });
                add("CREATED", `Created ${woNumber} from PPM plan ${plan.planNumber} (due ${isoDate(due)})`, created, null);
                if (assignees.length) add("ASSIGNED", `Assigned to ${assignees.map((s) => s.name).join(", ")}`, created, null);
                if (previousOpen) add("UPDATED", `Previous PPM work order ${previousOpen} is still open`, created, null);
                if (status === "CANCELLED") add("STATUS_CHANGED", "Open → Cancelled: Done together with a repair visit", started, admin);
                if (status === "IN_PROGRESS" || isDone) add("STATUS_CHANGED", "Open → In Progress", started, worker);
                if (isDone) add("STATUS_CHANGED", "In Progress → Completed: All checks done", finished, worker);
                if (status === "CLOSED") add("STATUS_CHANGED", "Completed → Closed", new Date(finished.getTime() + 2 * HOUR), admin);

                // Checklist: all ticked when finished, the first half while in progress
                const ticked = isDone ? p.tasks.length : status === "IN_PROGRESS" ? Math.floor(p.tasks.length / 2) : 0;

                await prisma.workOrder.create({
                    data: {
                        companyId,
                        woNumber,
                        title: t.title,
                        description: t.ppmAssetIds.length > 1 ? `Assets: ${serviceable.map((a) => `${a.assetCode} ${a.name}`).join(", ")}` : null,
                        categoryId: categories.find((c) => c.type === "WORK_ORDER" && c.code === p.wo)?.id ?? null,
                        priority: p.priority,
                        status,
                        buildingId: b.id,
                        levelId: t.assetId ? (assets.find((a) => a.id === t.assetId)?.levelId ?? levelId) : levelId,
                        unitId: t.assetId ? (assets.find((a) => a.id === t.assetId)?.unitId ?? null) : (unit?.id ?? null),
                        assetId: t.assetId,
                        dueDate: due,
                        estimatedMinutes: p.minutes,
                        ppmPlanId: plan.id,
                        ppmKey: `${plan.id}:${isoDate(due)}:${key}`,
                        ppmPreviousOpen: !!previousOpen,
                        createdAt: created,
                        startedAt: status === "IN_PROGRESS" || isDone ? started : null,
                        completedAt: isDone ? finished : null,
                        completionNotes: isDone ? "All checks done" : null,
                        closedAt: status === "CLOSED" ? new Date(finished.getTime() + 2 * HOUR) : null,
                        closedById: status === "CLOSED" ? admin.id : null,
                        ppmAssets: { connect: t.ppmAssetIds.map((id) => ({ id })) },
                        assignees: { connect: assignees.map((s) => ({ id: s.id })) },
                        tasks: {
                            create: p.tasks.map((title, sortOrder) => ({
                                title,
                                sortOrder,
                                done: sortOrder < ticked,
                                doneAt: sortOrder < ticked ? new Date(started.getTime() + (sortOrder + 1) * 0.5 * HOUR) : null,
                                doneById: sortOrder < ticked ? worker.id : null,
                                doneByName: sortOrder < ticked ? worker.name : null,
                            })),
                        },
                        activity: { create: activity },
                    },
                });
                workOrderCount++;

                if (status === "OPEN" || status === "IN_PROGRESS") openByKey.set(key, woNumber);
                else openByKey.delete(key);
                // Same rule as AssetsService.refreshStatus
                if (status === "IN_PROGRESS") [t.assetId, ...t.ppmAssetIds].forEach((a) => a && busyAssets.add(a));
            }
        }
    }

    await prisma.asset.updateMany({ where: { id: { in: [...busyAssets] }, status: "ACTIVE" }, data: { status: "UNDER_MAINTENANCE" } });
    return { plans: PPM_PLANS.length, workOrders: workOrderCount };
}

// ---------- Vendors, stores and spare parts (Maintenance module) ----------

// 6 vendors: contractors that can take work orders and suppliers of parts. Services = WORK_ORDER category codes.
// The last one is INACTIVE (old receipts stay on its history).
const VENDORS: { name: string; contact: string; phone: string; email: string; cr: string; services: string[]; address: string; inactive?: boolean }[] = [
    { name: "Gulf Breeze HVAC Contracting", contact: "Faisal Al-Ansari", phone: "+974 44412001", email: "service@gulfbreeze-hvac.qa", cr: "112233", services: ["SERV", "REP", "TRBL"], address: "Street 24, Industrial Area, Doha" },
    { name: "Doha Power & Lighting W.L.L.", contact: "Arun Menon", phone: "+974 44412002", email: "sales@dohapower.qa", cr: "145678", services: ["INST", "REP", "INSP"], address: "Salwa Road, Doha" },
    { name: "Pearl Plumbing Solutions", contact: "Tariq Mahmoud", phone: "+974 44412003", email: "jobs@pearlplumbing.qa", cr: "156789/1", services: ["REP", "MAINT"], address: "Al Sadd, Doha" },
    { name: "SafeGuard Fire Systems", contact: "Nasser Al-Kaabi", phone: "+974 44412004", email: "info@safeguardfire.qa", cr: "167890", services: ["INSP", "TEST", "MAINT"], address: "Barwa Commercial Avenue, Doha" },
    { name: "Liftline Elevator Services", contact: "Marco Rossi", phone: "+974 44412005", email: "support@liftline.qa", cr: "178901", services: ["SERV", "TEST", "REP"], address: "Lusail Marina, Lusail" },
    { name: "Old Town Electricals", contact: "Hassan Ibrahim", phone: "+974 44412006", email: "oldtown@electricals.qa", cr: "101010", services: ["REP"], address: "Souq Waqif area, Doha", inactive: true },
];

// Where the parts are kept: Main Store in Pearl Tower B1, Workshop Store in the West Bay Plaza plant room
const STORES = [
    { name: "Main Store", building: 0, level: "B1", notes: "Central store — receipts arrive here" },
    { name: "Workshop Store", building: 1, level: "G", unit: "A-G03", notes: "Small stock next to the plant room" },
];

// One part. main / shop = quantity received into Main Store / Workshop Store; vendor = index into VENDORS;
// fits = asset names (compatible assets in every building that has them).
type PartSeed = {
    name: string;
    cat: string; // PART category code
    unit: PartUnit;
    cost: number; // QAR
    min: number; // reorder level
    vendor?: number;
    brand?: string;
    pn?: string; // manufacturer part number
    fits?: string[];
    main?: number;
    shop?: number;
    inactive?: boolean;
};

const PARTS: PartSeed[] = [
    // HVAC
    { name: "AC filter 24×24 pleated", cat: "HVACP", unit: "PCS", cost: 35, min: 20, vendor: 0, brand: "Camfil", pn: "30-30-24", fits: ["Split AC Unit"], main: 48 },
    { name: "AC run capacitor 45/5 µF", cat: "HVACP", unit: "PCS", cost: 55, min: 5, vendor: 0, fits: ["Split AC Unit"], main: 4 },
    { name: "Refrigerant R-410A", cat: "HVACP", unit: "KG", cost: 85, min: 10, vendor: 0, brand: "Chemours", fits: ["Split AC Unit"], main: 22.6 },
    { name: "Refrigerant R-134a", cat: "HVACP", unit: "KG", cost: 70, min: 20, vendor: 0, brand: "Chemours", fits: ["Rooftop Chiller", "Chiller"], main: 13.6 },
    { name: "Chiller oil filter", cat: "HVACP", unit: "PCS", cost: 420, min: 2, vendor: 0, brand: "Carrier", pn: "KH11MG", fits: ["Rooftop Chiller", "Chiller"], main: 2 },
    { name: "Fan belt A-42", cat: "HVACP", unit: "PCS", cost: 28, min: 6, vendor: 0, brand: "Gates", pn: "A42", main: 10, shop: 5 },
    { name: "Condenser fan motor 1/3 HP", cat: "HVACP", unit: "PCS", cost: 650, min: 1, vendor: 0, fits: ["Split AC Unit"] },
    // Electrical
    { name: "LED tube 18W T8", cat: "ELECP", unit: "PCS", cost: 22, min: 30, vendor: 1, brand: "Philips", main: 120 },
    { name: "LED panel 60×60 40W", cat: "ELECP", unit: "PCS", cost: 95, min: 10, vendor: 1, brand: "Philips", main: 8 },
    { name: "MCB 32A single pole", cat: "ELECP", unit: "PCS", cost: 38, min: 10, vendor: 1, brand: "Schneider", pn: "A9F74132", fits: ["Main LV Distribution Board"], main: 25 },
    { name: "HRC fuse 63A", cat: "ELECP", unit: "PCS", cost: 18, min: 12, vendor: 5, main: 6 },
    { name: "Contactor 25A", cat: "ELECP", unit: "PCS", cost: 145, min: 3, vendor: 1, brand: "Schneider", pn: "LC1D25", fits: ["Main LV Distribution Board"], main: 2 },
    { name: "Cable 2.5 mm² (red)", cat: "ELECP", unit: "METER", cost: 3.5, min: 100, vendor: 1, main: 500, shop: 100 },
    { name: "Fluorescent tube 36W (old type)", cat: "ELECP", unit: "PCS", cost: 15, min: 0, vendor: 5, main: 4, inactive: true },
    // Fire & safety
    { name: "Fire panel battery 12V 7Ah", cat: "FIREP", unit: "PCS", cost: 75, min: 4, vendor: 3, brand: "Yuasa", pn: "NP7-12", fits: ["Fire Alarm Control Panel"], main: 6 },
    { name: "Smoke detector head", cat: "FIREP", unit: "PCS", cost: 120, min: 10, vendor: 3, brand: "Notifier", fits: ["Fire Alarm Control Panel"], main: 24 },
    { name: "Sprinkler head 68 °C", cat: "FIREP", unit: "PCS", cost: 45, min: 12, vendor: 3 },
    { name: "Emergency light battery 6V", cat: "FIREP", unit: "PCS", cost: 60, min: 10, vendor: 3, main: 30 },
    { name: "CO2 extinguisher refill 5 kg", cat: "FIREP", unit: "SET", cost: 90, min: 5, vendor: 3, main: 12 },
    // Plumbing
    { name: "Ball valve 1\" brass", cat: "PLMBP", unit: "PCS", cost: 65, min: 6, vendor: 2, main: 15 },
    { name: "Gate valve 2\"", cat: "PLMBP", unit: "PCS", cost: 180, min: 2, vendor: 2, main: 3 },
    { name: "Float switch", cat: "PLMBP", unit: "PCS", cost: 85, min: 2, vendor: 2, fits: ["Sump Pump"], main: 3 },
    { name: "Pump mechanical seal 25 mm", cat: "PLMBP", unit: "PCS", cost: 240, min: 2, vendor: 2, brand: "Grundfos", fits: ["Domestic Water Booster Pump", "Sump Pump"], main: 2 },
    { name: "PTFE thread tape", cat: "PLMBP", unit: "PCS", cost: 4.5, min: 50, vendor: 2, main: 200, shop: 40 },
    { name: "Drain cleaner", cat: "PLMBP", unit: "LITER", cost: 32, min: 10, vendor: 2, main: 20 },
    // Mechanical (elevators, generator, gym)
    { name: "Elevator door light curtain", cat: "MECHP", unit: "PCS", cost: 1850, min: 1, vendor: 4, brand: "Cedes", fits: ["Passenger Elevator 1", "Passenger Elevator 2"], main: 2 },
    { name: "Elevator guide shoe inserts", cat: "MECHP", unit: "SET", cost: 210, min: 2, vendor: 4, fits: ["Passenger Elevator 1", "Passenger Elevator 2"], main: 4 },
    { name: "Treadmill drive belt", cat: "MECHP", unit: "PCS", cost: 380, min: 1, brand: "Technogym", fits: ["Gym Treadmill"] },
    { name: "Generator oil filter", cat: "MECHP", unit: "PCS", cost: 140, min: 4, vendor: 1, brand: "Caterpillar", pn: "1R-0739", fits: ["Standby Generator"], main: 6 },
    { name: "Engine oil 15W-40", cat: "MECHP", unit: "LITER", cost: 24, min: 40, vendor: 1, brand: "Shell Rimula", fits: ["Standby Generator"], main: 60 },
    // Consumables
    { name: "Cleaning detergent", cat: "CONS", unit: "LITER", cost: 12, min: 20, shop: 15 },
    { name: "Cable ties (box of 100)", cat: "CONS", unit: "BOX", cost: 25, min: 5, vendor: 1, shop: 8 },
];

// Parts used on existing work orders: [WO number, part name, quantity] (issued from Main Store).
// WO-000011 is CANCELLED → its float switch was returned automatically (like the API).
const ISSUES: [string, string, number][] = [
    ["WO-000001", "AC run capacitor 45/5 µF", 1],
    ["WO-000001", "Refrigerant R-410A", 1.5],
    ["WO-000002", "Refrigerant R-134a", 4.5],
    ["WO-000002", "Chiller oil filter", 1],
    ["WO-000005", "Elevator door light curtain", 1],
    ["WO-000007", "LED tube 18W T8", 12],
    ["WO-000008", "AC filter 24×24 pleated", 8],
    ["WO-000011", "Float switch", 1],
    ["WO-000013", "Contactor 25A", 2],
    ["WO-000020", "Fire panel battery 12V 7Ah", 2],
    ["WO-000021", "Drain cleaner", 5],
];

// Work orders done by a vendor (external contractor): [WO number, vendor index]
const VENDOR_WORK_ORDERS: [string, number][] = [
    ["WO-000005", 4],
    ["WO-000010", 1],
    ["WO-000018", 0],
    ["WO-000019", 4],
];

async function seedParts(companyId: string) {
    const HOUR = 3_600_000;
    const admin = await prisma.user.findFirstOrThrow({ where: { companyId, email: "admin@ims.qa" }, select: { id: true, name: true } });
    const categories = await prisma.category.findMany({ where: { companyId, type: { in: ["PART", "WORK_ORDER"] } }, select: { id: true, type: true, code: true } });
    const categoryId = (type: CategoryType, code: string) => categories.find((c) => c.type === type && c.code === code)!.id;

    // Vendors
    const vendorIds: string[] = [];
    for (const [i, v] of VENDORS.entries()) {
        const created = await prisma.vendor.create({
            data: {
                companyId,
                vendorCode: `VEN-${String(i + 1).padStart(4, "0")}`,
                name: v.name,
                contactPerson: v.contact,
                phone: v.phone,
                email: v.email,
                crNumber: v.cr,
                address: v.address,
                status: v.inactive ? "INACTIVE" : "ACTIVE",
                services: { connect: v.services.map((code) => ({ id: categoryId("WORK_ORDER", code) })) },
            },
        });
        vendorIds.push(created.id);
    }

    // Stores
    const buildings = await prisma.building.findMany({
        where: { companyId },
        orderBy: { code: "asc" },
        select: { id: true, levels: { select: { id: true, code: true } }, units: { select: { id: true, number: true } } },
    });
    const storeIds: string[] = [];
    for (const s of STORES) {
        const b = buildings[s.building];
        const created = await prisma.store.create({
            data: {
                companyId,
                name: s.name,
                notes: s.notes,
                buildingId: b.id,
                levelId: b.levels.find((l) => l.code === s.level)?.id ?? null,
                unitId: s.unit ? (b.units.find((u) => u.number === s.unit)?.id ?? null) : null,
            },
        });
        storeIds.push(created.id);
    }
    const [MAIN, SHOP] = storeIds;
    const storeName = (id: string) => STORES[storeIds.indexOf(id)].name;

    // Parts (compatible assets by name, in every building that has them)
    const assets = await prisma.asset.findMany({ where: { companyId }, select: { id: true, name: true } });
    const parts: { id: string; code: string; seed: PartSeed }[] = [];
    for (const [i, p] of PARTS.entries()) {
        const created = await prisma.part.create({
            data: {
                companyId,
                partCode: `PRT-${String(i + 1).padStart(5, "0")}`,
                name: p.name,
                categoryId: categoryId("PART", p.cat),
                partNumber: p.pn ?? null,
                brand: p.brand ?? null,
                unit: p.unit,
                unitCost: p.cost,
                minQuantity: p.min,
                defaultVendorId: p.vendor === undefined ? null : vendorIds[p.vendor],
                status: p.inactive ? "INACTIVE" : "ACTIVE",
                compatibleAssets: { connect: assets.filter((a) => p.fits?.includes(a.name)).map((a) => ({ id: a.id })) },
            },
        });
        parts.push({ id: created.id, code: created.partCode, seed: p });
    }
    const partByName = (name: string) => parts.find((p) => p.seed.name === name)!;

    // Movements are built in date order with the same rules as the API (stock-math.ts), then saved at once
    const levels = new Map<string, StockLevels>(); // partId → quantity per store
    const movements: Prisma.PartMovementCreateManyInput[] = [];
    const move = (
        part: { id: string; seed: PartSeed },
        m: StockMove,
        at: Date,
        extra: { unitCost?: number; vendorId?: string | null; workOrderId?: string; workOrderPartId?: string; reference?: string; note?: string; by?: { id: string | null; name: string } } = {},
    ) => {
        const before = levels.get(part.id) ?? {};
        const after = applyMove(before, m);
        levels.set(part.id, after);
        const by = extra.by ?? { id: admin.id, name: admin.name };
        movements.push({
            companyId,
            type: m.type,
            partId: part.id,
            storeId: m.storeId,
            toStoreId: m.type === "TRANSFER" ? m.toStoreId : null,
            quantity: m.type === "ADJUST" ? m.newQuantity - (before[m.storeId] ?? 0) : m.quantity,
            balanceAfter: after[m.storeId] ?? 0,
            unitCost: extra.unitCost ?? part.seed.cost,
            vendorId: extra.vendorId ?? null,
            workOrderId: extra.workOrderId ?? null,
            workOrderPartId: extra.workOrderPartId ?? null,
            reference: extra.reference ?? null,
            note: extra.note ?? null,
            userId: by.id,
            actorName: by.name,
            createdAt: at,
        });
    };

    // Receipts 35–45 days ago (before every seeded work order), invoice numbers from the vendor
    parts.forEach((p, i) => {
        const vendorId = p.seed.vendor === undefined ? null : vendorIds[p.seed.vendor];
        const at = new Date(fromToday(-45 + (i % 10)).getTime() + 9 * HOUR);
        if (p.seed.main) move(p, { type: "RECEIVE", storeId: MAIN, quantity: p.seed.main }, at, { vendorId, reference: `INV-${2400 + i}` });
        if (p.seed.shop) move(p, { type: "RECEIVE", storeId: SHOP, quantity: p.seed.shop }, new Date(at.getTime() + HOUR), { vendorId, reference: `INV-${2500 + i}` });
    });
    // A transfer and a count correction (33 days ago)
    move(partByName("MCB 32A single pole"), { type: "TRANSFER", storeId: MAIN, toStoreId: SHOP, quantity: 5 }, new Date(fromToday(-33).getTime() + 11 * HOUR), { note: "Stock for the West Bay Plaza panels" });
    move(partByName("Cable 2.5 mm² (red)"), { type: "ADJUST", storeId: MAIN, newQuantity: 485 }, new Date(fromToday(-32).getTime() + 15 * HOUR), { note: "Monthly count: 15 m missing (offcuts)" });

    // Parts issued on existing work orders (cost frozen on the line); WO-000011 was cancelled → returned
    const workOrders = await prisma.workOrder.findMany({
        where: { companyId, woNumber: { in: ISSUES.map(([wo]) => wo) } },
        select: { id: true, woNumber: true, status: true, createdAt: true, startedAt: true, assignees: { select: { name: true, user: { select: { id: true } } } } },
    });
    let issued = 0;
    for (const [n, [woNumber, partName, quantity]] of ISSUES.entries()) {
        const wo = workOrders.find((w) => w.woNumber === woNumber)!;
        const part = partByName(partName);
        const worker = wo.assignees[0] ? { id: wo.assignees[0].user?.id ?? null, name: wo.assignees[0].name } : { id: admin.id, name: admin.name };
        const at = new Date((wo.startedAt ?? wo.createdAt).getTime() + (2 + n % 3) * HOUR);
        const cancelled = wo.status === "CANCELLED";

        const line = await prisma.workOrderPart.create({
            data: {
                companyId,
                workOrderId: wo.id,
                partId: part.id,
                storeId: MAIN,
                quantity,
                returnedQuantity: cancelled ? quantity : 0,
                unitCost: part.seed.cost,
                issuedAt: at,
                issuedById: worker.id,
                issuedByName: worker.name,
            },
        });
        const unit = UNIT_LABEL[part.seed.unit];
        move(part, { type: "ISSUE", storeId: MAIN, quantity }, at, { workOrderId: wo.id, workOrderPartId: line.id, by: worker });
        await prisma.workOrderActivity.create({
            data: { workOrderId: wo.id, type: "UPDATED", message: `Issued ${quantity} ${unit} ${part.code} ${partName} from ${storeName(MAIN)}`, userId: worker.id, actorName: worker.name, createdAt: at },
        });
        if (cancelled) {
            const back = new Date(at.getTime() + HOUR);
            move(part, { type: "RETURN", storeId: MAIN, quantity }, back, { workOrderId: wo.id, workOrderPartId: line.id, note: `${woNumber} cancelled` });
            await prisma.workOrderActivity.create({
                data: { workOrderId: wo.id, type: "UPDATED", message: `Returned to stock (cancelled): ${quantity} ${unit} ${part.code}`, userId: admin.id, actorName: admin.name, createdAt: back },
            });
        }
        issued++;
    }

    // Save the history and the final quantities
    await prisma.partMovement.createMany({ data: movements });
    const stock: Prisma.PartStockCreateManyInput[] = [];
    for (const [partId, perStore] of levels) {
        for (const [storeId, quantity] of Object.entries(perStore)) stock.push({ companyId, partId, storeId, quantity });
    }
    await prisma.partStock.createMany({ data: stock });

    // Work orders done by vendors
    for (const [woNumber, vendor] of VENDOR_WORK_ORDERS) {
        await prisma.workOrder.updateMany({ where: { companyId, woNumber }, data: { vendorId: vendorIds[vendor] } });
    }

    return { vendors: VENDORS.length, stores: STORES.length, parts: PARTS.length, issued };
}

// Run, then always close the connection
main()
    .catch((e) => {
        console.error(e);
        process.exit(1);
    })
    .finally(() => prisma.$disconnect());

// ---------- Tenant appointments (Step 35, Maintenance module) ----------

// A Doha time n days from today ("14:00") → instant (Qatar has no summer time)
const dohaAt = (days: number, hhmm: string) => {
    const [h, m] = hhmm.split(":").map(Number);
    return new Date(zonedMidnight(isoDate(fromToday(days)), "Asia/Qatar").getTime() + (h * 60 + m) * 60_000);
};

// One appointment step (AppointmentEvent) as the seed writes it
type VisitStep = {
    type: "CREATED" | "PROPOSED" | "CONFIRMED" | "RESCHEDULED" | "CHANGE_REQUESTED" | "DONE" | "NO_ACCESS" | "CANCELLED";
    at: Date;
    by: "office" | "resident" | "system";
    window?: [Date, Date];
    from?: [Date, Date];
    note?: string;
};

// The demo visits: PPM-0009 on the resident login's unit + 4 manual work orders in Pearl Tower (Rajesh Kumar)
async function seedAppointments(companyId: string, resident: ResidentLogin) {
    const HOUR = 3_600_000;
    const admin = await prisma.user.findFirstOrThrow({ where: { companyId, email: "admin@ims.qa" }, select: { id: true, name: true } });
    const rajesh = await prisma.staff.findFirstOrThrow({ where: { companyId, employeeId: "EMP-0001" }, select: { id: true, name: true, user: { select: { id: true, name: true } } } });
    const tech = rajesh.user!;
    const pm = await prisma.category.findFirstOrThrow({ where: { companyId, type: "PM", code: "PSERV" }, select: { id: true } });
    const serv = await prisma.category.findFirst({ where: { companyId, type: "WORK_ORDER", code: "SERV" }, select: { id: true } });
    const repair = await prisma.category.findFirst({ where: { companyId, type: "WORK_ORDER", code: "REP" }, select: { id: true } });

    // Three other occupied units of Pearl Tower with a current Master Tenant or Owner (open stay, ACTIVE)
    const stays = await prisma.residentStay.findMany({
        where: { companyId, buildingId: resident.buildingId, movedOutOn: null, type: { in: ["master_tenant", "owner"] }, unitId: { not: resident.unitId }, resident: { status: "ACTIVE" } },
        orderBy: [{ type: "asc" }, { unitId: "asc" }],
        select: { residentId: true, residentName: true, unitId: true, unit: { select: { levelId: true, number: true } } },
    });
    const otherUnits = [...new Map(stays.map((st) => [st.unitId, st])).values()].slice(0, 3);
    if (otherUnits.length < 3) throw new Error("Seed: Pearl Tower needs 3 occupied units for the appointment examples");

    const used = await prisma.workOrder.findMany({ where: { companyId }, select: { woNumber: true } });
    let woCounter = Math.max(0, ...used.map((w) => Number(w.woNumber.slice(3))));
    let appointments = 0;
    let workOrders = 0;

    // A work order in a unit (Rajesh assigned) with its timeline
    const workOrder = async (o: {
        title: string;
        unitId: string;
        levelId: string;
        status: WorkOrderStatus;
        due: number | Date; // days from today, or a PPM due date
        created: number;
        categoryId?: string | null;
        ppm?: { planId: string; planNumber: string };
        activity: [Prisma.WorkOrderActivityCreateWithoutWorkOrderInput["type"], string, Date, "office" | "tech" | "system"][];
    }) => {
        const woNumber = `WO-${String(++woCounter).padStart(6, "0")}`;
        const due = typeof o.due === "number" ? fromToday(o.due) : o.due;
        const createdAt = new Date(fromToday(o.created).getTime() + 6 * HOUR);
        const finished = o.status === "COMPLETED" || o.status === "CLOSED";
        const actor = (who: "office" | "tech" | "system") => (who === "office" ? admin : who === "tech" ? tech : null);
        workOrders++;
        return prisma.workOrder.create({
            data: {
                companyId,
                woNumber,
                title: o.title,
                categoryId: o.categoryId ?? null,
                priority: "MEDIUM",
                status: o.status,
                buildingId: resident.buildingId,
                levelId: o.levelId,
                unitId: o.unitId,
                dueDate: due,
                createdAt,
                startedAt: o.status === "OPEN" ? null : new Date(createdAt.getTime() + 26 * HOUR),
                completedAt: finished ? new Date(createdAt.getTime() + 28 * HOUR) : null,
                completionNotes: finished ? "Filters cleaned, unit working normally" : null,
                createdById: o.ppm ? null : admin.id,
                ppmPlanId: o.ppm?.planId ?? null,
                ppmKey: o.ppm ? `${o.ppm.planId}:${isoDate(due)}:-` : null,
                assignees: { connect: { id: rajesh.id } },
                activity: {
                    create: [
                        { type: "CREATED", message: o.ppm ? `Created ${woNumber} from PPM plan ${o.ppm.planNumber} (due ${isoDate(due)})` : `Created ${woNumber}`, createdAt, actorName: o.ppm ? "System" : admin.name, ...(o.ppm ? {} : { user: { connect: { id: admin.id } } }) },
                        { type: "ASSIGNED", message: `Assigned to ${rajesh.name}`, createdAt, actorName: o.ppm ? "System" : admin.name },
                        ...o.activity.map(([type, message, at, who]) => ({ type, message, createdAt: at, actorName: actor(who)?.name ?? "System", ...(actor(who) ? { user: { connect: { id: actor(who)!.id } } } : {}) })),
                    ],
                },
            },
            select: { id: true, woNumber: true },
        });
    };

    // An appointment with its steps; the row's fields follow the last step
    const visit = async (o: {
        workOrderId: string;
        unitId: string;
        contact: { id: string | null; name: string };
        status: "TO_BOOK" | "PROPOSED" | "CONFIRMED" | "DONE" | "NO_ACCESS" | "CANCELLED";
        window?: [Date, Date];
        steps: VisitStep[];
        notes?: string;
        residentNote?: string;
        outcomeNote?: string;
    }) => {
        const who = (by: VisitStep["by"]) =>
            by === "office" ? { actorType: "OFFICE" as const, actorId: admin.id, actorName: admin.name }
            : by === "resident" ? { actorType: "RESIDENT" as const, actorId: resident.userId, actorName: o.contact.name }
            : { actorType: "SYSTEM" as const, actorId: null, actorName: "System" };
        const booked = o.steps.filter((st) => st.type === "PROPOSED" || st.type === "RESCHEDULED" || (st.type === "CONFIRMED" && st.window)).at(-1);
        const confirmed = o.status === "CONFIRMED" || o.status === "DONE" ? o.steps.filter((st) => st.type === "CONFIRMED").at(-1) : undefined;
        const last = o.steps[o.steps.length - 1];
        const final = o.status === "DONE" || o.status === "NO_ACCESS" || o.status === "CANCELLED";
        appointments++;
        await prisma.appointment.create({
            data: {
                companyId,
                workOrderId: o.workOrderId,
                buildingId: resident.buildingId,
                unitId: o.unitId,
                contactResidentId: o.contact.id,
                contactName: o.contact.name,
                status: o.status,
                startsAt: o.window?.[0] ?? null,
                endsAt: o.window?.[1] ?? null,
                notes: o.notes ?? null,
                residentNote: o.residentNote ?? null,
                changeRequested: !!o.residentNote && o.status === "TO_BOOK",
                outcomeNote: o.outcomeNote ?? null,
                rescheduleCount: o.steps.filter((st) => st.type === "RESCHEDULED").length,
                ...(booked && o.window ? { bookedById: admin.id, bookedByName: admin.name, bookedAt: booked.at } : {}),
                ...(confirmed ? { confirmedById: who(confirmed.by).actorId, confirmedByName: who(confirmed.by).actorName, confirmedAt: confirmed.at, confirmedVia: confirmed.by === "resident" ? ("RESIDENT" as const) : ("OFFICE" as const) } : {}),
                closedAt: final ? last.at : null,
                createdAt: o.steps[0].at,
                events: {
                    create: o.steps.map((st) => ({
                        companyId,
                        type: st.type,
                        at: st.at,
                        note: st.note ?? null,
                        startsAt: st.window?.[0] ?? null,
                        endsAt: st.window?.[1] ?? null,
                        fromStartsAt: st.from?.[0] ?? null,
                        fromEndsAt: st.from?.[1] ?? null,
                        ...who(st.by),
                    })),
                },
            },
        });
    };

    const me = { id: resident.id, name: resident.name };
    const [noAccessUnit, todayUnit, toBookUnit] = otherUnits;
    const contactOf = (st: (typeof otherUnits)[number]) => ({ id: st.residentId, name: st.residentName });

    // ---------- PPM-0009: quarterly AC service in the resident login's unit, "needs a tenant appointment" ----------
    // Due dates from the API's own schedule maths: the first one 85 days ago, the next one in about a week
    const schedule = { frequencyUnit: "MONTH" as const, interval: 3, startDate: fromToday(-85) };
    const plan = await prisma.ppmPlan.create({
        data: {
            companyId,
            planNumber: `PPM-${String(PPM_PLANS.length + 1).padStart(4, "0")}`,
            title: "Quarterly apartment AC service",
            description: "Split-unit filters and drain line — the technician needs access to the apartment.",
            categoryId: pm.id,
            workOrderCategoryId: serv?.id ?? null,
            priority: "MEDIUM",
            buildingId: resident.buildingId,
            levelId: resident.levelId,
            unitId: resident.unitId,
            assignmentMode: "STAFF",
            estimatedMinutes: 60,
            frequencyUnit: "MONTH",
            interval: 3,
            startDate: schedule.startDate,
            leadDays: 7,
            nextDueDate: occurrence(schedule, 2),
            needsAppointment: true,
            lastRunAt: new Date(fromToday(-2).getTime() + 6 * HOUR),
            createdById: admin.id,
            createdAt: new Date(fromToday(-90).getTime() + 8 * HOUR),
            assignees: { connect: { id: rajesh.id } },
            tasks: { create: ["Clean the filters", "Flush the drain line", "Check the outlet temperature"].map((title, sortOrder) => ({ title, sortOrder })) },
        },
        select: { id: true, planNumber: true, title: true },
    });
    const ppm = { planId: plan.id, planNumber: plan.planNumber };

    // Last quarter: visit agreed by the resident, done, work order completed
    const doneWindow: [Date, Date] = [dohaAt(-84, "09:00"), dohaAt(-84, "11:00")];
    const past = await workOrder({ title: plan.title, unitId: resident.unitId, levelId: resident.levelId, status: "COMPLETED", due: occurrence(schedule, 0), created: -92, categoryId: serv?.id, ppm,
        activity: [["UPDATED", `Tenant appointment to book with ${me.name}`, new Date(fromToday(-92).getTime() + 6 * HOUR), "system"]] });
    await visit({ workOrderId: past.id, unitId: resident.unitId, contact: me, status: "DONE", window: doneWindow, steps: [
        { type: "CREATED", at: new Date(fromToday(-92).getTime() + 6 * HOUR), by: "system", note: `From the PPM plan — contact: ${me.name}` },
        { type: "PROPOSED", at: new Date(fromToday(-90).getTime() + 7 * HOUR), by: "office", window: doneWindow },
        { type: "CONFIRMED", at: new Date(fromToday(-89).getTime() + 15 * HOUR), by: "resident", window: doneWindow },
        { type: "DONE", at: new Date(doneWindow[1].getTime() + HOUR), by: "office", window: doneWindow },
    ] });

    // This quarter: a time proposed for in 3 days — the resident can confirm it in "My appointments"
    const nextWindow: [Date, Date] = [dohaAt(3, "09:00"), dohaAt(3, "11:00")];
    const current = await workOrder({ title: plan.title, unitId: resident.unitId, levelId: resident.levelId, status: "OPEN", due: occurrence(schedule, 1), created: -2, categoryId: serv?.id, ppm,
        activity: [["UPDATED", `Tenant appointment to book with ${me.name}`, new Date(fromToday(-2).getTime() + 6 * HOUR), "system"],
                   ["UPDATED", `Tenant visit proposed: ${isoDate(fromToday(3))} 09:00–11:00`, new Date(fromToday(-1).getTime() + 7 * HOUR), "office"]] });
    await visit({ workOrderId: current.id, unitId: resident.unitId, contact: me, status: "PROPOSED", window: nextWindow, steps: [
        { type: "CREATED", at: new Date(fromToday(-2).getTime() + 6 * HOUR), by: "system", note: `From the PPM plan — contact: ${me.name}` },
        { type: "PROPOSED", at: new Date(fromToday(-1).getTime() + 7 * HOUR), by: "office", window: nextWindow },
    ] });

    // ---------- Resident asked for another time (manual repair in the same unit) ----------
    const askedWindow: [Date, Date] = [dohaAt(2, "16:00"), dohaAt(2, "18:00")];
    const sink = await workOrder({ title: "Kitchen sink draining slowly", unitId: resident.unitId, levelId: resident.levelId, status: "OPEN", due: 6, created: -3, categoryId: repair?.id,
        activity: [["UPDATED", `${me.name} (resident) asked for another time: Not available that evening — any morning next week please`, new Date(fromToday(-1).getTime() + 18 * HOUR), "system"]] });
    await visit({ workOrderId: sink.id, unitId: resident.unitId, contact: me, status: "TO_BOOK", residentNote: "Not available that evening — any morning next week please", steps: [
        { type: "CREATED", at: new Date(fromToday(-3).getTime() + 7 * HOUR), by: "office", note: `Contact: ${me.name}` },
        { type: "PROPOSED", at: new Date(fromToday(-3).getTime() + 7 * HOUR + 60_000), by: "office", window: askedWindow },
        { type: "CHANGE_REQUESTED", at: new Date(fromToday(-1).getTime() + 18 * HOUR), by: "resident", from: askedWindow, note: "Not available that evening — any morning next week please" },
    ] });

    // ---------- No access yesterday → work order on hold, a new visit to book ----------
    const missed: [Date, Date] = [dohaAt(-1, "10:00"), dohaAt(-1, "12:00")];
    const leak = await workOrder({ title: "AC water leak in the bedroom", unitId: noAccessUnit.unitId, levelId: noAccessUnit.unit.levelId, status: "ON_HOLD", due: 3, created: -4, categoryId: repair?.id,
        activity: [["STATUS_CHANGED", "Open → In Progress", new Date(fromToday(-1).getTime() + 7 * HOUR), "tech"],
                   ["STATUS_CHANGED", "In Progress → On Hold: No access — Nobody answered the door, phone switched off", new Date(missed[1].getTime()), "tech"]] });
    await visit({ workOrderId: leak.id, unitId: noAccessUnit.unitId, contact: contactOf(noAccessUnit), status: "NO_ACCESS", window: missed, outcomeNote: "Nobody answered the door, phone switched off", steps: [
        { type: "CREATED", at: new Date(fromToday(-4).getTime() + 7 * HOUR), by: "office", note: `Contact: ${noAccessUnit.residentName}` },
        { type: "CONFIRMED", at: new Date(fromToday(-4).getTime() + 8 * HOUR), by: "office", window: missed, note: "Agreed by phone" },
        { type: "NO_ACCESS", at: missed[1], by: "office", window: missed, note: "Nobody answered the door, phone switched off" },
    ] });
    await visit({ workOrderId: leak.id, unitId: noAccessUnit.unitId, contact: contactOf(noAccessUnit), status: "TO_BOOK", notes: "Call before 8 am or after 5 pm", steps: [
        { type: "CREATED", at: new Date(missed[1].getTime() + 60_000), by: "office", note: `New booking after no access on ${isoDate(fromToday(-1))}` },
    ] });

    // ---------- Confirmed for today (Rajesh Kumar's "My work" and the "Today's visits" widget) ----------
    const todayWindow: [Date, Date] = [dohaAt(0, "14:00"), dohaAt(0, "16:00")];
    const door = await workOrder({ title: "Balcony door lock stiff", unitId: todayUnit.unitId, levelId: todayUnit.unit.levelId, status: "OPEN", due: 1, created: -5, categoryId: repair?.id, activity: [] });
    await visit({ workOrderId: door.id, unitId: todayUnit.unitId, contact: contactOf(todayUnit), status: "CONFIRMED", window: todayWindow, steps: [
        { type: "CREATED", at: new Date(fromToday(-5).getTime() + 8 * HOUR), by: "office", note: `Contact: ${todayUnit.residentName}` },
        { type: "PROPOSED", at: new Date(fromToday(-5).getTime() + 8 * HOUR + 60_000), by: "office", window: [dohaAt(-2, "09:00"), dohaAt(-2, "10:00")] },
        { type: "RESCHEDULED", at: new Date(fromToday(-3).getTime() + 9 * HOUR), by: "office", from: [dohaAt(-2, "09:00"), dohaAt(-2, "10:00")], window: todayWindow, note: "Agreed by phone — resident travelling" },
        { type: "CONFIRMED", at: new Date(fromToday(-3).getTime() + 9 * HOUR + 60_000), by: "office", window: todayWindow, note: "Agreed by phone" },
    ] });

    // ---------- A fresh visit to book ----------
    const paint = await workOrder({ title: "Bathroom ceiling paint peeling", unitId: toBookUnit.unitId, levelId: toBookUnit.unit.levelId, status: "OPEN", due: 10, created: -1, categoryId: repair?.id, activity: [] });
    await visit({ workOrderId: paint.id, unitId: toBookUnit.unitId, contact: contactOf(toBookUnit), status: "TO_BOOK", steps: [
        { type: "CREATED", at: new Date(fromToday(-1).getTime() + 9 * HOUR), by: "office", note: `Contact: ${toBookUnit.residentName}` },
    ] });

    return { appointments, workOrders };
}

// ---------- DLP tracking (Step 36, Maintenance module) ----------

// The same date n months earlier (end date → handover date of a 12-month DLP)
const monthsBefore = (d: Date, months: number) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - months, d.getUTCDate()));

type DefectSeed = {
    title: string;
    description: string;
    cat: string; // DEFECT category code
    severity: "LOW" | "MEDIUM" | "HIGH" | "CRITICAL";
    place: { buildingId: string; levelId: string | null; unitId: string | null };
    source: "STAFF" | "RESIDENT" | "INSPECTION";
    reporter: { name: string; staffId?: string; residentId?: string };
    reported: number; // days from today (≤ 0)
    status: "REPORTED" | "ELIGIBLE" | "NOT_ELIGIBLE" | "SENT" | "INSPECTED" | "RECTIFIED" | "REOPENED" | "CLOSED" | "CONVERTED" | "CANCELLED";
    rule: { eligible: boolean; reason: string }; // what the DLP rule said (the API computes the same)
    decision?: { eligible: boolean; periodId: string | null; override?: string; reason?: string }; // assessed
    contractor?: { vendorId: string; sent: number; target: number }; // sent (days from today)
    rectified?: number;
    closed?: number;
    reopenCount?: number;
    backCharge?: boolean;
    workOrderId?: string;
    timeline: [("CREATED" | "UPDATED" | "STATUS_CHANGED" | "INSPECTION" | "COMMENT"), string, number, "office" | "tech" | "system"][]; // type, message, day, who
};

async function seedDlp(companyId: string, resident: ResidentLogin) {
    const HOUR = 3_600_000;
    const at = (days: number, hour = 9) => new Date(fromToday(days).getTime() + (hour - 3) * HOUR); // Doha office hours
    const admin = await prisma.user.findFirstOrThrow({ where: { companyId, email: "admin@ims.qa" }, select: { id: true, name: true } });
    const rajesh = await prisma.staff.findFirstOrThrow({ where: { companyId, employeeId: "EMP-0001" }, select: { id: true, name: true, userId: true } });
    const pearl = await prisma.building.findFirstOrThrow({ where: { companyId, code: "BLD-001" }, select: { id: true } });
    const lusail = await prisma.building.findFirstOrThrow({ where: { companyId, code: "BLD-003" }, select: { id: true } });
    const cat = async (code: string) => (await prisma.category.findFirstOrThrow({ where: { companyId, type: "DEFECT", code }, select: { id: true } })).id;
    const woCat = await prisma.category.findFirst({ where: { companyId, type: "WORK_ORDER", code: "REP" }, select: { id: true } });

    // ---------- Contractors: a new main contractor + the HVAC vendor as Lusail's MEP subcontractor ----------
    const vendorCodes = await prisma.vendor.findMany({ where: { companyId }, select: { vendorCode: true } });
    const services = await prisma.category.findMany({ where: { companyId, type: "WORK_ORDER", code: { in: ["REP", "INSP"] } }, select: { id: true } });
    const main = await prisma.vendor.create({
        data: {
            companyId,
            vendorCode: `VEN-${String(vendorCodes.length + 1).padStart(4, "0")}`,
            name: "Qatar Building Contractors W.L.L.",
            contactPerson: "Khalid Al-Mansoori",
            phone: "+974 44412007",
            email: "dlp@qbc.qa",
            crNumber: "189012",
            address: "Lusail Expressway, Lusail",
            notes: "Main contractor of Pearl Tower — Defect Liability Period after handover",
            services: { connect: services },
        },
        select: { id: true, name: true },
    });
    const mep = await prisma.vendor.findFirstOrThrow({ where: { companyId, name: "Gulf Breeze HVAC Contracting" }, select: { id: true, name: true } });

    // ---------- Periods (relative to today: one ending soon, one ended but not closed) ----------
    const end1 = fromToday(50);
    const p1 = await prisma.dlpPeriod.create({
        data: {
            companyId,
            code: "DLP-0001",
            buildingId: pearl.id,
            vendorId: main.id,
            contractRef: "TOC-PRL-2025-001",
            handoverDate: monthsBefore(end1, 12),
            endDate: end1,
            retentionAmount: 450000,
            retentionNotes: "5 % of the contract — half released at handover, half after the end-of-DLP inspection",
            notes: "Whole building incl. common areas. Joint end-of-DLP inspection to plan before the end date.",
            createdById: admin.id,
        },
        select: { id: true },
    });
    const end2 = fromToday(-60);
    const lusailLevels = await prisma.level.findMany({ where: { buildingId: lusail.id, code: { in: ["01", "02", "03"] } }, select: { id: true } });
    await prisma.dlpPeriod.create({
        data: {
            companyId,
            code: "DLP-0002",
            buildingId: lusail.id,
            vendorId: mep.id,
            contractRef: "MEP-LR-2025-07",
            handoverDate: monthsBefore(end2, 12),
            endDate: end2,
            retentionAmount: 120000,
            retentionNotes: "MEP works, levels 01–03 — retention still held",
            createdById: admin.id,
            levels: { connect: lusailLevels },
        },
    });
    const covered = `Covered by DLP-0001 (${main.name}) until ${dayText(end1)}`;

    // ---------- Places: 8 apartments of Pearl Tower (not the resident's), the lobby, one Lusail unit on level 02 ----------
    const pearlUnits = await prisma.unit.findMany({
        where: { buildingId: pearl.id, category: "UNIT", type: "apartment", id: { not: resident.unitId } },
        orderBy: { number: "asc" },
        take: 8,
        select: { id: true, levelId: true },
    });
    const lobby = await prisma.unit.findFirstOrThrow({ where: { buildingId: pearl.id, number: "A-G01" }, select: { id: true, levelId: true } });
    const lusailUnit = await prisma.unit.findFirstOrThrow({ where: { buildingId: lusail.id, category: "UNIT", level: { code: "02" } }, orderBy: { number: "asc" }, select: { id: true, levelId: true } });
    const inPearl = (u: { id: string; levelId: string }) => ({ buildingId: pearl.id, levelId: u.levelId, unitId: u.id });

    // ---------- Work orders: one after the DLP ended (we fix it), one back-charge ----------
    const woUsed = await prisma.workOrder.findMany({ where: { companyId }, select: { woNumber: true } });
    let woCounter = Math.max(0, ...woUsed.map((w) => Number(w.woNumber.slice(3))));
    const workOrder = async (o: { title: string; place: DefectSeed["place"]; status: WorkOrderStatus; created: number; laborCost?: number; note: string }) => {
        const woNumber = `WO-${String(++woCounter).padStart(6, "0")}`;
        const createdAt = at(o.created, 10);
        const done = o.status === "COMPLETED";
        return prisma.workOrder.create({
            data: {
                companyId,
                woNumber,
                title: o.title,
                categoryId: woCat?.id ?? null,
                priority: "HIGH",
                status: o.status,
                ...o.place,
                dueDate: fromToday(o.created + 7),
                createdAt,
                startedAt: new Date(createdAt.getTime() + 24 * HOUR),
                completedAt: done ? new Date(createdAt.getTime() + 72 * HOUR) : null,
                completionNotes: done ? "Sealant replaced on all four sides, water test passed" : null,
                laborHours: o.laborCost ? 6 : null,
                laborCost: o.laborCost ?? null,
                createdById: admin.id,
                assignees: { connect: { id: rajesh.id } },
                activity: {
                    create: [
                        { type: "CREATED", message: `Created ${woNumber}`, createdAt, actorName: admin.name, user: { connect: { id: admin.id } } },
                        { type: "UPDATED", message: o.note, createdAt, actorName: admin.name, user: { connect: { id: admin.id } } },
                        { type: "ASSIGNED", message: `Assigned to ${rajesh.name}`, createdAt, actorName: admin.name },
                    ],
                },
            },
            select: { id: true, woNumber: true },
        });
    };
    const woLate = await workOrder({ title: "Replace leaking water heater", place: { buildingId: lusail.id, levelId: lusailUnit.levelId, unitId: lusailUnit.id }, status: "IN_PROGRESS", created: -18, note: "Created from defect DEF-000009" });
    const woCharge = await workOrder({ title: "Reseal window frame — rain ingress", place: inPearl(pearlUnits[7]), status: "COMPLETED", created: -12, laborCost: 850, note: `Created from defect DEF-000010 — back-charge to ${main.name}: contractor missed two fix-by dates` });

    // ---------- Defects (one per state; numbers in this order) ----------
    const office = "Office";
    const defects: DefectSeed[] = [
        {
            title: "Water seepage at bathroom ceiling",
            description: "Brown stain and dripping from the bathroom ceiling after the upstairs shower is used.",
            cat: "WATER", severity: "HIGH", place: { buildingId: resident.buildingId, levelId: resident.levelId, unitId: resident.unitId },
            source: "RESIDENT", reporter: { name: resident.name, residentId: resident.id }, reported: -2, status: "REPORTED", rule: { eligible: true, reason: covered },
            timeline: [["UPDATED", "Created from request (the resident's work request)", -1, "office"]],
        },
        {
            title: "Cracked floor tiles in the lobby",
            description: "Four floor tiles cracked near the main entrance, sharp edges.",
            cat: "FIN", severity: "MEDIUM", place: inPearl(lobby), source: "INSPECTION", reporter: { name: "Monthly building walk" }, reported: -5, status: "ELIGIBLE",
            rule: { eligible: true, reason: covered }, decision: { eligible: true, periodId: p1.id },
            timeline: [["STATUS_CHANGED", "Assessed: eligible under DLP-0001", -4, "office"]],
        },
        {
            title: "Kitchen sink drain leaking",
            description: "Water under the kitchen sink cabinet; the drain joint leaks.",
            cat: "PLMB", severity: "HIGH", place: inPearl(pearlUnits[0]), source: "STAFF", reporter: { name: rajesh.name, staffId: rajesh.id }, reported: -12, status: "SENT",
            rule: { eligible: true, reason: covered }, decision: { eligible: true, periodId: p1.id }, contractor: { vendorId: main.id, sent: -10, target: -3 },
            timeline: [["STATUS_CHANGED", "Assessed: eligible under DLP-0001", -11, "office"], ["STATUS_CHANGED", `Sent to ${main.name} (DLP-0001)`, -10, "office"]],
        },
        {
            title: "Bedroom AC not cooling — refrigerant leak",
            description: "Bedroom split unit blows warm air; technician found a refrigerant leak at the flare joint.",
            cat: "HVAC", severity: "CRITICAL", place: inPearl(pearlUnits[1]), source: "STAFF", reporter: { name: rajesh.name, staffId: rajesh.id }, reported: -7, status: "INSPECTED",
            rule: { eligible: true, reason: covered }, decision: { eligible: true, periodId: p1.id }, contractor: { vendorId: main.id, sent: -6, target: 3 },
            timeline: [["STATUS_CHANGED", `Sent to ${main.name} (DLP-0001)`, -6, "office"], ["INSPECTION", "Joint inspection — contractor to rectify. Flare joint leaking, unit to be re-gassed", -4, "office"]],
        },
        {
            title: "Balcony door not closing properly",
            description: "Sliding balcony door sticks and doesn't lock.",
            cat: "FACADE", severity: "MEDIUM", place: inPearl(pearlUnits[2]), source: "STAFF", reporter: { name: rajesh.name, staffId: rajesh.id }, reported: -22, status: "RECTIFIED",
            rule: { eligible: true, reason: covered }, decision: { eligible: true, periodId: p1.id }, contractor: { vendorId: main.id, sent: -20, target: -6 }, rectified: -8,
            timeline: [["STATUS_CHANGED", `Sent to ${main.name} (DLP-0001)`, -20, "office"], ["STATUS_CHANGED", "Rectified by the contractor — rollers and lock replaced", -8, "office"]],
        },
        {
            title: "Paint peeling in the level 05 corridor",
            description: "Paint peeling along 3 m of the corridor wall near the lift lobby.",
            cat: "FIN", severity: "LOW", place: { buildingId: pearl.id, levelId: pearlUnits[3].levelId, unitId: null }, source: "INSPECTION", reporter: { name: "Monthly building walk" }, reported: -45, status: "CLOSED",
            rule: { eligible: true, reason: covered }, decision: { eligible: true, periodId: p1.id }, contractor: { vendorId: main.id, sent: -42, target: -12 }, rectified: -14, closed: -13,
            timeline: [["STATUS_CHANGED", `Sent to ${main.name} (DLP-0001)`, -42, "office"], ["STATUS_CHANGED", "Rectified by the contractor", -14, "office"], ["STATUS_CHANGED", "Verified and closed", -13, "office"]],
        },
        {
            title: "Socket sparking in the living room",
            description: "Double socket sparks when a plug is inserted; breaker trips.",
            cat: "ELEC", severity: "CRITICAL", place: inPearl(pearlUnits[4]), source: "STAFF", reporter: { name: rajesh.name, staffId: rajesh.id }, reported: -16, status: "REOPENED",
            rule: { eligible: true, reason: covered }, decision: { eligible: true, periodId: p1.id }, contractor: { vendorId: main.id, sent: -15, target: 2 }, reopenCount: 1,
            timeline: [["STATUS_CHANGED", `Sent to ${main.name} (DLP-0001)`, -15, "office"], ["STATUS_CHANGED", "Rectified by the contractor", -13, "office"], ["STATUS_CHANGED", "Reopened — the socket still sparks · fix by the new date", -5, "office"]],
        },
        {
            title: "Scratches on kitchen cabinet doors",
            description: "Deep scratches on three kitchen cabinet doors.",
            cat: "FIN", severity: "LOW", place: inPearl(pearlUnits[5]), source: "STAFF", reporter: { name: rajesh.name, staffId: rajesh.id }, reported: -9, status: "NOT_ELIGIBLE",
            rule: { eligible: true, reason: covered }, decision: { eligible: false, periodId: null, override: "Damage caused by the tenant's movers on move-in day (photos in the move-in report)" },
            timeline: [["STATUS_CHANGED", "Assessed: not eligible (override)", -8, "office"]],
        },
        {
            title: "Water heater leaking",
            description: "Water heater tank leaking from the bottom seam.",
            cat: "PLMB", severity: "HIGH", place: { buildingId: lusail.id, levelId: lusailUnit.levelId, unitId: lusailUnit.id }, source: "STAFF", reporter: { name: rajesh.name, staffId: rajesh.id }, reported: -20, status: "CONVERTED",
            rule: { eligible: false, reason: `Reported after the DLP ended on ${dayText(end2)} (DLP-0002)` }, decision: { eligible: false, periodId: null, reason: `Reported after the DLP ended on ${dayText(end2)} (DLP-0002)` }, workOrderId: woLate.id,
            timeline: [["STATUS_CHANGED", "Assessed: not eligible", -19, "office"], ["STATUS_CHANGED", `Converted to work order ${woLate.woNumber}`, -18, "office"]],
        },
        {
            title: "Window sealant failure — rain ingress",
            description: "Rain water comes in around the bedroom window frame.",
            cat: "WATER", severity: "HIGH", place: inPearl(pearlUnits[7]), source: "INSPECTION", reporter: { name: "Rain check after the storm" }, reported: -35, status: "CONVERTED",
            rule: { eligible: true, reason: covered }, decision: { eligible: true, periodId: p1.id }, contractor: { vendorId: main.id, sent: -33, target: -23 }, backCharge: true, workOrderId: woCharge.id,
            timeline: [["STATUS_CHANGED", `Sent to ${main.name} (DLP-0001)`, -33, "office"], ["STATUS_CHANGED", `Converted to work order ${woCharge.woNumber} — back-charge to ${main.name}: contractor missed two fix-by dates`, -12, "office"]],
        },
    ];

    const actor = (who: "office" | "tech" | "system") => (who === "office" ? { userId: admin.id, actorName: admin.name } : who === "tech" ? { userId: rajesh.userId, actorName: rajesh.name } : { userId: null, actorName: "System" });
    const created: { id: string; defectNumber: string }[] = [];
    for (const [i, d] of defects.entries()) {
        const defectNumber = `DEF-${String(i + 1).padStart(6, "0")}`;
        const reportedOn = fromToday(d.reported);
        const createdAt = at(d.reported, 9);
        const row = await prisma.defect.create({
            data: {
                companyId,
                defectNumber,
                title: d.title,
                description: d.description,
                categoryId: await cat(d.cat),
                severity: d.severity,
                status: d.status,
                ...d.place,
                source: d.source,
                reporterStaffId: d.reporter.staffId ?? null,
                reporterResidentId: d.reporter.residentId ?? null,
                reporterName: d.reporter.name,
                reportedOn,
                reportedById: d.source === "RESIDENT" ? admin.id : (rajesh.userId ?? admin.id),
                ruleEligible: d.rule.eligible,
                ruleReason: d.rule.reason,
                eligible: d.decision ? d.decision.eligible : null,
                eligibilityOverridden: !!d.decision?.override,
                eligibilityReason: d.decision?.override ?? d.decision?.reason ?? null,
                assessedAt: d.decision ? at(d.reported + 1, 10) : null,
                assessedByName: d.decision ? admin.name : null,
                dlpPeriodId: d.decision?.periodId ?? null,
                vendorId: d.contractor?.vendorId ?? null,
                sentAt: d.contractor ? at(d.contractor.sent, 11) : null,
                targetDate: d.contractor ? fromToday(d.contractor.target) : null,
                rectifiedAt: d.rectified !== undefined ? at(d.rectified, 15) : null,
                rectificationNote: d.rectified !== undefined ? "Repaired by the contractor's team" : null,
                closedAt: d.closed !== undefined ? at(d.closed, 12) : null,
                closedByName: d.closed !== undefined ? admin.name : null,
                reopenCount: d.reopenCount ?? 0,
                backCharge: d.backCharge ?? false,
                workOrderId: d.workOrderId ?? null,
                createdAt,
                activity: {
                    create: [
                        { companyId, type: "CREATED", message: `Reported by ${d.reporter.name} — DLP check: ${d.rule.reason}`, createdAt, ...actor("office") },
                        ...d.timeline.map(([type, message, day, who]) => ({ companyId, type, message, createdAt: at(day, 12), ...actor(who) })),
                    ],
                },
            },
            select: { id: true, defectNumber: true },
        });
        created.push(row);
    }

    // The AC defect's joint inspection (contractor to rectify by the agreed date)
    await prisma.defectInspection.create({
        data: {
            companyId,
            defectId: created[3].id,
            inspectedOn: fromToday(-4),
            attendees: [`${rajesh.name} (IMS)`, `${office} — ${admin.name}`],
            contractorRep: "Eng. Samir Haddad (QBC)",
            findings: "Flare joint at the indoor unit leaking. Contractor to replace the joint and re-gas the unit.",
            agreedAction: "RECTIFY",
            targetDate: fromToday(3),
            recordedById: admin.id,
            recordedByName: admin.name,
        },
    });

    // The resident login's request, converted into DEF-000001 (they follow it on their request)
    const requests = await prisma.workRequest.findMany({ where: { companyId }, select: { requestNumber: true } });
    await prisma.workRequest.create({
        data: {
            companyId,
            requestNumber: `WR-${String(Math.max(0, ...requests.map((r) => Number(r.requestNumber.slice(3)))) + 1).padStart(6, "0")}`,
            title: defects[0].title,
            description: `${defects[0].description} It gets worse every week.`,
            priority: "HIGH",
            status: "CONVERTED",
            buildingId: resident.buildingId,
            levelId: resident.levelId,
            unitId: resident.unitId,
            requestedById: resident.userId,
            requesterName: resident.name,
            requesterResidentId: resident.id,
            reviewedById: admin.id,
            reviewedAt: at(-1, 10),
            defectId: created[0].id,
            createdAt: at(-2, 8),
        },
    });

    return { periods: 2, defects: created.length, workOrders: 2 };
}

// ---------- Facility Booking (Step 37, module "facilities") ----------

// Doha midnight of today + n, and an instant "HH:MM" on that day (the rules and the grid use the company time zone)
const FAC_TZ = "Asia/Qatar";
const dohaToday = () => new Intl.DateTimeFormat("en-CA", { timeZone: FAC_TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
const plusDays = (iso: string, n: number) => {
    const d = new Date(`${iso}T00:00:00.000Z`);
    d.setUTCDate(d.getUTCDate() + n);
    return d.toISOString().slice(0, 10);
};
const atDoha = (days: number, hhmm: string) => {
    const [h, m] = hhmm.split(":").map(Number);
    return new Date(zonedMidnight(plusDays(dohaToday(), days), FAC_TZ).getTime() + (h * 60 + m) * 60_000);
};

// 7 weekdays (Sunday first) with the same window; "fri" = another window on Friday
const week = (open: string, close: string, fri?: { open: string; close: string } | null) =>
    Array.from({ length: 7 }, (_, i) => (i === 5 && fri !== undefined ? fri : { open, close }));

type FacilityKey = "gym" | "pool" | "bbq" | "hall" | "tennis";
type BookingSeed = {
    facility: FacilityKey;
    who: "me" | "p1" | "p2" | "l1" | "l2"; // me = the resident login; p = Pearl Tower, l = Lusail residents
    day: number;
    start: string;
    end: string;
    status: "REQUESTED" | "CONFIRMED" | "COMPLETED" | "NO_SHOW" | "CANCELLED" | "REJECTED";
    guests?: number;
    office?: boolean; // booked by the office for the resident
    reason?: string; // reject / cancel reason
    byResident?: boolean; // cancelled by the resident
    closure?: boolean; // inside the Pool closure → flagged
    notes?: string;
};

const BOOKINGS: BookingSeed[] = [
    { facility: "gym", who: "me", day: 1, start: "18:00", end: "19:00", status: "CONFIRMED" },
    { facility: "gym", who: "p1", day: 1, start: "18:00", end: "19:00", status: "CONFIRMED", guests: 1 },
    { facility: "gym", who: "me", day: -1, start: "07:00", end: "08:00", status: "COMPLETED" },
    { facility: "gym", who: "p2", day: -3, start: "19:00", end: "20:00", status: "NO_SHOW" },
    { facility: "gym", who: "p1", day: 0, start: "21:00", end: "22:00", status: "CONFIRMED" },
    { facility: "pool", who: "p2", day: 2, start: "16:00", end: "17:30", status: "CONFIRMED", guests: 2 },
    { facility: "pool", who: "me", day: 4, start: "10:00", end: "11:00", status: "CANCELLED", byResident: true, reason: "Cancelled by the resident" },
    { facility: "pool", who: "p1", day: 5, start: "10:00", end: "11:00", status: "CONFIRMED", closure: true },
    { facility: "bbq", who: "me", day: 6, start: "18:00", end: "20:00", status: "REQUESTED", guests: 8, notes: "Birthday dinner" },
    { facility: "bbq", who: "p1", day: 3, start: "20:00", end: "22:00", status: "REQUESTED", guests: 6 },
    { facility: "bbq", who: "p2", day: 2, start: "16:00", end: "18:00", status: "REJECTED", reason: "The roof terrace is booked for façade cleaning that afternoon" },
    { facility: "bbq", who: "me", day: -2, start: "18:00", end: "20:00", status: "CONFIRMED", guests: 5 }, // over, outcome not marked
    { facility: "hall", who: "l1", day: 8, start: "16:00", end: "20:00", status: "CONFIRMED", guests: 40, office: true, notes: "Engagement party" },
    { facility: "hall", who: "l2", day: 10, start: "12:00", end: "16:00", status: "REQUESTED", guests: 25 },
    { facility: "hall", who: "l1", day: -1, start: "16:00", end: "20:00", status: "CANCELLED", reason: "Family event postponed (asked by phone)" },
    { facility: "tennis", who: "l2", day: -2, start: "07:00", end: "08:00", status: "COMPLETED", guests: 1 },
    { facility: "tennis", who: "l1", day: 1, start: "07:00", end: "08:00", status: "CONFIRMED", guests: 1 },
];

async function seedFacilities(companyId: string, resident: ResidentLogin) {
    const admin = await prisma.user.findFirstOrThrow({ where: { companyId, email: "admin@ims.qa" }, select: { id: true, name: true } });
    const pearl = await prisma.building.findFirstOrThrow({ where: { companyId, code: "BLD-001" }, select: { id: true } });
    const lusail = await prisma.building.findFirstOrThrow({ where: { companyId, code: "BLD-003" }, select: { id: true } });
    const level = async (buildingId: string, code: string) => (await prisma.level.findFirstOrThrow({ where: { buildingId, code }, select: { id: true } })).id;
    const gymArea = await prisma.unit.findFirstOrThrow({ where: { buildingId: pearl.id, number: "A-G02" }, select: { id: true, levelId: true } });
    const all = ["owner", "member", "master_tenant", "tenant_member"] as ResidentType[];
    const householders = ["owner", "master_tenant"] as ResidentType[];

    // ---------- Facilities (codes FAC-0001…) ----------
    const specs: (Prisma.FacilityUncheckedCreateInput & { key: FacilityKey })[] = [
        { key: "gym", companyId, code: "FAC-0001", name: "Gym", nameAr: "النادي الرياضي", kind: "GYM", buildingId: pearl.id, levelId: gymArea.levelId, unitId: gymArea.id, capacity: 10, maxGuests: 1, mode: "SLOTS", slotMinutes: 60, minMinutes: 60, maxMinutes: 120, openingHours: week("05:00", "23:00"), minNoticeHours: 0, maxAdvanceDays: 7, cancelCutoffHours: 2, maxPerDay: 1, maxPerWeek: 5, allowedTypes: all, requiresApproval: false, rulesText: "Towel and indoor shoes required. Children under 14 with an adult." },
        { key: "pool", companyId, code: "FAC-0002", name: "Swimming Pool", nameAr: "المسبح", kind: "POOL", buildingId: pearl.id, levelId: await level(pearl.id, "R"), capacity: 20, maxGuests: 3, mode: "FLEXIBLE", minMinutes: 30, maxMinutes: 180, openingHours: week("06:00", "21:00", { open: "13:00", close: "21:00" }), minNoticeHours: 1, maxAdvanceDays: 14, cancelCutoffHours: 4, maxPerDay: 1, allowedTypes: all, requiresApproval: false, rulesText: "No glass by the pool. Shower before swimming. No lifeguard on duty." },
        { key: "bbq", companyId, code: "FAC-0003", name: "BBQ Area", nameAr: "منطقة الشواء", kind: "BBQ", buildingId: pearl.id, levelId: await level(pearl.id, "R"), capacity: 1, maxGuests: 15, mode: "SLOTS", slotMinutes: 120, minMinutes: 120, maxMinutes: 240, openingHours: week("16:00", "24:00"), minNoticeHours: 24, maxAdvanceDays: 30, cancelCutoffHours: 48, maxPerWeek: 1, allowedTypes: householders, requiresApproval: true, deposit: 200, rulesText: "Leave the grill clean. Music off by 23:00. The deposit is returned after the inspection." },
        { key: "hall", companyId, code: "FAC-0004", name: "Function Hall", nameAr: "قاعة المناسبات", kind: "HALL", buildingId: lusail.id, levelId: await level(lusail.id, "G"), capacity: 1, maxGuests: 80, mode: "SLOTS", slotMinutes: 240, minMinutes: 240, maxMinutes: 480, openingHours: week("08:00", "24:00"), minNoticeHours: 72, maxAdvanceDays: 60, cancelCutoffHours: 72, maxPerWeek: 1, allowedTypes: householders, requiresApproval: true, fee: 500, deposit: 1000, rulesText: "Catering through approved vendors only. Decorations without nails or tape on the walls." },
        { key: "tennis", companyId, code: "FAC-0005", name: "Tennis Court", nameAr: "ملعب التنس", kind: "COURT", buildingId: lusail.id, levelId: await level(lusail.id, "G"), capacity: 1, maxGuests: 3, mode: "SLOTS", slotMinutes: 60, minMinutes: 60, maxMinutes: 120, openingHours: week("06:00", "22:00"), minNoticeHours: 0, maxAdvanceDays: 7, cancelCutoffHours: 6, maxPerDay: 1, allowedTypes: all, requiresApproval: false },
    ];
    const facilities = new Map<FacilityKey, { id: string; buildingId: string; fee: number | null; deposit: number | null; approval: boolean; name: string }>();
    for (const { key, ...data } of specs) {
        const f = await prisma.facility.create({ data: { ...data, createdById: admin.id }, select: { id: true, buildingId: true, name: true } });
        facilities.set(key, { ...f, fee: (data.fee as number | undefined) ?? null, deposit: (data.deposit as number | undefined) ?? null, approval: !!data.requiresApproval });
    }

    // ---------- Who books: the resident login + householders with an open stay in each building ----------
    const householdersOf = async (buildingId: string, skip: string[], take: number) =>
        prisma.resident.findMany({
            where: { companyId, buildingId, status: "ACTIVE", type: { in: householders }, id: { notIn: skip }, stays: { some: { movedOutOn: null } } },
            orderBy: { name: "asc" },
            take,
            select: { id: true, name: true, type: true, stays: { where: { movedOutOn: null }, select: { id: true, unitId: true } } },
        });
    const meRow = await prisma.resident.findUniqueOrThrow({ where: { id: resident.id }, select: { id: true, name: true, type: true, stays: { where: { movedOutOn: null }, select: { id: true, unitId: true } } } });
    const [p1, p2] = await householdersOf(pearl.id, [resident.id], 2);
    const [l1, l2, l3] = await householdersOf(lusail.id, [], 3);
    if (!p1 || !p2 || !l1 || !l2) throw new Error("Facility seed: Pearl Tower and Lusail Residence need 2 current owners / master tenants each");
    const people = { me: meRow, p1, p2, l1, l2 };

    // ---------- Pool closure in 5 days (whole day) ----------
    const pool = facilities.get("pool")!;
    await prisma.facilityClosure.create({
        data: { companyId, facilityId: pool.id, startsAt: atDoha(5, "00:00"), endsAt: atDoha(6, "00:00"), reason: "Pool maintenance — deep cleaning and water treatment", createdById: admin.id, createdByName: admin.name },
    });

    // ---------- Bookings (BKG-000001…) with their timeline ----------
    let n = 0;
    for (const b of BOOKINGS) {
        const f = facilities.get(b.facility)!;
        const who = people[b.who];
        const stay = who.stays[0];
        const startsAt = atDoha(b.day, b.start);
        const endsAt = atDoha(b.day, b.end);
        const createdAt = new Date(Math.min(startsAt.getTime(), Date.now()) - 3 * 86_400_000);
        const final = !["REQUESTED", "CONFIRMED"].includes(b.status);
        const decided = b.status !== "REQUESTED" && (f.approval || final) && !b.byResident;
        const booking = await prisma.facilityBooking.create({
            data: {
                companyId,
                code: `BKG-${String(++n).padStart(6, "0")}`,
                facilityId: f.id,
                buildingId: f.buildingId,
                unitId: stay.unitId,
                residentId: who.id,
                residentName: who.name,
                stayId: stay.id,
                startsAt,
                endsAt,
                day: new Date(`${plusDays(dohaToday(), b.day)}T00:00:00.000Z`),
                guests: b.guests ?? 0,
                pax: 1 + (b.guests ?? 0),
                notes: b.notes ?? null,
                status: b.status,
                fee: f.fee,
                deposit: f.deposit,
                source: b.office ? "OFFICE" : "RESIDENT",
                bookedById: b.office ? admin.id : null,
                bookedByName: b.office ? admin.name : who.name,
                ...(decided ? { decidedById: admin.id, decidedByName: admin.name, decidedAt: new Date(createdAt.getTime() + 86_400_000) } : {}),
                ...(b.byResident ? { decidedByName: who.name, decidedAt: new Date(createdAt.getTime() + 86_400_000) } : {}),
                reason: b.reason ?? null,
                closureFlag: !!b.closure,
                closureNote: b.closure ? "Pool maintenance — deep cleaning and water treatment" : null,
                closedAt: final ? (b.status === "COMPLETED" || b.status === "NO_SHOW" ? endsAt : new Date(createdAt.getTime() + 86_400_000)) : null,
                createdAt,
            },
            select: { id: true },
        });

        // Timeline: booked, then what happened
        const office = { actorType: "OFFICE" as const, actorId: admin.id, actorName: admin.name };
        const res = { actorType: "RESIDENT" as const, actorId: null, actorName: who.name };
        const events: Prisma.FacilityBookingEventCreateManyInput[] = [
            { companyId, bookingId: booking.id, type: "CREATED", note: f.approval && !b.office ? "Waiting for approval" : null, at: createdAt, ...(b.office ? office : res) },
        ];
        const later = (h: number) => new Date(createdAt.getTime() + h * 3_600_000);
        if (f.approval && !b.office && ["CONFIRMED", "COMPLETED", "NO_SHOW"].includes(b.status)) events.push({ companyId, bookingId: booking.id, type: "APPROVED", at: later(20), ...office });
        if (b.status === "REJECTED") events.push({ companyId, bookingId: booking.id, type: "REJECTED", note: b.reason, at: later(20), ...office });
        if (b.status === "CANCELLED") events.push({ companyId, bookingId: booking.id, type: "CANCELLED", note: b.reason, at: later(24), ...(b.byResident ? res : office) });
        if (b.status === "COMPLETED") events.push({ companyId, bookingId: booking.id, type: "COMPLETED", at: endsAt, ...office });
        if (b.status === "NO_SHOW") events.push({ companyId, bookingId: booking.id, type: "NO_SHOW", note: "Nobody came", at: endsAt, ...office });
        if (b.closure) events.push({ companyId, bookingId: booking.id, type: "CLOSURE_FLAGGED", note: "Closure: Pool maintenance — deep cleaning and water treatment", at: later(30), ...office });
        await prisma.facilityBookingEvent.createMany({ data: events });
    }

    // ---------- Blocked unit (defaulters hook): a third Lusail householder ----------
    if (l3) {
        await prisma.unitRestriction.create({ data: { companyId, unitId: l3.stays[0].unitId, kind: "FACILITY_BOOKING", source: "MANUAL", reason: "Service charges unpaid (Q3) — please contact the management office", createdById: admin.id, createdByName: admin.name } });
    }

    return { facilities: specs.length, bookings: BOOKINGS.length, mine: BOOKINGS.filter((b) => b.who === "me").length };
}

// ---------- Leasing & Contracts (Step 38, module "leasing") ----------
// Running leases are recorded on EXISTING seeded Master Tenants (the IMS onboarding case: the API's "Existing tenant"),
// so no resident is invented. The terminated lease never uses the resident login's unit or a unit with appointments /
// facility bookings / tenant members. Dates are relative to today in Doha (like the facility seed).

async function seedLeasing(companyId: string, resident: ResidentLogin) {
    const today = dohaToday();
    const day = (n: number) => new Date(`${plusDays(today, n)}T00:00:00.000Z`); // a @db.Date n days from today
    const ago = (n: number) => new Date(Date.now() - n * 86_400_000); // a timestamp n days ago
    const yearEnd = (start: number, months = 12) => {
        // last day of a term of N months starting n days from today (start + N months − 1 day)
        const s = new Date(`${plusDays(today, start)}T00:00:00.000Z`);
        const e = new Date(Date.UTC(s.getUTCFullYear(), s.getUTCMonth() + months, s.getUTCDate()));
        e.setUTCDate(e.getUTCDate() - 1);
        return e;
    };

    const admin = await prisma.user.findFirstOrThrow({ where: { companyId, email: "admin@ims.qa" }, select: { id: true, name: true } });
    const tech = await prisma.user.findFirstOrThrow({ where: { companyId, email: "rajesh.kumar@ims.qa" }, select: { id: true, name: true } });
    const pearl = await prisma.building.findFirstOrThrow({ where: { companyId, code: "BLD-001" }, select: { id: true, name: true } });
    const lusail = await prisma.building.findFirstOrThrow({ where: { companyId, code: "BLD-003" }, select: { id: true, name: true } });
    const who = { actorId: admin.id, actorName: admin.name };
    const event = (target: { enquiryId?: string; offerId?: string; contractId?: string }, type: "CREATED" | "STATUS_CHANGED" | "VIEWING" | "NOTE", message: string, at: Date, actor = who) =>
        prisma.leasingEvent.create({ data: { companyId, ...target, type, message, at, ...actor } });

    // ---------- Units that must stay out of the terminated lease (and of the vacant picks) ----------
    const busy = new Set<string>([resident.unitId]);
    for (const a of await prisma.appointment.findMany({ where: { companyId }, select: { unitId: true } })) busy.add(a.unitId);
    for (const b of await prisma.facilityBooking.findMany({ where: { companyId }, select: { unitId: true } })) busy.add(b.unitId);

    // Current Master Tenants (open stay) without tenant members, in Pearl Tower and Lusail Residence
    const masterTenants = await prisma.resident.findMany({
        where: { companyId, buildingId: { in: [pearl.id, lusail.id] }, type: "master_tenant", status: "ACTIVE", stays: { some: { movedOutOn: null } }, unitId: { notIn: [...busy] } },
        orderBy: [{ building: { code: "asc" } }, { name: "asc" }], // Pearl Tower first: its owner's invoices (Step 40) need its rent
        select: { id: true, name: true, phone: true, email: true, idType: true, idNumber: true, unitId: true, buildingId: true, unit: { select: { number: true } }, stays: { where: { movedOutOn: null }, select: { id: true, movedInOn: true } } },
    });
    const withoutMembers = [];
    for (const r of masterTenants) {
        const members = await prisma.resident.count({ where: { unitId: r.unitId, type: "tenant_member", status: { in: ["ACTIVE", "PENDING"] } } });
        if (!members) withoutMembers.push(r);
    }
    if (withoutMembers.length < 5) throw new Error(`Leasing seed: needs 5 current Master Tenants without members (found ${withoutMembers.length})`);
    const [mt1, mt2, mt3, mt4, mt5] = withoutMembers;

    // Vacant real units (nobody lives there) for offers / new leases / the vacancy report
    const vacant = await prisma.unit.findMany({
        where: { companyId, buildingId: { in: [pearl.id, lusail.id] }, category: "UNIT", occupied: false, id: { notIn: [...busy] }, residents: { none: { status: { in: ["ACTIVE", "PENDING"] } } } },
        orderBy: [{ buildingId: "asc" }, { number: "asc" }],
        take: 10,
        select: { id: true, number: true, buildingId: true, type: true },
    });
    if (vacant.length < 10) throw new Error(`Leasing seed: needs 10 vacant units in Pearl Tower / Lusail Residence (found ${vacant.length})`);
    const [v1, v2, v3, v4, v5, v6, v7, v8, off1, off2] = vacant;

    // ---------- Leasing data of the units (asking rent, furnishing, parking) ----------
    const asking = (u: { type: string }) => (u.type.includes("3") ? 14500 : u.type.includes("2") ? 11000 : u.type.includes("1") ? 8000 : 9500);
    const leasable = [...[v1, v2, v3, v4, v5, v6, v7, v8].map((u, i) => ({ u, leasable: true, i })), { u: off1, leasable: false, i: 8 }, { u: off2, leasable: false, i: 9 }];
    for (const { u, leasable: on, i } of leasable) {
        await prisma.leasableUnit.create({
            data: { companyId, unitId: u.id, leasable: on, askingRent: on ? asking(u) : null, furnishing: i % 3 === 0 ? "FURNISHED" : i % 3 === 1 ? "SEMI_FURNISHED" : "UNFURNISHED", parkingSpaces: i % 2 ? 2 : 1, notes: on ? null : "Owner-occupied / reserved — not for rent", updatedById: admin.id, updatedByName: admin.name },
        });
    }
    for (const r of [mt1, mt2, mt3, mt4, mt5]) {
        await prisma.leasableUnit.create({ data: { companyId, unitId: r.unitId, leasable: true, askingRent: 10500, furnishing: "SEMI_FURNISHED", parkingSpaces: 1, updatedById: admin.id, updatedByName: admin.name } });
    }

    // ---------- Parties (PTY-0001…) ----------
    let partyNo = 0;
    const party = (data: Omit<Prisma.LeasePartyUncheckedCreateInput, "companyId" | "code" | "createdByName">) =>
        prisma.leaseParty.create({ data: { ...data, companyId, code: `PTY-${String(++partyNo).padStart(4, "0")}`, createdById: admin.id, createdByName: admin.name }, select: { id: true, code: true, name: true } });
    const ownerCo = await party({ type: "COMPANY", name: "Al Mana Real Estate WLL", nameAr: "المانع للعقارات", crNumber: "54321", phone: "+974 44556677", email: "leasing@almana-re.qa", city: "Doha", zone: "63", street: "860", buildingNo: "12", contactName: "Hamad Al Mana", contactPhone: "+974 55667788", contactIdType: "QID", contactIdNumber: "27863400011" });
    const ownerPerson = await party({ type: "INDIVIDUAL", name: "Khalid Al-Thani", nameAr: "خالد آل ثاني", idType: "QID", idNumber: "26863400022", phone: "+974 66112233", email: "khalid.althani@example.qa" });
    const t1 = await party({ type: "INDIVIDUAL", name: "Omar Haddad", idType: "QID", idNumber: "28863400033", phone: "+974 55123987", email: "omar.haddad@example.qa" });
    const t2 = await party({ type: "INDIVIDUAL", name: "Priya Nair", idType: "Passport", idNumber: "N4455667", phone: "+974 33221144", email: "priya.nair@example.com" });
    const t3 = await party({ type: "INDIVIDUAL", name: "Youssef Benali", idType: "QID", idNumber: "29063400044", phone: "+974 77001122" });
    const tCo = await party({ type: "COMPANY", name: "Gulf Trading WLL", crNumber: "98765", phone: "+974 44009988", email: "admin@gulftrading.qa", contactName: "Sara Haddad", contactPhone: "+974 66123456", contactIdType: "Passport", contactIdNumber: "P7788990" });
    // The existing Master Tenants as parties (the API's "Existing tenant" makes / reuses the same)
    const mtParty = new Map<string, { id: string }>();
    for (const r of [mt1, mt2, mt3, mt4, mt5]) {
        mtParty.set(r.id, await party({ type: "INDIVIDUAL", name: r.name, phone: r.phone, email: r.email, idType: r.idType, idNumber: r.idNumber }));
    }
    const landlordOf = (buildingId: string) => (buildingId === pearl.id ? ownerCo : ownerPerson);

    // ---------- Enquiries (ENQ-000001…) with viewings and offers (OFR-000001…) ----------
    type OfferSeed = { unit: typeof v1; status: "DRAFT" | "PENDING_APPROVAL" | "APPROVED" | "ACCEPTED" | "REJECTED" | "CONTRACTED"; rent: number; start: number; valid: number; free?: number; note?: string };
    type EnquirySeed = {
        name: string;
        phone: string;
        building: typeof pearl;
        units: (typeof v1)[];
        source: "WALK_IN" | "PHONE" | "WEBSITE" | "AGENT" | "REFERRAL";
        agent?: string;
        status: "NEW" | "VIEWING" | "OFFERED" | "WON" | "LOST";
        daysAgo: number;
        budget?: number;
        party?: { id: string };
        viewing?: { unit: typeof v1; day: number; outcome?: "INTERESTED" | "NOT_INTERESTED" | "THINKING" };
        offer?: OfferSeed;
        lost?: string;
    };
    const ENQUIRIES: EnquirySeed[] = [
        { name: "Faisal Rahman", phone: "+974 55001001", building: pearl, units: [v7], source: "WALK_IN", status: "NEW", daysAgo: 1, budget: 9000 },
        { name: "Lina Saeed", phone: "+974 55001002", building: lusail, units: [], source: "WEBSITE", status: "NEW", daysAgo: 3, budget: 8000 },
        { name: "Daniel Okafor", phone: "+974 55001003", building: pearl, units: [v8], source: "AGENT", agent: "Doha Homes Brokers", status: "VIEWING", daysAgo: 6, viewing: { unit: v8, day: 1 } },
        { name: "Mariam Al-Sulaiti", phone: "+974 55001004", building: lusail, units: [v6], source: "REFERRAL", status: "VIEWING", daysAgo: 10, viewing: { unit: v6, day: -2, outcome: "THINKING" } },
        { name: "Ahmed Nasser", phone: "+974 55001005", building: pearl, units: [v3], source: "PHONE", status: "OFFERED", daysAgo: 12, viewing: { unit: v3, day: -8, outcome: "INTERESTED" }, offer: { unit: v3, status: "DRAFT", rent: 9500, start: 20, valid: 7 } },
        { name: "Youssef Benali", phone: "+974 77001122", building: v4.buildingId === pearl.id ? pearl : lusail, units: [v4], source: "WALK_IN", status: "OFFERED", daysAgo: 15, party: t3, viewing: { unit: v4, day: -10, outcome: "INTERESTED" }, offer: { unit: v4, status: "PENDING_APPROVAL", rent: asking(v4) - 500, start: 15, valid: 5, note: "Below the asking rent" } },
        { name: "Priya Nair", phone: "+974 33221144", building: v5.buildingId === pearl.id ? pearl : lusail, units: [v5], source: "WEBSITE", status: "OFFERED", daysAgo: 20, party: t2, viewing: { unit: v5, day: -16, outcome: "INTERESTED" }, offer: { unit: v5, status: "APPROVED", rent: asking(v5), start: 25, valid: 4 } },
        { name: "Gulf Trading WLL", phone: "+974 44009988", building: v6.buildingId === pearl.id ? pearl : lusail, units: [v2], source: "AGENT", agent: "Qatar Corporate Lettings", status: "OFFERED", daysAgo: 25, party: tCo, viewing: { unit: v2, day: -20, outcome: "INTERESTED" }, offer: { unit: v2, status: "ACCEPTED", rent: asking(v2), start: 30, valid: 10, free: 1 } },
        { name: "Omar Haddad", phone: "+974 55123987", building: v1.buildingId === pearl.id ? pearl : lusail, units: [v1], source: "REFERRAL", status: "WON", daysAgo: 35, party: t1, viewing: { unit: v1, day: -30, outcome: "INTERESTED" }, offer: { unit: v1, status: "CONTRACTED", rent: asking(v1), start: 10, valid: 7 } },
        { name: "Hassan Karimi", phone: "+974 55001010", building: pearl, units: [v7], source: "WALK_IN", status: "LOST", daysAgo: 40, viewing: { unit: v7, day: -36, outcome: "NOT_INTERESTED" }, lost: "Took a unit in another building" },
        { name: "Elena Petrova", phone: "+974 55001011", building: lusail, units: [v8], source: "WEBSITE", status: "LOST", daysAgo: 50, offer: { unit: v8, status: "REJECTED", rent: 7000, start: 5, valid: 3, note: "Far below the asking rent" }, lost: "Budget too low" },
    ];
    // An enquiry and its units must be in one building (the units above were picked per building)
    for (const e of ENQUIRIES) e.building = e.units[0] ? (e.units[0].buildingId === pearl.id ? pearl : lusail) : e.offer ? (e.offer.unit.buildingId === pearl.id ? pearl : lusail) : e.building;

    let enquiryNo = 0;
    let offerNo = 0;
    let contractedOffer: { id: string; code: string; unit: typeof v1; start: number; rent: number; partyId: string; enquiryCode: string } | null = null;
    let acceptedOffers = 0;
    for (const e of ENQUIRIES) {
        const createdAt = ago(e.daysAgo);
        const closed = e.status === "WON" || e.status === "LOST";
        const enquiry = await prisma.leaseEnquiry.create({
            data: {
                companyId,
                code: `ENQ-${String(++enquiryNo).padStart(6, "0")}`,
                buildingId: e.building.id,
                partyId: e.party?.id ?? null,
                prospectName: e.name,
                prospectPhone: e.phone,
                budgetMonthly: e.budget ?? null,
                source: e.source,
                agentName: e.agent ?? null,
                assignedToId: admin.id,
                assignedToName: admin.name,
                status: e.status,
                lostReason: e.lost ?? null,
                closedAt: closed ? ago(Math.max(1, e.daysAgo - 8)) : null,
                createdById: admin.id,
                createdByName: admin.name,
                createdAt,
                units: { connect: e.units.map((u) => ({ id: u.id })) },
            },
            select: { id: true, code: true },
        });
        await event({ enquiryId: enquiry.id }, "CREATED", `Enquiry from ${e.name}`, createdAt);
        if (e.viewing) {
            const at = atDoha(e.viewing.day, "17:00");
            await prisma.leaseViewing.create({ data: { companyId, enquiryId: enquiry.id, unitId: e.viewing.unit.id, at, outcome: e.viewing.outcome ?? null, createdById: admin.id, createdByName: admin.name } });
            await event({ enquiryId: enquiry.id }, "VIEWING", `Viewing of ${e.viewing.unit.number}${e.viewing.outcome ? "" : " planned"}`, e.viewing.day < 0 ? at : createdAt);
        }
        if (e.lost) await event({ enquiryId: enquiry.id }, "STATUS_CHANGED", `Lost: ${e.lost}`, ago(Math.max(1, e.daysAgo - 8)));
        if (!e.offer) continue;

        // The offer (12 months from its start)
        const o = e.offer;
        const submitted = o.status !== "DRAFT";
        const decided = ["APPROVED", "ACCEPTED", "REJECTED", "CONTRACTED"].includes(o.status);
        const offer = await prisma.leaseOffer.create({
            data: {
                companyId,
                code: `OFR-${String(++offerNo).padStart(6, "0")}`,
                enquiryId: enquiry.id,
                buildingId: o.unit.buildingId,
                unitId: o.unit.id,
                monthlyRent: o.rent,
                askingRent: submitted ? asking(o.unit) : null,
                paymentFrequency: "MONTHLY",
                chequeCount: 12,
                depositAmount: o.rent,
                freeMonths: o.free ?? 0,
                startDate: day(o.start),
                termMonths: 12,
                endDate: yearEnd(o.start),
                validUntil: day(o.valid),
                status: o.status,
                // Waiting offers were submitted by another user, so the admin can approve them (four-eyes)
                submittedById: submitted ? tech.id : null,
                submittedAt: submitted ? ago(Math.max(1, e.daysAgo - 4)) : null,
                decidedById: decided ? admin.id : null,
                decidedByName: decided ? admin.name : null,
                decidedAt: decided ? ago(Math.max(1, e.daysAgo - 5)) : null,
                decisionNote: o.status === "REJECTED" ? (o.note ?? "Rejected") : null,
                closedAt: ["REJECTED", "CONTRACTED"].includes(o.status) ? ago(Math.max(1, e.daysAgo - 6)) : null,
                createdById: admin.id,
                createdByName: admin.name,
                createdAt: ago(Math.max(1, e.daysAgo - 3)),
            },
            select: { id: true, code: true },
        });
        await event({ offerId: offer.id }, "CREATED", `Offer for ${o.unit.number}: QAR ${o.rent}/month, 12 months`, ago(Math.max(1, e.daysAgo - 3)));
        if (submitted) await event({ offerId: offer.id }, "STATUS_CHANGED", "Sent for approval", ago(Math.max(1, e.daysAgo - 4)), { actorId: tech.id, actorName: tech.name });
        if (decided) await event({ offerId: offer.id }, "STATUS_CHANGED", o.status === "REJECTED" ? `Rejected: ${o.note}` : "Approved", ago(Math.max(1, e.daysAgo - 5)));
        if (o.status === "ACCEPTED" || o.status === "CONTRACTED") {
            await event({ offerId: offer.id }, "STATUS_CHANGED", "Accepted by the prospect", ago(Math.max(1, e.daysAgo - 6)));
            acceptedOffers++;
        }
        if (o.status === "CONTRACTED") contractedOffer = { id: offer.id, code: offer.code, unit: o.unit, start: o.start, rent: o.rent, partyId: e.party!.id, enquiryCode: enquiry.code };
    }

    // ---------- Contracts: 8 tenant leases (LSE-000001…) + 2 management agreements (MGT-0001…) ----------
    let leaseNo = 0;
    type LeaseSeed = {
        unitId: string;
        buildingId: string;
        tenantPartyId: string;
        residentId?: string;
        status: "DRAFT" | "SIGNED" | "ACTIVE" | "RENEWED" | "TERMINATED";
        start: number; // days from today
        months?: number;
        rent: number;
        offerId?: string;
        renewalOfId?: string;
        endedOn?: number;
        endReason?: string;
        registered?: boolean;
    };
    const lease = async (l: LeaseSeed) => {
        const startDate = day(l.start);
        const endDate = yearEnd(l.start, l.months ?? 12);
        const active = l.status !== "DRAFT" && l.status !== "SIGNED";
        const c = await prisma.contract.create({
            data: {
                companyId,
                code: `LSE-${String(++leaseNo).padStart(6, "0")}`,
                kind: "TENANT_LEASE",
                status: l.status,
                offerId: l.offerId ?? null,
                buildingId: l.buildingId,
                ownerPartyId: landlordOf(l.buildingId).id,
                tenantPartyId: l.tenantPartyId,
                residentId: l.residentId ?? null,
                startDate,
                endDate,
                monthlyRent: l.rent,
                paymentFrequency: "MONTHLY",
                chequeCount: 12,
                depositAmount: l.rent,
                noticeMonths: 2,
                renewalTerms: "Renews for 12 months unless either side gives 2 months' notice",
                registrationNumber: l.registered === false ? null : `LR-${2026000 + leaseNo}`,
                registrationDate: l.registered === false ? null : startDate,
                signedOn: l.status === "DRAFT" ? null : day(Math.min(l.start, 0) - 5),
                activatedOn: active ? startDate : null,
                renewalOfId: l.renewalOfId ?? null,
                endedOn: l.endedOn !== undefined ? day(l.endedOn) : l.status === "RENEWED" ? endDate : null,
                endReason: l.endReason ?? null,
                createdById: admin.id,
                createdByName: admin.name,
                createdAt: ago(Math.max(1, -Math.min(l.start, 0) + 10)),
                units: { create: { companyId, unitId: l.unitId } },
            },
            select: { id: true, code: true },
        });
        // Timeline: drafted → signed → activated (+ the end)
        await event({ contractId: c.id }, "CREATED", "Lease drafted", ago(Math.max(1, -Math.min(l.start, 0) + 10)));
        if (l.status !== "DRAFT") await event({ contractId: c.id }, "STATUS_CHANGED", `Signed on ${plusDays(today, Math.min(l.start, 0) - 5)}`, ago(Math.max(1, -Math.min(l.start, 0) + 5)));
        if (active) await event({ contractId: c.id }, "STATUS_CHANGED", `Activated (moved in ${plusDays(today, l.start)})`, l.start <= 0 ? ago(Math.max(0, -l.start)) : ago(0));
        if (l.status === "TERMINATED") await event({ contractId: c.id }, "STATUS_CHANGED", `Terminated on ${plusDays(today, l.endedOn!)}: ${l.endReason} — moved out`, ago(-l.endedOn!));
        return c;
    };

    // Running leases on the existing Master Tenants: the resident's lease dates follow the contract (what activation does)
    const running = async (r: typeof mt1, start: number, months: number, rent: number) => {
        const c = await lease({ unitId: r.unitId, buildingId: r.buildingId, tenantPartyId: mtParty.get(r.id)!.id, residentId: r.id, status: "ACTIVE", start, months, rent });
        await prisma.resident.update({ where: { id: r.id }, data: { leaseStart: day(start), leaseEnd: yearEnd(start, months) } });
        return c;
    };
    await running(mt1, -240, 12, 10500);
    // Ends in 45 days (dashboard "≤ 60 days")
    await running(mt2, 45 - 364, 12, 9800);
    await running(mt3, -100, 24, 12000);

    // A renewal: the old lease RENEWED (ended 30 days ago), the renewal ACTIVE from the day after — the same tenant / stay
    const old = await lease({ unitId: mt4.unitId, buildingId: mt4.buildingId, tenantPartyId: mtParty.get(mt4.id)!.id, residentId: mt4.id, status: "RENEWED", start: -394, rent: 9500 });
    await event({ contractId: old.id }, "STATUS_CHANGED", "Renewed by the next lease", ago(29));
    await lease({ unitId: mt4.unitId, buildingId: mt4.buildingId, tenantPartyId: mtParty.get(mt4.id)!.id, residentId: mt4.id, status: "ACTIVE", start: -29, rent: 9900, renewalOfId: old.id });
    await prisma.resident.update({ where: { id: mt4.id }, data: { leaseStart: day(-29), leaseEnd: yearEnd(-29) } });

    // TERMINATED 20 days ago: the Master Tenant moved out (INACTIVE, stay closed), the unit is free again
    await lease({ unitId: mt5.unitId, buildingId: mt5.buildingId, tenantPartyId: mtParty.get(mt5.id)!.id, residentId: mt5.id, status: "TERMINATED", start: -200, rent: 8800, endedOn: -20, endReason: "Tenant relocated abroad (early termination, 2 months' notice given)" });
    await prisma.resident.update({ where: { id: mt5.id }, data: { status: "INACTIVE", leaseStart: day(-200), leaseEnd: yearEnd(-200) } });
    await prisma.residentStay.update({ where: { id: mt5.stays[0].id }, data: { movedOutOn: day(-20) } });
    const stillLiving = await prisma.resident.count({ where: { unitId: mt5.unitId, status: "ACTIVE" } });
    await prisma.unit.update({ where: { id: mt5.unitId }, data: { occupied: stillLiving > 0 } });

    // SIGNED from the accepted-offer chain (offer CONTRACTED, enquiry WON): starts in 10 days → "Starts in 10 days"
    const signed = await lease({ unitId: contractedOffer!.unit.id, buildingId: contractedOffer!.unit.buildingId, tenantPartyId: contractedOffer!.partyId, status: "SIGNED", start: contractedOffer!.start, rent: contractedOffer!.rent, offerId: contractedOffer!.id, registered: false });
    await event({ offerId: contractedOffer!.id }, "STATUS_CHANGED", `Contract ${signed.code} drafted`, ago(3));
    // A DRAFT typed in for a company tenant on another vacant unit
    await lease({ unitId: v7.id, buildingId: v7.buildingId, tenantPartyId: tCo.id, status: "DRAFT", start: 40, rent: asking(v7), registered: false });

    // ---------- Management agreements ----------
    const lusailUnits = await prisma.unit.findMany({ where: { buildingId: lusail.id, category: "UNIT", level: { code: { in: ["01", "02"] } } }, select: { id: true } });
    const mgt1 = await prisma.contract.create({
        data: {
            companyId, code: "MGT-0001", kind: "MANAGEMENT", status: "ACTIVE", buildingId: pearl.id, ownerPartyId: ownerCo.id,
            startDate: day(-300), endDate: yearEnd(-300, 36), feeType: "PERCENT", feeValue: 8, paymentFrequency: "MONTHLY",
            services: ["LEASING", "RENT_COLLECTION", "MAINTENANCE", "SECURITY", "CLEANING"], noticeMonths: 3, renewalTerms: "Renews for 3 years unless 3 months' notice",
            registrationNumber: null, signedOn: day(-310), activatedOn: day(-300), createdById: admin.id, createdByName: admin.name, createdAt: ago(320),
        },
        select: { id: true },
    });
    await event({ contractId: mgt1.id }, "CREATED", "Management agreement drafted for the whole building", ago(320));
    await event({ contractId: mgt1.id }, "STATUS_CHANGED", `Activated (started ${plusDays(today, -300)})`, ago(300));
    const mgt2 = await prisma.contract.create({
        data: {
            companyId, code: "MGT-0002", kind: "MANAGEMENT", status: "ACTIVE", buildingId: lusail.id, ownerPartyId: ownerPerson.id,
            startDate: day(-150), endDate: yearEnd(-150, 24), feeType: "FIXED", feeValue: 2500, paymentFrequency: "QUARTERLY",
            services: ["LEASING", "RENT_COLLECTION", "TENANT_RELATIONS"], noticeMonths: 2, signedOn: day(-160), activatedOn: day(-150),
            createdById: admin.id, createdByName: admin.name, createdAt: ago(170),
            units: { create: lusailUnits.map((u) => ({ companyId, unitId: u.id })) },
        },
        select: { id: true },
    });
    await event({ contractId: mgt2.id }, "CREATED", `Management agreement drafted for ${lusailUnits.length} unit(s) on levels 01–02`, ago(170));
    await event({ contractId: mgt2.id }, "STATUS_CHANGED", `Activated (started ${plusDays(today, -150)})`, ago(150));

    return { parties: partyNo, enquiries: enquiryNo, offers: offerNo, accepted: acceptedOffers, leases: leaseNo, agreements: 2, units: leasable.length + 5 };
}
