/**
 * File: src/history/history.module.ts
 * Purpose: Unit / building history (CORE, Step 31): the registry, the routes and the core sources (residents,
 *          record changes). Modules add their own sources by importing this module and registering them in
 *          HistoryRegistry (e.g. MaintenanceModule: work orders, PPM, requests, assets, parts).
 */
import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module.js";
import { SettingsModule } from "../settings/settings.module.js";
import { SubscriptionsModule } from "../subscriptions/subscriptions.module.js";
import { HistoryRegistry } from "./history-registry.js";
import { HistoryController } from "./history.controller.js";
import { HistoryService } from "./history.service.js";
import { ChangesHistorySource } from "./sources/changes.source.js";
import { ResidentsHistorySource } from "./sources/residents.source.js";

@Module({
    imports: [AuthModule, SettingsModule, SubscriptionsModule], // DataScopeService · time zone / today · active modules
    controllers: [HistoryController],
    providers: [HistoryRegistry, HistoryService, ResidentsHistorySource, ChangesHistorySource],
    exports: [HistoryRegistry], // modules register their sources
})
export class HistoryModule { }
