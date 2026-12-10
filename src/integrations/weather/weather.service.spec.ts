/**
 * File: src/integrations/weather/weather.service.spec.ts
 * Purpose: Unit tests of the weather integration with a mocked fetch (never the internet):
 *          - Open-Meteo: request (company time zone, apikey only when set), answer → observation (UTC time)
 *          - the env factory (WEATHER=off, unknown provider)
 *          - WeatherService: location (building / Doha), 30-minute cache shared per place, one call for concurrent
 *            requests, failures → null (rejected fetch, HTTP 500, bad answer, 3 s timeout) remembered for 5 minutes
 */
import type { PrismaService } from "../../prisma/prisma.service.js";
import type { SettingsService } from "../../settings/settings.service.js";
import { createWeatherProvider, OpenMeteoProvider } from "./weather.provider.js";
import { DEFAULT_LOCATION, WEATHER_CACHE_MS, WEATHER_FAILURE_CACHE_MS, WEATHER_TIMEOUT_MS, WeatherService } from "./weather.service.js";

// A real-looking Open-Meteo answer (Doha, local time 14:15, UTC+3)
const ANSWER = {
    utc_offset_seconds: 10800,
    current: { time: "2026-07-10T14:15", temperature_2m: 44.1, apparent_temperature: 49.3, relative_humidity_2m: 38, weather_code: 1, is_day: 1 },
    daily: { temperature_2m_max: [46.2], temperature_2m_min: [33.4] },
};

const okResponse = (body: unknown = ANSWER) => ({ ok: true, status: 200, json: async () => body }) as Response;

function setup(building: { latitude: number; longitude: number } | null = null, timezone = "Asia/Qatar") {
    const findFirst = vi.fn(async () => building);
    const prisma = { building: { findFirst } } as unknown as PrismaService;
    const settings = { getSetting: vi.fn(async () => ({ timezone })) } as unknown as SettingsService;
    const provider = new OpenMeteoProvider("https://api.open-meteo.com");
    return { service: new WeatherService(prisma, settings, provider), findFirst };
}

let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
    fetchMock = vi.fn(async () => okResponse());
    vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
});

describe("OpenMeteoProvider", () => {
    it("asks for the current values and today's high / low in the company time zone", async () => {
        const obs = await new OpenMeteoProvider("https://api.open-meteo.com/").getCurrent(25.29, 51.53, "Asia/Qatar");
        const url = new URL(String(fetchMock.mock.calls[0][0]));
        expect(url.origin + url.pathname).toBe("https://api.open-meteo.com/v1/forecast");
        expect(url.searchParams.get("timezone")).toBe("Asia/Qatar");
        expect(url.searchParams.get("current")).toContain("apparent_temperature");
        expect(url.searchParams.has("apikey")).toBe(false);
        expect(obs).toEqual({ tempC: 44.1, feelsLikeC: 49.3, humidity: 38, highC: 46.2, lowC: 33.4, code: 1, isDay: true, observedAt: "2026-07-10T11:15:00.000Z" });
    });

    it("sends the API key only when it is set", async () => {
        await new OpenMeteoProvider("https://customer-api.open-meteo.com", "k123").getCurrent(1, 2, "UTC");
        expect(new URL(String(fetchMock.mock.calls[0][0])).searchParams.get("apikey")).toBe("k123");
    });

    it("throws on an HTTP error or an unexpected answer, without the URL in the message", async () => {
        fetchMock.mockResolvedValueOnce({ ok: false, status: 429, json: async () => ({}) } as Response);
        await expect(new OpenMeteoProvider("https://x", "secret").getCurrent(1, 2, "UTC")).rejects.toThrow("Open-Meteo answered 429");
        fetchMock.mockResolvedValueOnce(okResponse({ current: {} }));
        await expect(new OpenMeteoProvider("https://x", "secret").getCurrent(1, 2, "UTC")).rejects.toThrow(/unexpected shape/);
    });
});

describe("createWeatherProvider", () => {
    it("is Open-Meteo by default, off with WEATHER=off or an unknown provider", () => {
        expect(createWeatherProvider({})?.name).toBe("Open-Meteo");
        expect(createWeatherProvider({ WEATHER: "off" })).toBeNull();
        expect(createWeatherProvider({ WEATHER_PROVIDER: "acme" })).toBeNull();
    });
});

describe("WeatherService", () => {
    it("uses Doha when no ACTIVE building has coordinates, and adds the condition + heat alert", async () => {
        const { service } = setup(null);
        const reading = await service.forCompany("TNT-0001");
        const url = new URL(String(fetchMock.mock.calls[0][0]));
        expect(url.searchParams.get("latitude")).toBe(String(Math.round(DEFAULT_LOCATION.lat * 100) / 100));
        expect(reading).toMatchObject({ tempC: 44.1, condition: "partly-cloudy", label: "Mainly clear", heatAlert: true, source: "Open-Meteo" });
    });

    it("uses the first ACTIVE building with coordinates of the company, rounded to 2 decimals", async () => {
        const { service, findFirst } = setup({ latitude: 25.123456, longitude: 51.987654 });
        await service.forCompany("TNT-0001");
        expect(findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ company: { code: "TNT-0001" }, status: "ACTIVE" }) }));
        const url = new URL(String(fetchMock.mock.calls[0][0]));
        expect([url.searchParams.get("latitude"), url.searchParams.get("longitude")]).toEqual(["25.12", "51.99"]);
    });

    it("reuses the reading for 30 minutes per place (nearby companies share it), then asks again", async () => {
        vi.useFakeTimers();
        const { service } = setup();
        const first = await service.forPlace(25.2854, 51.531, "Asia/Qatar");
        expect(await service.forPlace(25.2851, 51.5312, "Asia/Qatar")).toEqual(first); // same after rounding
        expect(fetchMock).toHaveBeenCalledTimes(1);

        await service.forPlace(25.2854, 51.531, "Asia/Dubai"); // other time zone → other high / low
        expect(fetchMock).toHaveBeenCalledTimes(2);

        vi.advanceTimersByTime(WEATHER_CACHE_MS + 1);
        await service.forPlace(25.2854, 51.531, "Asia/Qatar");
        expect(fetchMock).toHaveBeenCalledTimes(3);
    });

    it("makes one call for requests that arrive while it is running", async () => {
        const { service } = setup();
        const results = await Promise.all([1, 2, 3, 4].map(() => service.forCompany("TNT-0001")));
        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(new Set(results.map((r) => r?.tempC))).toEqual(new Set([44.1]));
    });

    it.each([
        ["a rejected fetch", () => Promise.reject(new TypeError("fetch failed"))],
        ["an HTTP 500", async () => ({ ok: false, status: 500, json: async () => ({}) }) as Response],
        ["a bad answer", async () => okResponse({ hello: "world" })],
    ])("gives null (never throws) on %s, and remembers it for 5 minutes", async (_name, answer) => {
        vi.useFakeTimers();
        fetchMock.mockImplementation(answer);
        const { service } = setup();
        expect(await service.forCompany("TNT-0001")).toBeNull();
        expect(await service.forCompany("TNT-0001")).toBeNull();
        expect(fetchMock).toHaveBeenCalledTimes(1);

        fetchMock.mockImplementation(async () => okResponse());
        vi.advanceTimersByTime(WEATHER_FAILURE_CACHE_MS + 1);
        expect((await service.forCompany("TNT-0001"))?.tempC).toBe(44.1);
    });

    it("gives null after 3 s without an answer and cancels the request", async () => {
        vi.useFakeTimers();
        let signal: AbortSignal | undefined;
        fetchMock.mockImplementation((_url: string, init?: RequestInit) => {
            signal = init?.signal ?? undefined;
            return new Promise(() => { }); // never answers
        });
        const { service } = setup();
        const pending = service.forPlace(25.29, 51.53, "Asia/Qatar");
        await vi.advanceTimersByTimeAsync(WEATHER_TIMEOUT_MS);
        expect(await pending).toBeNull();
        expect(signal?.aborted).toBe(true);
    });

    it("never calls the provider with WEATHER=off", async () => {
        const findFirst = vi.fn();
        const service = new WeatherService({ building: { findFirst } } as unknown as PrismaService, {} as SettingsService, null);
        expect(await service.forCompany("TNT-0001")).toBeNull();
        expect(fetchMock).not.toHaveBeenCalled();
        expect(findFirst).not.toHaveBeenCalled();
    });
});
