/**
 * File: src/dashboard/dashboard.module.ts
 * Purpose: Core home dashboard (locations, people, recent activity, resident documents expiring). Modules add their own dashboard route
 *          (e.g. GET /maintenance/dashboard); core never imports module code. AuditLogsService comes from the global
 *          AuditModule. Weather comes from the integration (src/integrations/weather/, its own route GET /dashboard/weather).
 */
import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module.js";
import { WeatherModule } from "../integrations/weather/weather.module.js";
import { RatingsModule } from "../ratings/ratings.module.js";
import { ResidentsModule } from "../residents/residents.module.js";
import { DashboardController } from "./dashboard.controller.js";
import { DashboardService } from "./dashboard.service.js";

@Module({
    imports: [AuthModule, WeatherModule, ResidentsModule, RatingsModule], // DataScopeService (permissions), WeatherService, resident document alerts, ratings
    controllers: [DashboardController],
    providers: [DashboardService],
})
export class DashboardModule { }
