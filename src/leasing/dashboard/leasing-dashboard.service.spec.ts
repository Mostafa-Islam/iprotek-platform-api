/**
 * File: src/leasing/dashboard/leasing-dashboard.service.spec.ts
 * Purpose: Unit tests of the Leasing dashboard sections (Step 38c) with a fake Prisma: each section only with its
 *          permission (leasing.approve → offers to approve; leasing.view → expiring + units), the counts come from the
 *          lists' own filters (the same "where" the Contracts page uses for ?expiring=), the top list puts ended ones
 *          first, units are counted by the list's own state. Run: npm test
 */
import type { DataScopeService } from "../../auth/data-scope.js";
import type { PrismaService } from "../../prisma/prisma.service.js";
import type { SettingsService } from "../../settings/settings.service.js";
import { contractListWhere } from "../leasing-scope.js";
import type { LeasableUnitsService } from "../units/leasable-units.service.js";
import { LeasingDashboardService } from "./leasing-dashboard.service.js";

const TODAY = "2026-12-13";
const d = (iso: string) => new Date(`${iso}T00:00:00.000Z`);

const contract = (code: string, endDate: string) => ({
    id: code,
    code,
    kind: "TENANT_LEASE",
    status: "ACTIVE",
    startDate: d("2026-01-01"),
    endDate: d(endDate),
    plannedEndDate: null,
    monthlyRent: 9000,
    tenantParty: { name: "Ahmed" },
    ownerParty: { name: "Owner" },
    renewal: null,
    units: [{ unit: { number: "U-0301" } }],
    building: { name: "Pearl Tower" },
});

function setup(permissions: string[]) {
    const prisma = {
        leaseOffer: { count: vi.fn(async () => 2), findMany: vi.fn(async () => []) },
        contract: {
            count: vi.fn(async () => 3),
            // ended list first, then the ≤ 90 days list (the service asks in that order)
            findMany: vi.fn().mockResolvedValueOnce([contract("LSE-ENDED", "2026-12-01")]).mockResolvedValueOnce([contract("LSE-SOON", "2027-01-27")]),
        },
    };
    const units = { findAll: vi.fn(async () => [{ state: "LEASED" }, { state: "VACANT" }, { state: "VACANT" }, { state: "OFF_MARKET" }]) };
    const service = new LeasingDashboardService(
        prisma as unknown as PrismaService,
        { actor: vi.fn(async () => ({ userId: "u1", name: "A", staffId: null, permissions, scope: { kind: "all" } })) } as unknown as DataScopeService,
        { companyToday: vi.fn(async () => d(TODAY)) } as unknown as SettingsService,
        units as unknown as LeasableUnitsService,
    );
    return { service, prisma, units };
}

describe("leasing dashboard", () => {
    it("gives every section to a user with view + approve", async () => {
        const { service } = setup(["leasing.view", "leasing.approve"]);
        const result = await service.dashboard("TNT-0001", "u1");
        expect(result.offersToApprove?.count).toBe(2);
        expect(result.expiring?.counts).toEqual({ d30: 3, d60: 3, d90: 3, ended: 3 });
        expect(result.expiring?.top.map((c) => c.code)).toEqual(["LSE-ENDED", "LSE-SOON"]); // ended first
        expect(result.expiring?.top[0].expiry.state).toBe("ended");
        expect(result.expiring?.top[1].expiry).toMatchObject({ state: "expiring", daysLeft: 45, band: 60 });
        expect(result.units).toEqual({ LEASED: 1, UNDER_OFFER: 0, VACANT: 2, OFF_MARKET: 1 });
    });

    it("counts with the SAME where as the Contracts list (?expiring=60)", async () => {
        const { service, prisma } = setup(["leasing.view"]);
        await service.dashboard("TNT-0001", "u1");
        const sixty = { AND: [{ company: { code: "TNT-0001" } }, {}, ...contractListWhere({ expiring: "60" }, TODAY)] };
        expect(prisma.contract.count).toHaveBeenCalledWith({ where: sixty });
    });

    it("leaves out what the user may not see", async () => {
        const viewOnly = await setup(["leasing.view"]).service.dashboard("TNT-0001", "u1");
        expect(viewOnly.offersToApprove).toBeUndefined();
        const approveOnly = setup(["leasing.approve"]);
        const result = await approveOnly.service.dashboard("TNT-0001", "u1");
        expect(result).toEqual({ offersToApprove: { count: 2, top: [] } });
        expect(approveOnly.units.findAll).not.toHaveBeenCalled();
    });
});
