/**
 * File: src/leasing/dashboard/rent-dashboard.service.spec.ts
 * Purpose: Unit tests of the rent dashboard sections (Step 39) with a fake Prisma: nothing without rent.view, and every number
 *          is counted with the SAME "where" as the list it links to. Run: npm test
 */
import type { DataScopeService } from "../../auth/data-scope.js";
import type { PrismaService } from "../../prisma/prisma.service.js";
import type { SettingsService } from "../../settings/settings.service.js";
import { chequeListWhere, depositListWhere, installmentListWhere } from "../rent/rent-scope.js";
import { RentDashboardService } from "./rent-dashboard.service.js";

const TODAY = "2026-12-14";
const company = { company: { code: "TNT-0001" } };

function setup(permissions: string[]) {
    const table = (sum: Record<string, number>) => ({ aggregate: vi.fn(async (_args: unknown) => ({ _count: 2, _sum: sum })), findMany: vi.fn(async () => []) });
    const prisma = { rentInstallment: table({ amount: 18000, paidAmount: 4000, waivedAmount: 0 }), rentCheque: table({ amount: 18000 }), deposit: table({ heldAmount: 9000 }) };
    const service = new RentDashboardService(
        prisma as unknown as PrismaService,
        { actor: async () => ({ userId: "u1", name: "A", staffId: null, permissions, scope: { kind: "all" } }) } as unknown as DataScopeService,
        { companyToday: async () => new Date(`${TODAY}T00:00:00.000Z`), getSetting: async () => ({ graceDays: 5 }) } as unknown as SettingsService,
    );
    return { service, prisma };
}

describe("rent dashboard", () => {
    it("is empty without rent.view", async () => {
        const { service, prisma } = setup(["leasing.view"]);
        expect(await service.dashboard("TNT-0001", "u1")).toEqual({});
        expect(prisma.rentInstallment.aggregate).not.toHaveBeenCalled();
    });

    it("counts with the lists' own filters", async () => {
        const { service, prisma } = setup(["rent.view"]);
        const result = await service.dashboard("TNT-0001", "u1");
        expect(result.overdueRent).toMatchObject({ count: 8, total: 56000 }); // 4 buckets
        expect(result.depositsToRefund).toMatchObject({ count: 2, total: 9000 });

        const inScope = { contract: { is: {} } };
        expect(prisma.rentInstallment.aggregate).toHaveBeenCalledWith(expect.objectContaining({ where: { AND: [company, inScope, ...installmentListWhere({ view: "overdue", aging: "31-60" }, TODAY, 5)] } }));
        for (const view of ["to-deposit", "bounced"] as const) {
            expect(prisma.rentCheque.aggregate).toHaveBeenCalledWith(expect.objectContaining({ where: { AND: [company, inScope, ...chequeListWhere({ view }, TODAY)] } }));
        }
        expect(prisma.deposit.aggregate).toHaveBeenCalledWith(expect.objectContaining({ where: { AND: [company, {}, ...depositListWhere({ view: "to-refund" })] } }));
    });
});
