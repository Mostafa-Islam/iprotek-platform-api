/**
 * File: src/settings/settings.controller.ts
 * Purpose: Company settings routes (core). Keys and their rules: settings.registry.ts.
 *          GET  /settings/:key  → value (defaults + saved), updatedAt, updatedByName   (settings.view)
 *          PUT  /settings/:key  → save the whole value (400 if invalid)                (settings.edit)
 *          Unknown key → 404. A module's key (e.g. "work-orders" → maintenance) → 403 without the module.
 */
import { Body, Controller, Get, Param, Put } from "@nestjs/common";
import type { JwtPayload } from "../auth/auth.types.js";
import { CurrentUser } from "../auth/current-user.decorator.js";
import { RequirePermission } from "../auth/require-permission.decorator.js";
import { CurrentCompany } from "../common/current-company.decorator.js";
import { RequireModule } from "../subscriptions/require-module.decorator.js";
import { settingModule } from "./settings.registry.js";
import { SettingsService } from "./settings.service.js";

@Controller("settings")
@RequireModule((request) => settingModule(String(request.params.key ?? "")))
export class SettingsController {
    constructor(private readonly settings: SettingsService) { }

    @RequirePermission("settings.view")
    @Get(":key")
    get(@CurrentCompany() companyCode: string, @Param("key") key: string) {
        return this.settings.get(companyCode, key);
    }

    // The body is checked in the service: its rules depend on the key
    @RequirePermission("settings.edit")
    @Put(":key")
    save(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("key") key: string, @Body() body: unknown) {
        return this.settings.save(companyCode, user.sub, key, body);
    }
}
