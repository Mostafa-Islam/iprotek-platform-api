/**
 * File: src/integrations/weather/weather.module.ts
 * Purpose: Weather integration (external system, §3.1-5). Exports WeatherService (used by the core dashboard).
 *          The provider is picked from the env once at start (createWeatherProvider): WEATHER=off → none.
 */
import { Module } from "@nestjs/common";
import { SettingsModule } from "../../settings/settings.module.js";
import { createWeatherProvider } from "./weather.provider.js";
import { WeatherService } from "./weather.service.js";
import { WEATHER_PROVIDER } from "./weather.types.js";

@Module({
    imports: [SettingsModule], // core: the company time zone
    providers: [{ provide: WEATHER_PROVIDER, useFactory: () => createWeatherProvider() }, WeatherService],
    exports: [WeatherService],
})
export class WeatherModule { }
