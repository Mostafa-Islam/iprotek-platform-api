/**
 * File: src/facilities/dashboard/facility-dashboard.service.ts
 * Purpose: Facility Booking widgets of the home dashboard (Step 37). Each section needs the permission of the list it
 *          summarises and returns only what the user may see — the same "where" as the Bookings page's quick views
 *          (bookingListWhere through BookingsService.dashboardLists), so every number matches the list it links to:
 *          - toApprove (facilities.approve) = /bookings?view=to-approve, oldest request first
 *          - today     (facilities.view)    = /bookings?view=today
 *          - arrearsBlocks (facilities.view) = /facilities?tab=blocked&source=ARREARS (units blocked for rent, Step 40)
 *          - mine      (bookings.view, a resident login) = the next bookings of my unit (= My Bookings)
 *          No section for the user → it is left out (the widget renders nothing).
 */
import { Injectable } from "@nestjs/common";
import { actorCan, DataScopeService } from "../../auth/data-scope.js";
import { UnitBlocksService } from "../unit-blocks/unit-blocks.service.js";
import { BookingsService } from "../bookings/bookings.service.js";
import { OPEN_BOOKING_STATUSES } from "../bookings/booking-status.js";

// Rows per list
const TOP = 5;

@Injectable()
export class FacilityDashboardService {
    constructor(
        private readonly bookings: BookingsService, // same module
        private readonly blocks: UnitBlocksService, // same module
        private readonly scopes: DataScopeService, // core: permissions + scope
    ) { }

    async dashboard(companyCode: string, userId: string) {
        const actor = await this.scopes.actor(userId);
        const wants = { toApprove: actorCan(actor, "facilities.approve"), today: actorCan(actor, "facilities.view") };
        const [office, mine, arrearsBlocks] = await Promise.all([
            wants.toApprove || wants.today ? this.bookings.dashboardLists(companyCode, actor.scope, TOP, wants) : undefined,
            actorCan(actor, "bookings.view") ? this.bookings.mine(companyCode, userId) : undefined,
            wants.today ? this.blocks.countArrears(companyCode, actor.scope) : 0,
        ]);

        // My next bookings: open and not over yet, soonest first
        const now = Date.now();
        const upcoming = mine?.resident ? mine.bookings.filter((b) => OPEN_BOOKING_STATUSES.includes(b.status) && b.endsAt.getTime() > now).sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime()) : null;

        return {
            ...(office?.toApprove ? { toApprove: office.toApprove } : {}),
            ...(office?.today ? { today: office.today } : {}),
            ...(arrearsBlocks ? { arrearsBlocks: { total: arrearsBlocks } } : {}),
            ...(upcoming ? { mine: { total: upcoming.length, rows: upcoming.slice(0, TOP), blockedReason: mine?.blockedReason ?? null } } : {}),
        };
    }
}
