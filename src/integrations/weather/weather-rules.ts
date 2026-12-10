/**
 * File: src/integrations/weather/weather-rules.ts
 * Purpose: THE weather rules (pure, unit-tested — the front end has none):
 *          - HEAT_ALERT_FEELS_LIKE_C: "feels like" at or above it → heat alert on the dashboard
 *          - describeWeatherCode(): WMO weather code → condition (icon on the front end) + readable label
 *          - toReading(): a provider's observation → what the dashboard gets
 */
import type { WeatherCondition, WeatherObservation, WeatherReading } from "./weather.types.js";

// "Extreme heat — plan outdoor work carefully" from this "feels like" temperature (°C)
export const HEAT_ALERT_FEELS_LIKE_C = 45;

export function isHeatAlert(feelsLikeC: number): boolean {
    return feelsLikeC >= HEAT_ALERT_FEELS_LIKE_C;
}

// WMO weather interpretation codes (the ones Open-Meteo uses)
const CODES: Record<number, [WeatherCondition, string]> = {
    0: ["clear", "Clear sky"],
    1: ["partly-cloudy", "Mainly clear"],
    2: ["partly-cloudy", "Partly cloudy"],
    3: ["cloudy", "Overcast"],
    45: ["fog", "Fog"],
    48: ["fog", "Freezing fog"],
    51: ["drizzle", "Light drizzle"],
    53: ["drizzle", "Drizzle"],
    55: ["drizzle", "Heavy drizzle"],
    56: ["drizzle", "Freezing drizzle"],
    57: ["drizzle", "Freezing drizzle"],
    61: ["rain", "Light rain"],
    63: ["rain", "Rain"],
    65: ["rain", "Heavy rain"],
    66: ["rain", "Freezing rain"],
    67: ["rain", "Freezing rain"],
    71: ["snow", "Light snow"],
    73: ["snow", "Snow"],
    75: ["snow", "Heavy snow"],
    77: ["snow", "Snow grains"],
    80: ["rain", "Light showers"],
    81: ["rain", "Showers"],
    82: ["rain", "Heavy showers"],
    85: ["snow", "Snow showers"],
    86: ["snow", "Heavy snow showers"],
    95: ["thunderstorm", "Thunderstorm"],
    96: ["thunderstorm", "Thunderstorm with hail"],
    99: ["thunderstorm", "Thunderstorm with hail"],
};

// Unknown code → "unknown" (the widget still shows the temperatures)
export function describeWeatherCode(code: number): { condition: WeatherCondition; label: string } {
    const hit = CODES[code];
    return hit ? { condition: hit[0], label: hit[1] } : { condition: "unknown", label: "Unknown conditions" };
}

// Observation → reading (condition, label and heat alert added here, never in the browser)
export function toReading(obs: WeatherObservation, source: string): WeatherReading {
    return { ...obs, ...describeWeatherCode(obs.code), heatAlert: isHeatAlert(obs.feelsLikeC), source };
}
