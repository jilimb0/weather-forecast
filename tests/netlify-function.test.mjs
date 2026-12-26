import { createRequire } from "node:module";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const { weatherHandler, geocodeHandler, b2bAnomalyHandler } = require("../src/netlify-handlers");

const originalFetch = global.fetch;
const originalApiKey = process.env.OPENWEATHER_API_KEY;
const originalB2bApiKey = process.env.B2B_API_KEY;

function createForecastList() {
  const base = 1776242748;
  return Array.from({ length: 40 }, (_, idx) => ({
    dt: base + idx * 10800,
    main: {
      temp: 10 + idx * 0.4,
      temp_min: 9 + idx * 0.3,
      temp_max: 11 + idx * 0.5,
      feels_like: 8 + idx * 0.35,
    },
    weather: [{ main: idx % 2 ? "Clouds" : "Clear", icon: idx % 2 ? "03d" : "01d" }],
    pop: (idx % 5) / 10,
  }));
}

beforeEach(() => {
  process.env.OPENWEATHER_API_KEY = "test-key";
  process.env.B2B_API_KEY = "b2b-key";
});

afterEach(() => {
  global.fetch = originalFetch;
  process.env.OPENWEATHER_API_KEY = originalApiKey;
  if (originalB2bApiKey === undefined) delete process.env.B2B_API_KEY;
  else process.env.B2B_API_KEY = originalB2bApiKey;
});

describe("netlify weather function", () => {
  it("returns v2 payload", async () => {
    global.fetch = async (url) => {
      if (url.includes("/weather?")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            name: "Tbilisi",
            dt: 1776156348,
            timezone: 14400,
            coord: { lat: 41.7, lon: 44.8 },
            sys: { country: "GE" },
            main: { temp: 11, feels_like: 9, humidity: 37, pressure: 1021 },
            weather: [{ main: "Clouds", icon: "03d" }],
            wind: { speed: 5, deg: 200 },
            visibility: 10000,
          }),
        };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({ list: createForecastList(), city: { timezone: 14400 } }),
      };
    };

    const response = await weatherHandler({
      queryStringParameters: { lat: "41.7", lon: "44.8" },
      headers: {},
    });
    const payload = JSON.parse(response.body);

    expect(response.statusCode).toBe(200);
    expect(payload.hourly).toHaveLength(8);
    expect(payload.daily).toHaveLength(5);
    expect(payload.meta.requestId).toBeTruthy();
  });

  it("returns 400 for invalid coordinates", async () => {
    global.fetch = async () => ({ ok: true, status: 200, json: async () => ({}) });

    const response = await weatherHandler({
      queryStringParameters: { lat: "200", lon: "44.8" },
      headers: {},
    });
    expect(response.statusCode).toBe(400);
  });
});

describe("netlify geocode function", () => {
  it("returns search results", async () => {
    global.fetch = async () => ({
      ok: true,
      status: 200,
      json: async () => [{ name: "Tbilisi", country: "GE", lat: 41.7, lon: 44.8 }],
    });

    const response = await geocodeHandler({ queryStringParameters: { q: "tbil" }, headers: {} });
    const payload = JSON.parse(response.body);

    expect(response.statusCode).toBe(200);
    expect(payload.results[0].name).toBe("Tbilisi");
    expect(response.headers["Cache-Control"]).toContain("max-age=3600");
  });
});

describe("netlify b2b-anomaly function", () => {
  it("returns deterministic integer bps anomaly payload", async () => {
    global.fetch = async (url) => {
      if (url.includes("/weather?")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            name: "Tbilisi",
            dt: 1776156348,
            timezone: 14400,
            coord: { lat: 41.7, lon: 44.8 },
            sys: { country: "GE" },
            main: { temp: 14, feels_like: 13, humidity: 55, pressure: 1015 },
            weather: [{ main: "Rain", icon: "10d" }],
            rain: { "1h": 2.5 },
            wind: { speed: 6.2, deg: 180 },
            visibility: 8000,
          }),
        };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({ list: createForecastList(), city: { timezone: 14400 } }),
      };
    };

    const response = await b2bAnomalyHandler({
      queryStringParameters: { lat: "41.7", lon: "44.8" },
      headers: { "x-api-key": "b2b-key" },
    });
    const payload = JSON.parse(response.body);

    expect(response.statusCode).toBe(200);
    expect(Number.isInteger(payload.weatherAnomalyFactorBps)).toBe(true);
    expect(payload.weatherAnomalyFactorBps).toBeGreaterThanOrEqual(6500);
    expect(payload.weatherAnomalyFactorBps).toBeLessThanOrEqual(10000);
  });
});

describe("open-meteo fallback", () => {
  it("falls back to open-meteo when OpenWeather fails and cache is cold", async () => {
    global.fetch = async (url) => {
      if (url.includes("api.openweathermap.org")) {
        return { ok: false, status: 503, text: async () => "upstream down" };
      }
      if (url.includes("api.open-meteo.com")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            timezone_abbreviation: "GET",
            utc_offset_seconds: 14400,
            current: {
              temperature_2m: 16.5,
              apparent_temperature: 15.8,
              relative_humidity_2m: 60,
              surface_pressure: 1014,
              wind_speed_10m: 3.4,
              wind_direction_10m: 190,
              precipitation: 0.4,
              weather_code: 3,
            },
            hourly: {
              time: ["2026-12-20T12:00", "2026-12-20T15:00", "2026-12-20T18:00"],
              temperature_2m: [16.5, 17.0, 15.2],
              precipitation_probability: [20, 40, 10],
              weather_code: [3, 61, 2],
            },
            daily: {
              time: ["2026-12-20", "2026-12-21"],
              temperature_2m_max: [18, 17],
              temperature_2m_min: [10, 9],
              weather_code: [3, 1],
              precipitation_probability_max: [40, 10],
            },
          }),
        };
      }
      throw new Error(`Unexpected URL: ${url}`);
    };

    const response = await weatherHandler({
      queryStringParameters: { lat: "42.1", lon: "43.1" },
      headers: {},
    });
    const payload = JSON.parse(response.body);
    expect(response.statusCode).toBe(200);
    expect(payload.current.temp).toBe(16.5);
    expect(payload.meta.provider).toBe("open-meteo");
    expect(payload.meta.fallback).toBe(true);
    // The v2 contract the page renders (ADR-0002).
    expect(payload.location.timezone).toBe(14400);
    expect(payload.current).toMatchObject({
      wind: { speed: 3.4, deg: 190 },
      precipitationMmPerHour: 0.4,
      visibility: 10000,
    });
    expect(payload.daily[0].temp).toEqual({ min: 10, max: 18, day: 14 });
    expect(new Date((payload.daily[0].dt + 14400) * 1000).toISOString()).toBe(
      "2026-12-20T12:00:00.000Z",
    );
    expect(Date.parse(payload.meta.fetchedAt)).not.toBeNaN();
  });
});
