/**
 * File: src/subscriptions/subscriptions.service.ts
 * Purpose: Which modules a company has today (CORE). Core modules are always on; a sellable module is on
 *          when its CompanyModule row is active on the company's "today" (General settings time zone).
 *          Used by ModuleGuard (@RequireModule), /auth/me, bulk import, the PPM scheduler and the
 *          Super Admin portal. Turning a module off never deletes anything.
 */
import { Injectable } from "@nestjs/common";
import { PrismaService } from "../prisma/prisma.service.js";
import { SettingsService } from "../settings/settings.service.js";
import { CORE_MODULES, isModuleActive, SELLABLE_KEYS } from "./module-list.js";

@Injectable()
export class SubscriptionsService {
    constructor(
        private readonly prisma: PrismaService,
        private readonly settings: SettingsService, // company "today"
    ) { }

    // Sellable modules active today, e.g. ["maintenance"]
    async activeModules(companyCode: string): Promise<string[]> {
        const rows = await this.prisma.companyModule.findMany({
            where: { company: { code: companyCode }, enabled: true, module: { in: [...SELLABLE_KEYS] } },
            select: { module: true, enabled: true, startsAt: true, expiresAt: true },
        });
        if (rows.length === 0) return [];
        const today = await this.settings.companyToday(companyCode);
        return rows.filter((r) => isModuleActive(r, today)).map((r) => r.module);
    }

    // Core + active sellable modules (what /auth/me returns to the front end)
    async allActive(companyCode: string): Promise<string[]> {
        return [...CORE_MODULES, ...(await this.activeModules(companyCode))];
    }

    // true for core modules and active sellable ones
    async hasModule(companyCode: string, key: string): Promise<boolean> {
        if ((CORE_MODULES as readonly string[]).includes(key)) return true;
        return (await this.activeModules(companyCode)).includes(key);
    }
}
