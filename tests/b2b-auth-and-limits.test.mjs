import { createRequire } from "node:module";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const { createApp } = require("../src/server");
const {
  MAX_RATE_BUCKETS,
  geocodeCache,
  openWeatherBreaker,
  requestBuckets,
  weatherCache,
} = require("../src/weather-service");
const { handler: b2bAnomalyHandler } = require("../netlify/functions/b2b-anomaly");
const { handler: geocodeHandler } = require("../netlify/functions/geocode");

const KEY = "b2b-test-key";
const ANOMALY_URL = "/api/v2/b2b/anomaly?lat=41.7&lon=44.8";
const originalFetch = global.fetch;
const originalEnv = {
  B2B_API_KEY: process.env.B2B_API_KEY,
  OPENWEATHER_API_KEY: process.env.OPENWEATHER_API_KEY,
};

function restoreEnv(name, value) {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

let upstreamCalls;

async function upstream(url) {
  upstreamCalls += 1;
  const json = async () => {
    if (url.includes("/geo/")) return [{ name: "Tbilisi", country: "GE", lat: 41.7, lon: 44.8 }];
    if (url.includes("/weather?")) {
      return {
        name: "Tbilisi",
        dt: 1776156348,
        timezone: 14400,
        coord: { lat: 41.7, lon: 44.8 },
        sys: { country: "GE" },
        main: { temp: 14, feels_like: 13, humidity: 55, pressure: 1015 },
        weather: [{ main: "Clear", icon: "01d" }],
        wind: { speed: 4, deg: 180 },
        visibility: 8000,
      };
    }
    return { list: [], city: { timezone: 14400 } };
  };
  return { ok: true, status: 200, json };
}

beforeEach(() => {
  upstreamCalls = 0;
  weatherCache.clear();
  geocodeCache.clear();
  openWeatherBreaker.reset();
  requestBuckets.clear();
  process.env.B2B_API_KEY = KEY;
  process.env.OPENWEATHER_API_KEY = "test-key";
  global.fetch = upstream;
});

afterEach(() => {
  global.fetch = originalFetch;
  restoreEnv("B2B_API_KEY", originalEnv.B2B_API_KEY);
  restoreEnv("OPENWEATHER_API_KEY", originalEnv.OPENWEATHER_API_KEY);
});

describe("B2B API key", () => {
  it("rejects a missing or wrong key before any upstream call", async () => {
    const app = createApp({ apiKey: "test-key", b2bApiKey: KEY, fetchImpl: upstream });

    for (const headers of [{}, { "x-api-key": "wrong" }]) {
      const response = await app.request(ANOMALY_URL, { headers });
      expect(response.status).toBe(401);
      expect((await response.json()).code).toBe("INVALID_API_KEY");

      const lambda = await b2bAnomalyHandler({
        queryStringParameters: { lat: "41.7", lon: "44.8" },
        headers,
      });
      expect(lambda.statusCode).toBe(401);
    }
    expect(upstreamCalls).toBe(0);
  });

  it("accepts the right key and keeps the response out of shared caches", async () => {
    const app = createApp({ apiKey: "test-key", b2bApiKey: KEY, fetchImpl: upstream });
    const response = await app.request(ANOMALY_URL, { headers: { "x-api-key": KEY } });
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toMatch(/^private/);

    const lambda = await b2bAnomalyHandler({
      queryStringParameters: { lat: "41.7", lon: "44.8" },
      headers: { "x-api-key": KEY },
    });
    expect(lambda.statusCode).toBe(200);
    expect(lambda.headers["Cache-Control"]).toMatch(/^private/);
  });

  it("stays closed when the server has no key configured", async () => {
    const app = createApp({ apiKey: "test-key", fetchImpl: upstream });
    const response = await app.request(ANOMALY_URL, { headers: { "x-api-key": "" } });
    expect(response.status).toBe(503);
    expect((await response.json()).code).toBe("B2B_KEY_NOT_CONFIGURED");

    delete process.env.B2B_API_KEY;
    const lambda = await b2bAnomalyHandler({ queryStringParameters: {}, headers: {} });
    expect(lambda.statusCode).toBe(503);
    expect(upstreamCalls).toBe(0);
  });

  it("leaves the public weather endpoint open", async () => {
    const app = createApp({ apiKey: "test-key", b2bApiKey: KEY, fetchImpl: upstream });
    expect((await app.request("/api/weather?lat=41.7&lon=44.8")).status).toBe(200);
  });
});

describe("rate limiter", () => {
  it("does not let a client escape its bucket with X-Forwarded-For", async () => {
    const app = createApp({ apiKey: "test-key", fetchImpl: upstream });
    const env = { incoming: { socket: { remoteAddress: "203.0.113.7" } } };
    const statuses = [];
    for (let i = 0; i < 61; i += 1) {
      const response = await app.request(
        "/api/weather?lat=41.7&lon=44.8",
        { headers: { "x-forwarded-for": `198.51.100.${i}` } },
        env,
      );
      statuses.push(response.status);
    }
    expect(statuses[59]).toBe(200);
    expect(statuses[60]).toBe(429);
    expect([...requestBuckets.keys()]).toEqual(["203.0.113.7"]);
  });

  it("limits uncached geocode lookups", async () => {
    const headers = { "x-nf-client-connection-ip": "203.0.113.8" };
    const statuses = [];
    for (let i = 0; i < 61; i += 1) {
      const response = await geocodeHandler({ queryStringParameters: { q: `city ${i}` }, headers });
      statuses.push(response.statusCode);
    }
    expect(statuses[59]).toBe(200);
    expect(statuses[60]).toBe(429);
    expect(upstreamCalls).toBe(60);
  });

  it("keeps the number of buckets bounded", async () => {
    const now = Date.now();
    for (let i = 0; i < MAX_RATE_BUCKETS; i += 1) {
      requestBuckets.set(`ip-${i}`, { count: 1, resetAt: i < 5 ? now - 1 : now + 60_000 });
    }
    const app = createApp({ apiKey: "test-key", fetchImpl: upstream });
    const request = (ip) =>
      app.request(
        "/api/weather?lat=41.7&lon=44.8",
        {},
        {
          incoming: { socket: { remoteAddress: ip } },
        },
      );

    await request("203.0.113.9");
    expect(requestBuckets.size).toBe(MAX_RATE_BUCKETS - 4);
    for (let i = 0; i < 10; i += 1) await request(`203.0.113.${100 + i}`);
    expect(requestBuckets.size).toBe(MAX_RATE_BUCKETS);
  });
});
