/**
 * File: src/settings/settings.module.ts
 * Purpose: Settings feature module (CORE). Exports SettingsService so other modules can call
 *          getSetting(companyCode, key) — e.g. Maintenance work orders in Step 21.
 */
import { Module } from "@nestjs/common";
import { SettingsController } from "./settings.controller.js";
import { SettingsService } from "./settings.service.js";

@Module({
    controllers: [SettingsController],
    providers: [SettingsService],
    exports: [SettingsService],
})
export class SettingsModule { }
