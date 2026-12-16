/**
 * File: src/settings/settings.module.ts
 * Purpose: Settings feature module (CORE). Exports SettingsService so other modules can call
 *          getSetting(companyCode, key) — e.g. Maintenance work orders in Step 21 — and CompanyLogoService (Step 41: the logo
 *          on printed documents).
 */
import { Module } from "@nestjs/common";
import { StorageModule } from "../common/storage/storage.module.js";
import { CompanyLogoController } from "./company-logo.controller.js";
import { CompanyLogoService } from "./company-logo.service.js";
import { SettingsController } from "./settings.controller.js";
import { SettingsService } from "./settings.service.js";

@Module({
    imports: [StorageModule], // the logo file
    controllers: [SettingsController, CompanyLogoController],
    providers: [SettingsService, CompanyLogoService],
    exports: [SettingsService, CompanyLogoService],
})
export class SettingsModule { }
