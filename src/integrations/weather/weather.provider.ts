/**
 * File: src/integrations/weather/weather.provider.ts
 * Purpose: Weather providers + the factory that picks one from the env:
 *          WEATHER=off → none (null); WEATHER_PROVIDER=open-meteo (default) → OpenMeteoProvider with
 *          WEATHER_BASE_URL (default https://api.open-meteo.com; a paid plan sets its own URL) and the optional
 *          WEATHER_API_KEY (sent as "apikey"). The key comes only from the env — never in code or the repo — and the
 *          request URL is never logged or put in an error message.
 */
import { Logger } from "@nestjs/common";
import { z } from "zod";
import type { WeatherObservation, WeatherProvider } from "./weather.types.js";

export const OPEN_METEO_DEFAULT_URL = "https://api.open-meteo.com";

// The part of the Open-Meteo answer we use (anything else → the reading fails → null)
const openMeteoSchema = z.object({
    utc_offset_seconds: z.number(),
    current: z.object({
        time: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/), // local time of the location (no offset)
        temperature_2m: z.number(),
        apparent_temperature: z.number(),
        relative_humidity_2m: z.number(),
        weather_code: z.number(),
        is_day: z.number(),
    }),
    daily: z.object({
        temperature_2m_max: z.array(z.number()).min(1),
        temperature_2m_min: z.array(z.number()).min(1),
    }),
});

// Open-Meteo forecast API: current values + today's max / min in the company time zone
export class OpenMeteoProvider implements WeatherProvider {
    readonly name = "Open-Meteo";

    constructor(
        private readonly baseUrl: string,
        private readonly apiKey?: string,
    ) { }

    async getCurrent(lat: number, lng: number, timeZone: string, signal?: AbortSignal): Promise<WeatherObservation> {
        const params = new URLSearchParams({
            latitude: String(lat),
            longitude: String(lng),
            current: "temperature_2m,apparent_temperature,relative_humidity_2m,weather_code,is_day",
            daily: "temperature_2m_max,temperature_2m_min",
            timezone: timeZone,
            forecast_days: "1",
        });
        if (this.apiKey) params.set("apikey", this.apiKey);

        const res = await fetch(`${this.baseUrl.replace(/\/+$/, "")}/v1/forecast?${params}`, { signal });
        if (!res.ok) throw new Error(`${this.name} answered ${res.status}`);
        const parsed = openMeteoSchema.safeParse(await res.json());
        if (!parsed.success) throw new Error(`${this.name} answer has an unexpected shape`);
        const { current, daily, utc_offset_seconds } = parsed.data;

        return {
            tempC: current.temperature_2m,
            feelsLikeC: current.apparent_temperature,
            humidity: current.relative_humidity_2m,
            highC: daily.temperature_2m_max[0],
            lowC: daily.temperature_2m_min[0],
            code: current.weather_code,
            isDay: current.is_day === 1,
            // local time − offset = UTC (the front end shows it in the company time zone again)
            observedAt: new Date(Date.parse(`${current.time}:00Z`) - utc_offset_seconds * 1000).toISOString(),
        };
    }
}

// Picks the provider from the env (read once, when the module starts)
export function createWeatherProvider(env: NodeJS.ProcessEnv = process.env): WeatherProvider | null {
    if (env.WEATHER?.toLowerCase() === "off") return null;
    const name = env.WEATHER_PROVIDER || "open-meteo";
    if (name !== "open-meteo") {
        new Logger("WeatherService").warn(`Unknown WEATHER_PROVIDER "${name}" — the weather widget is off`);
        return null;
    }
    return new OpenMeteoProvider(env.WEATHER_BASE_URL || OPEN_METEO_DEFAULT_URL, env.WEATHER_API_KEY || undefined);
}
