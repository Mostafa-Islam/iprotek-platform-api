/**
 * File: src/settings/settings.service.ts
 * Purpose: Company settings (core): read with defaults, save, and getSetting() for other modules.
 *          Value = defaults merged with what the company saved (deep merge), so a new field added to
 *          a key later gets its default without a migration. A saved value that no longer fits the
 *          rules falls back to the defaults.
 */
import { BadRequestException, Injectable, NotFoundException } from "@nestjs/common";
import type { Prisma } from "../generated/prisma/client.js";
import { PrismaService } from "../prisma/prisma.service.js";
import { SETTINGS, isSettingKey, type SettingKey, type SettingValue } from "./settings.registry.js";

// Plain object (not an array / null)
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

// Saved values on top of the defaults, nested objects merged key by key
function deepMerge(base: unknown, over: unknown): unknown {
    if (!isObject(base) || !isObject(over)) return over === undefined ? base : over;
    const result: Record<string, unknown> = { ...base };
    for (const [k, v] of Object.entries(over)) result[k] = deepMerge(base[k], v);
    return result;
}

@Injectable()
export class SettingsService {
    constructor(private readonly prisma: PrismaService) { }

    // GET /settings/:key → value + who saved it last
    async get(companyCode: string, key: string) {
        const settingKey = this.assertKey(key);
        const row = await this.prisma.companySetting.findFirst({
            where: { key: settingKey, company: { code: companyCode } },
            select: { value: true, updatedAt: true, updatedBy: { select: { name: true } } },
        });
        return {
            key: settingKey,
            value: this.withDefaults(settingKey, row?.value),
            updatedAt: row?.updatedAt ?? null, // null = never saved (defaults)
            updatedByName: row?.updatedBy?.name ?? null,
        };
    }

    // For other modules (e.g. work orders in Step 21): the typed value, defaults included
    async getSetting<K extends SettingKey>(companyCode: string, key: K): Promise<SettingValue<K>> {
        const row = await this.prisma.companySetting.findFirst({ where: { key, company: { code: companyCode } }, select: { value: true } });
        return this.withDefaults(key, row?.value);
    }

    // "Today" in the company's time zone (General settings) as a UTC-midnight date (like Prisma @db.Date).
    // Used for due dates, overdue checks and the PPM scheduler.
    async companyToday(companyCode: string, now = new Date()): Promise<Date> {
        const { timezone } = await this.getSetting(companyCode, "general");
        const iso = new Intl.DateTimeFormat("en-CA", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
        return new Date(`${iso}T00:00:00.000Z`);
    }

    // PUT /settings/:key → the whole value is validated (400 with readable messages), then saved
    async save(companyCode: string, userId: string, key: string, body: unknown) {
        const settingKey = this.assertKey(key);
        const parsed = SETTINGS[settingKey].schema.safeParse(body);
        if (!parsed.success) {
            throw new BadRequestException(parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`));
        }

        const company = await this.prisma.company.findUniqueOrThrow({ where: { code: companyCode }, select: { id: true } });
        const value = parsed.data as Prisma.InputJsonValue;
        await this.prisma.companySetting.upsert({
            where: { companyId_key: { companyId: company.id, key: settingKey } },
            create: { companyId: company.id, key: settingKey, value, updatedById: userId },
            update: { value, updatedById: userId },
        });
        return this.get(companyCode, settingKey);
    }

    // ---------- Private helpers ----------

    // Known key or 404
    private assertKey(key: string): SettingKey {
        if (!isSettingKey(key)) throw new NotFoundException(`Unknown setting "${key}"`);
        return key;
    }

    // Defaults + saved value; if the result breaks the rules (old data), the defaults
    private withDefaults<K extends SettingKey>(key: K, saved: unknown): SettingValue<K> {
        const { schema, defaults } = SETTINGS[key];
        const parsed = schema.safeParse(deepMerge(defaults, saved ?? {}));
        return (parsed.success ? parsed.data : defaults) as SettingValue<K>;
    }
}
