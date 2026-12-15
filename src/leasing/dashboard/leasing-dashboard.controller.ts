/**
 * File: src/leasing/dashboard/leasing-dashboard.controller.ts
 * Purpose: GET /leasing-dashboard → the Leasing widgets of the home dashboard (Step 38c, module "leasing").
 *          No route permission of its own: the service returns only the sections the user may see (leasing.approve →
 *          offers to approve; leasing.view → expiring contracts + units by state; rent.view → overdue rent, cheques to
 *          deposit, bounced cheques, deposits to refund — Step 39, rent-dashboard.service.ts; owner-billing.view → owner invoices, commissions —
 *          Step 40, owner-billing-dashboard.service.ts); nothing → {}.
 */
import { Controller, Get } from "@nestjs/common";
import type { JwtPayload } from "../../auth/auth.types.js";
import { CurrentUser } from "../../auth/current-user.decorator.js";
import { CurrentCompany } from "../../common/current-company.decorator.js";
import { RequireModule } from "../../subscriptions/require-module.decorator.js";
import { LeasingDashboardService } from "./leasing-dashboard.service.js";
import { OwnerBillingDashboardService } from "./owner-billing-dashboard.service.js";
import { RentDashboardService } from "./rent-dashboard.service.js";

@RequireModule("leasing")
@Controller("leasing-dashboard")
export class LeasingDashboardController {
    constructor(
        private readonly dashboard: LeasingDashboardService,
        private readonly rent: RentDashboardService,
        private readonly ownerBilling: OwnerBillingDashboardService,
    ) { }

    @Get()
    async get(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload) {
        const [leasing, rent, ownerBilling] = await Promise.all([this.dashboard.dashboard(companyCode, user.sub), this.rent.dashboard(companyCode, user.sub), this.ownerBilling.dashboard(companyCode, user.sub)]);
        return { ...leasing, ...rent, ...ownerBilling };
    }
}
