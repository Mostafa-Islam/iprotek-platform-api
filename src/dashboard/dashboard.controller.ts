/**
 * File: src/dashboard/dashboard.controller.ts
 * Purpose: Core dashboard route (company portal; any logged-in company user or support visit — no permission of its
 *          own: every section checks its own view permission in DashboardService).
 *          GET /dashboard/core     → locations / people / recent activity sections the user may see
 *          GET /dashboard/weather  → { weather } — current weather of the company (public data, no permission; support
 *                                    visits see the same). Its own route so a slow / failed provider never delays the
 *                                    core widgets; weather = null when off or unavailable (never a 500 for the provider).
 *          (Module widgets: GET /maintenance/dashboard in the Maintenance module.)
 */
import { Controller, Get } from "@nestjs/common";
import type { JwtPayload } from "../auth/auth.types.js";
import { CurrentUser } from "../auth/current-user.decorator.js";
import { CurrentCompany } from "../common/current-company.decorator.js";
import { WeatherService } from "../integrations/weather/weather.service.js";
import { DashboardService } from "./dashboard.service.js";

@Controller("dashboard")
export class DashboardController {
    constructor(
        private readonly dashboard: DashboardService,
        private readonly weather: WeatherService, // integration: cached, 3 s timeout, null on failure
    ) { }

    @Get("core")
    core(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload) {
        return this.dashboard.core(companyCode, user.sub);
    }

    @Get("weather")
    async currentWeather(@CurrentCompany() companyCode: string) {
        return { weather: await this.weather.forCompany(companyCode) };
    }
}
