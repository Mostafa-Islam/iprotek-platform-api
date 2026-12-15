/**
 * File: src/leasing/contracts/contracts.service.spec.ts
 * Purpose: Unit tests of the lease → resident / stay hand-off in ContractsService (Step 38), with a fake Prisma:
 *          - activating a signed lease creates the Master Tenant through the CORE ResidentsService.create, in the SAME
 *            transaction, AFTER the overlap check (unit locked); a COMPANY tenant → its contact person
 *          - an existing Master Tenant / a renewal → only the lease dates (setLeaseDates); the renewed lease → RENEWED
 *          - before the start date → 400 and nothing changes; a draft → 409; registration required by the setting → 400
 *          - bad tenant details (core resident schema) → 400 naming the party
 *          - renewal: the resident must still be the unit's current Master Tenant (a new one moved in → 400, no resident → 400)
 *          - terminate → the core setStatus(INACTIVE, the end day, tx) ONLY for a current resident living in the contract's
 *            unit; moved out / moved to another unit / no resident → only the contract closes ("no longer lives in this unit")
 *          - "Existing tenant": a typed-in lease naming a current Master Tenant makes its tenant party from the resident
 *          - terminate answers { movedOut, message } so the page can say when only the contract closed
 *          - rent hooks (Step 39): activation generates the schedule after the lock and a renewal takes over the old deposit;
 *            the end cancels later installments (all in the same transaction)
 *          Run: npm test
 */
import { BadRequestException, ConflictException } from "@nestjs/common";
import type { AuditService } from "../../audit/audit.service.js";
import type { DataScopeService } from "../../auth/data-scope.js";
import type { StorageService } from "../../common/storage/storage.service.js";
import type { PrismaService } from "../../prisma/prisma.service.js";
import type { ResidentsService } from "../../residents/residents.service.js";
import type { SettingsService } from "../../settings/settings.service.js";
import type { OffersService } from "../offers/offers.service.js";
import type { CommissionsService } from "../commissions/commissions.service.js";
import type { ArrearsRestrictionService } from "../rent/arrears-restriction.service.js";
import type { DepositsService } from "../deposits/deposits.service.js";
import type { PartiesService } from "../parties/parties.service.js";
import type { RentLedgerService } from "../rent/rent-ledger.service.js";
import { createContractSchema } from "./contract.schema.js";
import { ContractsService } from "./contracts.service.js";
import type { HoldingsService } from "./holdings.service.js";

const TODAY = "2026-12-13";
const d = (iso: string) => new Date(`${iso}T00:00:00.000Z`);
const UNIT = "11111111-1111-4111-8111-111111111111"; // the core resident schema wants a real uuid

const LEASING_DEFAULTS = {
    offerApproval: "ALWAYS",
    fourEyes: true,
    defaultTermMonths: 12,
    defaultNoticeMonths: 2,
    defaultDepositMonths: 1,
    defaultChequeCount: 12,
    requireRegistrationToActivate: false,
    offerValidDays: 7,
    commissionBasis: "MONTHS_OF_RENT",
    commissionValue: 0.5,
    commissionPayer: "TENANT",
    commissionOnRenewal: false,
    commissionFourEyes: true,
};

// A signed lease of U-0301 from 1 Dec 2026 (the row as findVisible reads it)
const lease = (over: Record<string, unknown> = {}) => ({
    id: "k1",
    companyId: "c1",
    code: "LSE-000007",
    kind: "TENANT_LEASE",
    status: "SIGNED",
    offerId: null,
    buildingId: "b1",
    ownerPartyId: "p-owner",
    tenantPartyId: "p-tenant",
    residentId: null,
    renewalOfId: null,
    startDate: d("2026-12-01"),
    endDate: d("2027-11-30"),
    plannedEndDate: null,
    noticeGivenOn: null,
    activatedOn: null,
    endedOn: null,
    endReason: null,
    registrationNumber: "REG-123",
    registrationDate: d("2026-11-28"),
    updatedAt: new Date("2026-11-30T10:00:00Z"),
    units: [{ unit: { id: UNIT, number: "U-0301" } }],
    renewal: null,
    renewalOf: null,
    offer: null,
    resident: null,
    ...over,
});

const person = {
    id: "p-tenant",
    code: "PTY-0002",
    type: "INDIVIDUAL",
    name: "Ahmed Al-Kuwari",
    phone: "+974 55123456",
    email: "ahmed@example.qa",
    idType: "QID",
    idNumber: "28763412345",
    contactName: null,
    contactPhone: null,
    contactEmail: null,
    contactIdType: null,
    contactIdNumber: null,
};

// Fake Prisma + services; every call is written in `calls` (order checks); $transaction runs on the same fake
function setup(
    row = lease(),
    opts: { party?: Record<string, unknown>; resident?: Record<string, unknown> | null; renewed?: Record<string, unknown> | null; setting?: Record<string, unknown>; sameParty?: { id: string } | null } = {},
) {
    const calls: string[] = [];
    const track = <T>(name: string, value: T) => vi.fn(async (..._args: unknown[]): Promise<unknown> => (calls.push(name), value));
    const prisma = {
        contract: {
            findFirst: track("contract.findFirst", row),
            findUnique: track("contract.findUnique", opts.renewed ?? null),
            updateMany: track("contract.updateMany", { count: 1 }),
            create: track("contract.create", { id: "k-new", code: "LSE-000008" }),
        },
        leaseParty: {
            findUniqueOrThrow: track("party", opts.party ?? person),
            // Two different reads: the same person's party (where.idNumber) or the highest code
            findFirst: vi.fn(async (args: { where: { idNumber?: string } }) => (args.where.idNumber ? (calls.push("party.same"), opts.sameParty ?? null) : (calls.push("party.lastCode"), { code: "PTY-0007" }))),
            create: track("party.create", { id: "p-made", code: "PTY-0008" }),
        },
        unit: { findFirst: track("unit.findFirst", { id: UNIT, number: "U-0301", category: "UNIT", buildingId: "b1", companyId: "c1" }) },
        resident: {
            findFirst: track("resident.findFirst", opts.resident ?? null),
            findUnique: track("resident.findUnique", opts.resident ?? null),
        },
        leasingEvent: { create: track("event", null) },
        $queryRaw: track("lock", []), // lockContract (Step 39)
        $transaction: vi.fn(async (work: (tx: unknown) => Promise<unknown>) => work(prisma)),
    };
    const residents = {
        create: vi.fn(async () => (calls.push("residents.create"), { id: "r-new", name: "Ahmed Al-Kuwari" })),
        setLeaseDates: vi.fn(async () => (calls.push("residents.setLeaseDates"), { ok: true })),
        setStatus: vi.fn(async () => (calls.push("residents.setStatus"), {})),
    };
    const holdings = {
        assertUnitFree: vi.fn(async () => void calls.push("holdings.unit")),
        assertManagementFree: vi.fn(async () => void calls.push("holdings.building")),
    };
    const rent = {
        generate: vi.fn(async () => (calls.push("rent.generate"), { count: 12, settled: 0 })),
        closeWithContract: vi.fn(async () => (calls.push("rent.close"), { cancelled: 0, credit: 0, chequesToReturn: 0 })),
    };
    const deposits = { moveFromOffer: vi.fn(async () => 0), moveFromRenewed: vi.fn(async () => (calls.push("deposit.move"), 9000)) };
    // Step 40: the agent's commission, the facility block for overdue rent
    const commissions = { createForActivation: vi.fn(async (): Promise<string | null> => (calls.push("commission"), null)) };
    const restriction = { sync: vi.fn(async (): Promise<string | null> => (calls.push("restriction"), null)) };
    const audit = { log: vi.fn(async (..._args: unknown[]) => undefined) };
    const scopes = { actor: vi.fn(async () => ({ userId: "u-admin", name: "Admin", staffId: null, permissions: ["*"], scope: { kind: "all" } })) };
    const settings = {
        companyToday: vi.fn(async () => d(TODAY)),
        getSetting: vi.fn(async () => ({ ...LEASING_DEFAULTS, ...opts.setting })),
    };
    const service = new ContractsService(
        prisma as unknown as PrismaService,
        audit as unknown as AuditService,
        scopes as unknown as DataScopeService,
        settings as unknown as SettingsService,
        residents as unknown as ResidentsService,
        { removeQuietly: vi.fn() } as unknown as StorageService,
        { assertAgent: vi.fn(async () => ({})), assertParty: vi.fn(async (_c: string, id: string) => ({ id, code: "PTY-0001", name: "Owner LLC", status: "ACTIVE" })) } as unknown as PartiesService,
        {} as OffersService,
        holdings as unknown as HoldingsService,
        rent as unknown as RentLedgerService,
        deposits as unknown as DepositsService,
        commissions as unknown as CommissionsService,
        restriction as unknown as ArrearsRestrictionService,
    );
    return { service, prisma, residents, holdings, audit, calls, rent, deposits, commissions, restriction };
}

// A typed-in lease body ("Existing tenant": no tenant party, the current Master Tenant instead)
function typedLease(over: Record<string, unknown> = {}) {
    return createContractSchema.parse({
        kind: "TENANT_LEASE",
        ownerPartyId: "33333333-3333-4333-8333-333333333333",
        residentId: "44444444-4444-4444-8444-444444444444",
        unitId: UNIT,
        monthlyRent: 9000,
        paymentFrequency: "MONTHLY",
        chequeCount: 12,
        startDate: "2026-06-01",
        endDate: "2027-05-31",
        ...over,
    });
}

describe("activate a lease (hand-off to the core residents)", () => {
    it("creates the Master Tenant in the same transaction, after the overlap check", async () => {
        const { service, prisma, residents, calls } = setup();
        const result = await service.activate("TNT-0001", "u-admin", "k1", { moveInDate: "2026-12-05" });

        expect(result).toEqual({ ok: true, residentId: "r-new", warnings: [] });
        expect(residents.create).toHaveBeenCalledWith(
            "TNT-0001",
            expect.objectContaining({ unitId: UNIT, type: "master_tenant", name: "Ahmed Al-Kuwari", idType: "QID", idNumber: "28763412345", moveInDate: "2026-12-05", leaseStart: "2026-12-01", leaseEnd: "2027-11-30" }),
            prisma, // the caller's transaction
        );
        expect(calls.indexOf("holdings.unit")).toBeLessThan(calls.indexOf("residents.create"));
        expect(prisma.contract.updateMany).toHaveBeenCalledWith({
            where: { id: "k1", status: "SIGNED", updatedAt: lease().updatedAt },
            data: expect.objectContaining({ status: "ACTIVE", residentId: "r-new", activatedOn: d("2026-12-05") }),
        });
        expect(residents.setLeaseDates).not.toHaveBeenCalled();
    });

    it("makes a COMPANY tenant's contact person the Master Tenant (the contract keeps the company)", async () => {
        const company = { ...person, type: "COMPANY", name: "Gulf Trading WLL", idType: null, idNumber: null, contactName: "Sara Haddad", contactPhone: "+974 66123456", contactEmail: null, contactIdType: "Passport", contactIdNumber: "N1234567" };
        const { service, residents } = setup(lease(), { party: company });
        await service.activate("TNT-0001", "u-admin", "k1", {});
        expect(residents.create).toHaveBeenCalledWith(
            "TNT-0001",
            expect.objectContaining({ name: "Sara Haddad", phone: "+974 66123456", idType: "Passport", idNumber: "N1234567", tags: ["Gulf Trading WLL"], moveInDate: TODAY }),
            expect.anything(),
        );
    });

    it("refuses bad tenant details with the core resident rules (400), nothing written", async () => {
        const { service, prisma, residents } = setup(lease(), { party: { ...person, idNumber: "123" } }); // QID must be 11 digits
        await expect(service.activate("TNT-0001", "u-admin", "k1", {})).rejects.toThrow("Tenant details (PTY-0002): QID must be 11 digits");
        expect(residents.create).not.toHaveBeenCalled();
        expect(prisma.contract.updateMany).not.toHaveBeenCalled();
    });

    it("only sets the lease dates of an existing current Master Tenant", async () => {
        const { service, residents } = setup(lease({ residentId: "r-old" }), { resident: { type: "master_tenant", status: "ACTIVE", unitId: UNIT, name: "Old Tenant" } });
        await service.activate("TNT-0001", "u-admin", "k1", {});
        expect(residents.create).not.toHaveBeenCalled();
        expect(residents.setLeaseDates).toHaveBeenCalledWith("TNT-0001", "r-old", { leaseStart: "2026-12-01", leaseEnd: "2027-11-30" }, "LSE-000007", expect.anything());
    });

    it("renews: the same resident's lease dates, and the old lease → RENEWED", async () => {
        const renewed = { id: "k0", code: "LSE-000001", status: "ACTIVE", residentId: "r-1", updatedAt: new Date("2026-10-01T00:00:00Z") };
        const { service, prisma, residents } = setup(lease({ renewalOfId: "k0" }), { renewed, resident: { type: "master_tenant", status: "ACTIVE", unitId: UNIT, name: "Ahmed" } });
        await service.activate("TNT-0001", "u-admin", "k1", {});
        expect(residents.create).not.toHaveBeenCalled();
        expect(residents.setLeaseDates).toHaveBeenCalledWith("TNT-0001", "r-1", { leaseStart: "2026-12-01", leaseEnd: "2027-11-30" }, "LSE-000007", prisma);
        expect(prisma.contract.updateMany).toHaveBeenCalledWith({
            where: { id: "k0", status: "ACTIVE", updatedAt: renewed.updatedAt },
            data: { status: "RENEWED", endedOn: d("2026-11-30") },
        });
    });

    it("refuses a renewal whose resident is gone (400 \"Choose the tenant again\"), nothing written", async () => {
        const renewed = { id: "k0", code: "LSE-000001", status: "ACTIVE", residentId: null, updatedAt: new Date("2026-10-01T00:00:00Z") };
        const { service, prisma, residents } = setup(lease({ renewalOfId: "k0" }), { renewed });
        await expect(service.activate("TNT-0001", "u-admin", "k1", {})).rejects.toThrow("Choose the tenant again");
        expect(residents.setLeaseDates).not.toHaveBeenCalled();
        expect(prisma.contract.updateMany).not.toHaveBeenCalled();
    });

    it("refuses a renewal when the unit has a new Master Tenant (the old one moved out) — 400, nothing written", async () => {
        const renewed = { id: "k0", code: "LSE-000001", status: "ACTIVE", residentId: "r-1", updatedAt: new Date("2026-10-01T00:00:00Z") };
        const { service, prisma, residents } = setup(lease({ renewalOfId: "k0" }), { renewed, resident: { type: "master_tenant", status: "INACTIVE", unitId: UNIT, name: "Ahmed" } });
        await expect(service.activate("TNT-0001", "u-admin", "k1", {})).rejects.toThrow("Choose a current Master Tenant of this unit");
        expect(residents.setLeaseDates).not.toHaveBeenCalled();
        expect(prisma.contract.updateMany).not.toHaveBeenCalled();
    });

    it("refuses activation before the start date (400) — the lease stays SIGNED", async () => {
        const { service, prisma, residents } = setup(lease({ startDate: d("2026-12-20"), endDate: d("2027-12-19") }));
        await expect(service.activate("TNT-0001", "u-admin", "k1", {})).rejects.toThrow("This contract starts on 2026-12-20 (in 7 days) — activate it on or after that day");
        expect(residents.create).not.toHaveBeenCalled();
        expect(prisma.contract.updateMany).not.toHaveBeenCalled();
    });

    it("refuses a draft (409) and, with the setting, a lease without registration (400)", async () => {
        await expect(setup(lease({ status: "DRAFT" })).service.activate("TNT-0001", "u-admin", "k1", {})).rejects.toBeInstanceOf(ConflictException);

        const unregistered = setup(lease({ registrationNumber: null, registrationDate: null }), { setting: { requireRegistrationToActivate: true } });
        await expect(unregistered.service.activate("TNT-0001", "u-admin", "k1", {})).rejects.toBeInstanceOf(BadRequestException);

        const warned = setup(lease({ registrationNumber: null, registrationDate: null }));
        expect((await warned.service.activate("TNT-0001", "u-admin", "k1", {})).warnings).toHaveLength(1);
    });
});

describe("terminate a lease (move-out through the core residents)", () => {
    const active = () => lease({ status: "ACTIVE", residentId: "r-1", activatedOn: d("2026-12-01") });

    it("moves the Master Tenant out on the end day, in the same transaction", async () => {
        const { service, prisma, residents } = setup(active(), { resident: { status: "ACTIVE", name: "Ahmed Al-Kuwari", unitId: UNIT } });
        await service.terminate("TNT-0001", "u-admin", "k1", { endedOn: "2026-12-12", reason: "Tenant left Qatar early" });
        expect(residents.setStatus).toHaveBeenCalledWith("TNT-0001", "r-1", "INACTIVE", "2026-12-12", prisma);
        expect(prisma.contract.updateMany).toHaveBeenCalledWith({
            where: { id: "k1", status: "ACTIVE", updatedAt: active().updatedAt },
            data: expect.objectContaining({ status: "TERMINATED", endedOn: d("2026-12-12"), endReason: "Tenant left Qatar early" }),
        });
    });

    // The timeline line of the closing contract
    const closingMessage = (prisma: ReturnType<typeof setup>["prisma"]) =>
        (prisma.leasingEvent.create.mock.calls.at(-1)![0] as { data: { message: string } }).data.message;

    it("moves out a PENDING resident too (current = ACTIVE or PENDING)", async () => {
        const { service, residents } = setup(active(), { resident: { status: "PENDING", name: "Ahmed", unitId: UNIT } });
        await service.terminate("TNT-0001", "u-admin", "k1", { endedOn: "2026-12-12", reason: "Tenant left Qatar early" });
        expect(residents.setStatus).toHaveBeenCalledTimes(1);
    });

    it("only closes the contract when the tenant already moved out in Users", async () => {
        const { service, prisma, residents } = setup(active(), { resident: { status: "INACTIVE", name: "Ahmed Al-Kuwari", unitId: UNIT } });
        await service.terminate("TNT-0001", "u-admin", "k1", { endedOn: "2026-12-12", reason: "Tenant left Qatar early" });
        expect(residents.setStatus).not.toHaveBeenCalled();
        expect(prisma.contract.updateMany).toHaveBeenCalled();
        expect(closingMessage(prisma)).toContain("the tenant no longer lives in this unit");
    });

    it("only closes the contract when the tenant moved to ANOTHER unit (never moves them out of it)", async () => {
        const { service, prisma, residents } = setup(active(), { resident: { status: "ACTIVE", name: "Ahmed", unitId: "22222222-2222-4222-8222-222222222222" } });
        await service.terminate("TNT-0001", "u-admin", "k1", { endedOn: "2026-12-12", reason: "Tenant left Qatar early" });
        expect(residents.setStatus).not.toHaveBeenCalled();
        expect(prisma.contract.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: "TERMINATED" }) }));
        expect(closingMessage(prisma)).toContain("the tenant no longer lives in this unit");
    });

    it("never reads a resident when the lease has none (null residentId)", async () => {
        const { service, prisma, residents } = setup(lease({ status: "ACTIVE", residentId: null, activatedOn: d("2026-12-01") }));
        await service.terminate("TNT-0001", "u-admin", "k1", { endedOn: "2026-12-12", reason: "Tenant left Qatar early" });
        expect(prisma.resident.findUnique).not.toHaveBeenCalled();
        expect(residents.setStatus).not.toHaveBeenCalled();
        expect(closingMessage(prisma)).toContain("the tenant no longer lives in this unit");
    });

    it("refuses a future end day (400) and closing as expired before the end (400)", async () => {
        const { service, residents } = setup(active(), { resident: { status: "ACTIVE", name: "A", unitId: UNIT } });
        await expect(service.terminate("TNT-0001", "u-admin", "k1", { endedOn: "2026-12-20", reason: "Tenant left Qatar early" })).rejects.toBeInstanceOf(BadRequestException);
        await expect(service.closeExpired("TNT-0001", "u-admin", "k1", {})).rejects.toThrow("This contract runs until 2027-11-30 — terminate it instead");
        expect(residents.setStatus).not.toHaveBeenCalled();
    });
});

describe("existing tenant on a typed-in lease (IMS onboarding)", () => {
    const masterTenant = { type: "master_tenant", status: "ACTIVE", unitId: UNIT, name: "Old Tenant", phone: "+974 55001122", email: null, idType: "QID", idNumber: "28763400001" };

    it("makes the tenant party from the resident, in the same transaction, after the overlap check", async () => {
        const { service, prisma, audit, calls } = setup(lease(), { resident: masterTenant });
        await service.create("TNT-0001", "u-admin", typedLease());
        expect(prisma.leaseParty.create).toHaveBeenCalledWith(
            expect.objectContaining({ data: expect.objectContaining({ type: "INDIVIDUAL", name: "Old Tenant", phone: "+974 55001122", idType: "QID", idNumber: "28763400001", code: "PTY-0008" }) }),
        );
        expect(prisma.contract.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ tenantPartyId: "p-made", residentId: "44444444-4444-4444-8444-444444444444" }) }));
        expect(calls.indexOf("holdings.unit")).toBeLessThan(calls.indexOf("party.create"));
        expect(audit.log).toHaveBeenCalledWith(prisma, expect.objectContaining({ entityType: "lease-party", action: "CREATE" }));
    });

    it("reuses the resident's existing party (same ID type + number) instead of a new PTY", async () => {
        const { service, prisma } = setup(lease(), { resident: masterTenant, sameParty: { id: "p-existing" } });
        await service.create("TNT-0001", "u-admin", typedLease());
        expect(prisma.leaseParty.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ idType: "QID", idNumber: "28763400001", status: "ACTIVE" }) }));
        expect(prisma.leaseParty.create).not.toHaveBeenCalled();
        expect(prisma.contract.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ tenantPartyId: "p-existing" }) }));
    });

    it("refuses a resident who isn't the unit's current Master Tenant (400), nothing written", async () => {
        const { service, prisma } = setup(lease(), { resident: { ...masterTenant, status: "INACTIVE" } });
        await expect(service.create("TNT-0001", "u-admin", typedLease())).rejects.toThrow("Choose a current Master Tenant of this unit");
        expect(prisma.leaseParty.create).not.toHaveBeenCalled();
    });

    it("needs a tenant party or a Master Tenant (schema)", () => {
        expect(() => typedLease({ residentId: undefined })).toThrow("Select the tenant or an existing Master Tenant");
    });
});

describe("terminate answers what happened", () => {
    const active = () => lease({ status: "ACTIVE", residentId: "r-1", activatedOn: d("2026-12-01") });

    it("movedOut true with the resident's move-out", async () => {
        const { service } = setup(active(), { resident: { status: "ACTIVE", name: "Ahmed", unitId: UNIT } });
        const result = await service.terminate("TNT-0001", "u-admin", "k1", { endedOn: "2026-12-12", reason: "Tenant left Qatar early" });
        expect(result).toEqual({ ok: true, movedOut: true, message: "Terminated on 2026-12-12 — Ahmed moved out on 2026-12-12" });
    });

    it("movedOut false when only the contract closed", async () => {
        const { service } = setup(active(), { resident: { status: "INACTIVE", name: "Ahmed", unitId: UNIT } });
        const result = await service.terminate("TNT-0001", "u-admin", "k1", { endedOn: "2026-12-12", reason: "Tenant left Qatar early" });
        expect(result).toEqual({ ok: true, movedOut: false, message: "Terminated on 2026-12-12 — the tenant no longer lives in this unit" });
    });
});

describe("rent hooks (Step 39)", () => {
    it("activation locks the lease, then generates the schedule", async () => {
        const { service, prisma, rent, deposits, calls } = setup();
        await service.activate("TNT-0001", "u-admin", "k1", { moveInDate: "2026-12-05" });
        expect(rent.generate).toHaveBeenCalledWith(prisma, expect.objectContaining({ id: "k1" }), expect.objectContaining({ userId: "u-admin" }));
        expect(calls.indexOf("lock")).toBeLessThan(calls.indexOf("rent.generate"));
        expect(deposits.moveFromRenewed).not.toHaveBeenCalled();
    });

    it("an activated renewal takes over the deposit of the old lease", async () => {
        const { service, prisma, deposits } = setup(lease({ renewalOfId: "k0" }), {
            renewed: { id: "k0", code: "LSE-000003", status: "ACTIVE", residentId: "r-1", updatedAt: new Date() },
            resident: { type: "master_tenant", status: "ACTIVE", unitId: UNIT, name: "Ahmed" },
        });
        await service.activate("TNT-0001", "u-admin", "k1", {});
        expect(deposits.moveFromRenewed).toHaveBeenCalledWith(prisma, expect.objectContaining({ code: "LSE-000003" }), expect.objectContaining({ id: "k1" }), TODAY, expect.anything());
    });

    it("the end cancels later installments and says so", async () => {
        const { service, prisma, rent } = setup(lease({ status: "ACTIVE", residentId: null, activatedOn: d("2026-12-01") }));
        rent.closeWithContract.mockResolvedValueOnce({ cancelled: 11, credit: 0, chequesToReturn: 3 });
        const result = await service.terminate("TNT-0001", "u-admin", "k1", { endedOn: "2026-12-12", reason: "Tenant left Qatar early" });
        expect(rent.closeWithContract).toHaveBeenCalledWith(prisma, "k1", "2026-12-12", expect.anything());
        expect(result.message).toContain("11 later rent installment(s) cancelled, 3 cheque(s) to return to the tenant");
    });

    it("a management agreement has no rent schedule", async () => {
        const { service, rent } = setup(lease({ kind: "MANAGEMENT" }));
        await service.activate("TNT-0001", "u-admin", "k1", {});
        expect(rent.generate).not.toHaveBeenCalled();
    });
});

describe("agent commission and facility block (Step 40)", () => {
    const agentTerms = { agentPartyId: "p-agent", commissionBasis: "MONTHS_OF_RENT", commissionValue: 0.5, commissionPayer: "OWNER" };

    it("activation makes the commission in its transaction, then reads the arrears after the new status", async () => {
        const { service, commissions, restriction, prisma, calls, audit } = setup(lease(agentTerms));
        commissions.createForActivation.mockResolvedValueOnce("commission COM-000001 due");
        restriction.sync.mockResolvedValueOnce("blocked");
        await service.activate("TNT-0001", "u-admin", "k1", {});
        expect(commissions.createForActivation).toHaveBeenCalledWith(prisma, expect.objectContaining({ id: "k1", agentPartyId: "p-agent" }), false, expect.anything());
        expect(restriction.sync).toHaveBeenCalledWith(prisma, "k1");
        expect(calls.indexOf("contract.updateMany")).toBeGreaterThan(-1);
        expect(prisma.contract.updateMany.mock.invocationCallOrder[0]).toBeLessThan(restriction.sync.mock.invocationCallOrder[0]);
        expect(audit.log).toHaveBeenCalledTimes(1);
        expect((audit.log.mock.calls[0][1] as { summary: string }).summary).toMatch(/commission COM-000001 due — facility bookings blocked/);
        // The timeline line is for everybody with leasing.view → no commission in it
        expect(JSON.stringify(prisma.leasingEvent.create.mock.calls)).not.toContain("COM-000001");
    });

    it("the end of a lease reads the arrears too; an agreement never does", async () => {
        const active = setup(lease({ status: "ACTIVE", activatedOn: d("2026-12-01") }));
        await active.service.terminate("TNT-0001", "u-admin", "k1", { endedOn: TODAY, reason: "Left the country early" });
        expect(active.restriction.sync).toHaveBeenCalledTimes(1);
        const agreement = setup(lease({ kind: "MANAGEMENT", code: "MGT-0001" }));
        await agreement.service.activate("TNT-0001", "u-admin", "k1", {});
        expect(agreement.restriction.sync).not.toHaveBeenCalled();
        expect(agreement.commissions.createForActivation).not.toHaveBeenCalled();
    });

    it("the commission can change while SIGNED, not once ACTIVE; terms come from the setting", async () => {
        const signed = setup(lease({ ...agentTerms, services: [] }));
        await signed.service.update("TNT-0001", "u-admin", "k1", { commissionPayer: "TENANT" });
        expect(signed.prisma.contract.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ agentPartyId: "p-agent", commissionValue: 0.5, commissionPayer: "TENANT" }) }));
        const active = setup(lease({ ...agentTerms, status: "ACTIVE", services: [] }));
        await expect(active.service.update("TNT-0001", "u-admin", "k1", { commissionPayer: "TENANT" })).rejects.toThrow("only the registration");
        const cleared = setup(lease({ ...agentTerms, services: [] }));
        await cleared.service.update("TNT-0001", "u-admin", "k1", { agentPartyId: null });
        expect(cleared.prisma.contract.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ agentPartyId: null, commissionBasis: null, commissionValue: null }) }));
    });
});
