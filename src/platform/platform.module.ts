/**
 * File: src/platform/platform.module.ts
 * Purpose: iProtek Super Admin portal (CORE of the platform, not a company module): companies, their
 *          subscriptions and support visits ("Enter company"). Only platform tokens reach its routes.
 *          Imports core only: Settings (time zone), Subscriptions (active modules).
 */
import { Module } from "@nestjs/common";
import { SettingsModule } from "../settings/settings.module.js";
import { SubscriptionsModule } from "../subscriptions/subscriptions.module.js";
import { CompaniesService } from "./companies.service.js";
import { PlatformController } from "./platform.controller.js";
import { SupportService } from "./support.service.js";

@Module({
    imports: [SettingsModule, SubscriptionsModule],
    controllers: [PlatformController],
    providers: [CompaniesService, SupportService],
})
export class PlatformModule { }
