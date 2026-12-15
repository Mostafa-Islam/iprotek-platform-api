/**
 * File: src/facilities/dashboard/facility-dashboard.controller.ts
 * Purpose: Facility Booking widgets of the home dashboard (Step 37). Its own path ("/facilities/dashboard" would be read
 *          as a facility id). No permission of its own: every section checks the permission of the list it summarises.
 *          GET /facility-dashboard   → { toApprove?, today?, arrearsBlocks?, mine? }
 */
import { Controller, Get } from "@nestjs/common";
import type { JwtPayload } from "../../auth/auth.types.js";
import { CurrentUser } from "../../auth/current-user.decorator.js";
import { CurrentCompany } from "../../common/current-company.decorator.js";
import { RequireModule } from "../../subscriptions/require-module.decorator.js";
import { FacilityDashboardService } from "./facility-dashboard.service.js";

// Module "facilities": 403 when the company's subscription doesn't include it (the front end only asks with the module)
@RequireModule("facilities")
@Controller("facility-dashboard")
export class FacilityDashboardController {
    constructor(private readonly dashboard: FacilityDashboardService) { }

    @Get()
    view(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload) {
        return this.dashboard.dashboard(companyCode, user.sub);
    }
}
