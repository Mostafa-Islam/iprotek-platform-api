/**
 * File: src/facilities/dashboard/facility-dashboard.service.spec.ts
 * Purpose: Checks the Facility Booking dashboard sections per permission: approvers get "to approve", office viewers
 *          "today", residents only their own next bookings (open and not over, soonest first); nothing else is sent.
 *          Run: npm test
 */
import type { Actor, DataScopeService } from "../../auth/data-scope.js";
import type { UnitBlocksService } from "../unit-blocks/unit-blocks.service.js";
import type { BookingsService } from "../bookings/bookings.service.js";
import { FacilityDashboardService } from "./facility-dashboard.service.js";

const HOUR = 3_600_000;
const list = { total: 2, rows: [] };

function setup(permissions: string[], mine?: unknown, arrears = 0) {
    const actor: Actor = { userId: "u1", name: "User", staffId: null, permissions, scope: { kind: "all" } };
    const bookings = {
        dashboardLists: vi.fn(async (_c: string, _s: unknown, _t: number, wants: { toApprove: boolean; today: boolean }) => ({ toApprove: wants.toApprove ? list : undefined, today: wants.today ? list : undefined })),
        mine: vi.fn(async () => mine ?? { resident: false, bookings: [] }),
    };
    const service = new FacilityDashboardService(bookings as unknown as BookingsService, { countArrears: vi.fn(async () => arrears) } as unknown as UnitBlocksService, { actor: vi.fn(async () => actor) } as unknown as DataScopeService);
    return { service, bookings };
}

describe("FacilityDashboardService", () => {
    it("gives approvers both office lists and viewers only today's", async () => {
        expect(await setup(["facilities.view", "facilities.approve"]).service.dashboard("TNT-0001", "u1")).toEqual({ toApprove: list, today: list });
        expect(await setup(["facilities.view"]).service.dashboard("TNT-0001", "u1")).toEqual({ today: list });
    });

    it("counts the units blocked for overdue rent for office viewers only (none → no section)", async () => {
        expect(await setup(["facilities.view"], undefined, 2).service.dashboard("TNT-0001", "u1")).toEqual({ today: list, arrearsBlocks: { total: 2 } });
        expect(await setup(["bookings.view"], undefined, 2).service.dashboard("TNT-0001", "u1")).toEqual({});
    });

    it("sends nothing to users without a facility permission", async () => {
        const { service, bookings } = setup(["work-orders.view"]);
        expect(await service.dashboard("TNT-0001", "u1")).toEqual({});
        expect(bookings.dashboardLists).not.toHaveBeenCalled();
    });

    it("gives residents their next open bookings only, soonest first", async () => {
        const at = (h: number) => new Date(Date.now() + h * HOUR);
        const b = (id: string, status: string, from: number) => ({ id, status, startsAt: at(from), endsAt: at(from + 1) });
        const { service } = setup(["bookings.view", "bookings.create"], {
            resident: true,
            blockedReason: null,
            bookings: [b("later", "REQUESTED", 48), b("past", "CONFIRMED", -5), b("gone", "CANCELLED", 10), b("soon", "CONFIRMED", 2)],
        });
        const answer = (await service.dashboard("TNT-0001", "u1")) as { mine: { total: number; rows: { id: string }[] } };
        expect(Object.keys(answer)).toEqual(["mine"]);
        expect(answer.mine.total).toBe(2);
        expect(answer.mine.rows.map((r) => r.id)).toEqual(["soon", "later"]);
    });
});
