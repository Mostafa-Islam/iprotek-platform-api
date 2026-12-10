/**
 * File: src/integrations/weather/weather.types.ts
 * Purpose: Shapes of the weather integration (external system, §3.1-5):
 *          - WeatherObservation: what a provider returns (raw numbers + the WMO weather code)
 *          - WeatherReading: what GET /dashboard/weather sends (observation + condition, label, heat alert)
 *          - WeatherProvider: the interface every provider implements (Open-Meteo now; a paid one later)
 */

// Conditions the front end maps to an icon (features/dashboard/weather-icons.ts — keep both lists the same)
export const WEATHER_CONDITIONS = ["clear", "partly-cloudy", "cloudy", "fog", "drizzle", "rain", "snow", "thunderstorm", "unknown"] as const;
export type WeatherCondition = (typeof WEATHER_CONDITIONS)[number];

// One reading from a provider (temperatures in °C)
export type WeatherObservation = {
    tempC: number;
    feelsLikeC: number; // "apparent temperature"
    humidity: number; // %
    highC: number; // today's max (company time zone)
    lowC: number; // today's min
    code: number; // WMO weather code
    isDay: boolean;
    observedAt: string; // UTC ISO time of the reading
};

// What the dashboard gets
export type WeatherReading = WeatherObservation & {
    condition: WeatherCondition;
    label: string; // e.g. "Partly cloudy"
    heatAlert: boolean; // feels like ≥ HEAT_ALERT_FEELS_LIKE_C
    source: string; // e.g. "Open-Meteo" (attribution)
};

// A weather provider. May throw on any problem — WeatherService turns failures into null.
export interface WeatherProvider {
    readonly name: string;
    getCurrent(lat: number, lng: number, timeZone: string, signal?: AbortSignal): Promise<WeatherObservation>;
}

// DI token of the provider (null = weather off)
export const WEATHER_PROVIDER = Symbol("WEATHER_PROVIDER");
