/**
 * File: src/integrations/weather/weather-rules.spec.ts
 * Purpose: Unit tests of the weather rules: WMO code → condition + label, the heat-alert rule (≥ 45 °C feels like),
 *          observation → reading.
 */
import { describeWeatherCode, HEAT_ALERT_FEELS_LIKE_C, isHeatAlert, toReading } from "./weather-rules.js";
import { WEATHER_CONDITIONS } from "./weather.types.js";

describe("describeWeatherCode", () => {
    it.each([
        [0, "clear", "Clear sky"],
        [2, "partly-cloudy", "Partly cloudy"],
        [3, "cloudy", "Overcast"],
        [45, "fog", "Fog"],
        [53, "drizzle", "Drizzle"],
        [63, "rain", "Rain"],
        [81, "rain", "Showers"],
        [73, "snow", "Snow"],
        [95, "thunderstorm", "Thunderstorm"],
        [99, "thunderstorm", "Thunderstorm with hail"],
    ])("code %i → %s (%s)", (code, condition, label) => {
        expect(describeWeatherCode(code)).toEqual({ condition, label });
    });

    it("gives 'unknown' for a code it doesn't know", () => {
        expect(describeWeatherCode(42)).toEqual({ condition: "unknown", label: "Unknown conditions" });
        expect(describeWeatherCode(-1).condition).toBe("unknown");
    });

    it("only uses conditions the front end knows", () => {
        for (let code = 0; code < 100; code++) expect(WEATHER_CONDITIONS).toContain(describeWeatherCode(code).condition);
    });
});

describe("heat alert", () => {
    it("starts at 45 °C feels like", () => {
        expect(HEAT_ALERT_FEELS_LIKE_C).toBe(45);
        expect(isHeatAlert(44.9)).toBe(false);
        expect(isHeatAlert(45)).toBe(true);
        expect(isHeatAlert(51.3)).toBe(true);
    });

    it("is set on the reading from the feels-like temperature, not the air temperature", () => {
        const obs = { tempC: 41, feelsLikeC: 46.2, humidity: 30, highC: 43, lowC: 33, code: 0, isDay: true, observedAt: "2026-07-10T09:00:00.000Z" };
        expect(toReading(obs, "Open-Meteo")).toEqual({ ...obs, condition: "clear", label: "Clear sky", heatAlert: true, source: "Open-Meteo" });
        expect(toReading({ ...obs, tempC: 47, feelsLikeC: 44 }, "Open-Meteo").heatAlert).toBe(false);
    });
});
