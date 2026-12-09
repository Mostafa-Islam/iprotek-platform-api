/**
 * File: src/subscriptions/subscriptions.module.ts
 * Purpose: Subscriptions (CORE): exports SubscriptionsService (which modules a company has today).
 *          ModuleGuard is registered as a global guard by AuthModule (guard order matters).
 */
import { Module } from "@nestjs/common";
import { SettingsModule } from "../settings/settings.module.js";
import { SubscriptionsService } from "./subscriptions.service.js";

@Module({
    imports: [SettingsModule], // company "today"
    providers: [SubscriptionsService],
    exports: [SubscriptionsService],
})
export class SubscriptionsModule { }
