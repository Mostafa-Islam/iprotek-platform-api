/**
 * File: src/integrations/weather/weather.service.ts
 * Purpose: Current weather for a company (GET /dashboard/weather). Never throws for a provider problem:
 *          - location: the company's first ACTIVE building (by code) with latitude / longitude, otherwise Doha
 *          - time zone: the company's General setting (today's high / low are for the company's day)
 *          - cache in memory per place (lat / lng rounded to 2 decimals + time zone): 30 minutes → every user of a
 *            company (and nearby companies) shares one call; while a call is running, others wait for the same promise
 *          - timeout 3 s; any failure (timeout, HTTP error, bad answer) → null, remembered for 5 minutes so an outage
 *            doesn't add 3 s to every dashboard
 */
import { Inject, Injectable, Logger, Optional } from "@nestjs/common";
import { PrismaService } from "../../prisma/prisma.service.js";
import { SettingsService } from "../../settings/settings.service.js";
import { toReading } from "./weather-rules.js";
import { WEATHER_PROVIDER, type WeatherProvider, type WeatherReading } from "./weather.types.js";

export const WEATHER_CACHE_MS = 30 * 60_000;
export const WEATHER_FAILURE_CACHE_MS = 5 * 60_000;
export const WEATHER_TIMEOUT_MS = 3_000;
// Fallback location: Doha
export const DEFAULT_LOCATION = { lat: 25.2854, lng: 51.531 };

type CacheEntry = { expiresAt: number; value: Promise<WeatherReading | null> };

const round2 = (n: number) => Math.round(n * 100) / 100;

@Injectable()
export class WeatherService {
    private readonly logger = new Logger(WeatherService.name);
    private readonly cache = new Map<string, CacheEntry>();

    constructor(
        private readonly prisma: PrismaService,
        private readonly settings: SettingsService, // core: the company time zone
        @Optional() @Inject(WEATHER_PROVIDER) private readonly provider: WeatherProvider | null, // null = WEATHER=off
    ) { }

    // GET /dashboard/weather
    async forCompany(companyCode: string): Promise<WeatherReading | null> {
        if (!this.provider) return null;
        const [place, general] = await Promise.all([this.location(companyCode), this.settings.getSetting(companyCode, "general")]);
        return this.forPlace(place.lat, place.lng, general.timezone);
    }

    // Cached reading of one place (shared promise while the call runs)
    async forPlace(lat: number, lng: number, timeZone: string): Promise<WeatherReading | null> {
        const provider = this.provider;
        if (!provider) return null;
        const [rlat, rlng] = [round2(lat), round2(lng)];
        const key = `${rlat},${rlng},${timeZone}`;
        const now = Date.now();

        const hit = this.cache.get(key);
        if (hit && hit.expiresAt > now) return hit.value;

        // Drop old entries (the map stays small: one per place)
        for (const [k, e] of this.cache) if (e.expiresAt <= now) this.cache.delete(k);

        // Running → never expires; once settled → 30 min (reading) or 5 min (failure)
        const entry: CacheEntry = { expiresAt: Number.POSITIVE_INFINITY, value: Promise.resolve(null) };
        entry.value = this.fetchSafe(provider, rlat, rlng, timeZone).then((reading) => {
            entry.expiresAt = Date.now() + (reading ? WEATHER_CACHE_MS : WEATHER_FAILURE_CACHE_MS);
            return reading;
        });
        this.cache.set(key, entry);
        return entry.value;
    }

    // One provider call with the 3 s timeout; never rejects
    private async fetchSafe(provider: WeatherProvider, lat: number, lng: number, timeZone: string): Promise<WeatherReading | null> {
        const controller = new AbortController();
        let timer: ReturnType<typeof setTimeout> | undefined;
        const timeout = new Promise<never>((_, reject) => {
            timer = setTimeout(() => {
                controller.abort();
                reject(new Error(`no answer within ${WEATHER_TIMEOUT_MS / 1000} s`));
            }, WEATHER_TIMEOUT_MS);
        });
        try {
            const obs = await Promise.race([provider.getCurrent(lat, lng, timeZone, controller.signal), timeout]);
            return toReading(obs, provider.name);
        } catch (e) {
            // Short reason only (no URL → no API key in the logs)
            this.logger.warn(`Weather unavailable (${provider.name}): ${e instanceof Error ? e.message : "unknown error"}`);
            return null;
        } finally {
            clearTimeout(timer);
        }
    }

    // First ACTIVE building with coordinates (by code), else Doha
    private async location(companyCode: string): Promise<{ lat: number; lng: number }> {
        const b = await this.prisma.building.findFirst({
            where: { company: { code: companyCode }, status: "ACTIVE", latitude: { not: null }, longitude: { not: null } },
            orderBy: { code: "asc" },
            select: { latitude: true, longitude: true },
        });
        return b?.latitude != null && b.longitude != null ? { lat: Number(b.latitude), lng: Number(b.longitude) } : DEFAULT_LOCATION;
    }
}
