/**
 * File: src/services/dashboard/service-dashboard.ts
 * Purpose: Resident Services widgets of the home dashboard (Step 43): the lists' own views, so every number matches the list it links
 *          to. Each section needs the permission of that list; none → left out.
 *          GET /service-dashboard → { toApprove? (service-requests.approve), today? (service-requests.view), openForms?
 *          (inspections.view) = /inspections?status=OPEN, mine? (my-services.view, a resident's open requests) }
 */
import { Controller, Get, Injectable } from "@nestjs/common";
import type { JwtPayload } from "../../auth/auth.types.js";
import { CurrentUser } from "../../auth/current-user.decorator.js";
import { actorCan, DataScopeService } from "../../auth/data-scope.js";
import { CurrentCompany } from "../../common/current-company.decorator.js";
import { RequireModule } from "../../subscriptions/require-module.decorator.js";
import { InspectionsService } from "../inspections/inspections.service.js";
import { ServiceRequestsService } from "../requests/service-requests.service.js";

const TOP = 5;

@Injectable()
export class ServiceDashboardService {
    constructor(
        private readonly requests: ServiceRequestsService,
        private readonly inspections: InspectionsService,
        private readonly scopes: DataScopeService,
    ) { }

    async dashboard(companyCode: string, userId: string) {
        const actor = await this.scopes.actor(userId);
        const can = (p: string) => actorCan(actor, p);
        const [toApprove, today, openForms, mine] = await Promise.all([
            can("service-requests.approve") ? this.requests.dashboardList(companyCode, actor, "to-approve", TOP) : undefined,
            can("service-requests.view") ? this.requests.dashboardList(companyCode, actor, "today", TOP) : undefined,
            can("inspections.view") ? this.inspections.openForms(companyCode, actor, TOP) : undefined,
            can("my-services.view") ? this.requests.myNext(companyCode, userId, TOP) : undefined,
        ]);
        return { toApprove, today, openForms, mine };
    }
}

@RequireModule("services")
@Controller("service-dashboard")
export class ServiceDashboardController {
    constructor(private readonly dashboard: ServiceDashboardService) { }

    @Get()
    view(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload) {
        return this.dashboard.dashboard(companyCode, user.sub);
    }
}
