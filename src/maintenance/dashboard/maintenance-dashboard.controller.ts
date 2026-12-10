/**
 * File: src/maintenance/dashboard/maintenance-dashboard.controller.ts
 * Purpose: Asset & Maintenance widgets of the home dashboard (Maintenance module). No permission of its own: every
 *          section checks the view permission of the list it summarises (MaintenanceDashboardService).
 *          GET /maintenance/dashboard   → "company" view (KPIs, 30-day trend, top-5 lists) for scope all / assigned,
 *                                         "own" view (my work, my requests) for scope own
 */
import { Controller, Get } from "@nestjs/common";
import type { JwtPayload } from "../../auth/auth.types.js";
import { CurrentUser } from "../../auth/current-user.decorator.js";
import { CurrentCompany } from "../../common/current-company.decorator.js";
import { RequireModule } from "../../subscriptions/require-module.decorator.js";
import { MaintenanceDashboardService } from "./maintenance-dashboard.service.js";

@RequireModule("maintenance")
@Controller("maintenance/dashboard")
export class MaintenanceDashboardController {
    constructor(private readonly dashboard: MaintenanceDashboardService) { }

    @Get()
    dashboardView(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload) {
        return this.dashboard.dashboard(companyCode, user.sub);
    }
}
