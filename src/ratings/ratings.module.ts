/**
 * File: src/ratings/ratings.module.ts
 * Purpose: Ratings (CORE, Step 43): residents rate finished jobs of any module. RatingRegistry is exported — the modules register
 *          what can be rated; core never imports them. RatingsService is exported for the core home dashboard.
 */
import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module.js";
import { EmailModule } from "../email/email.module.js";
import { ModuleLinksModule } from "../module-links/module-links.module.js";
import { NotificationsModule } from "../notifications/notifications.module.js";
import { SettingsModule } from "../settings/settings.module.js";
import { SubscriptionsModule } from "../subscriptions/subscriptions.module.js";
import { RatingRegistry } from "./rating-registry.js";
import { RatingReportsController, RatingsController } from "./ratings.controller.js";
import { RatingsReportService } from "./ratings-report.service.js";
import { RatingsService } from "./ratings.service.js";

@Module({
    imports: [AuthModule, SettingsModule, SubscriptionsModule, EmailModule, ModuleLinksModule, NotificationsModule],
    controllers: [RatingsController, RatingReportsController],
    providers: [RatingRegistry, RatingsService, RatingsReportService],
    exports: [RatingRegistry, RatingsService],
})
export class RatingsModule { }
