import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import b2bAnomaly, { config as b2bConfig } from "../netlify/functions/b2b-anomaly.mjs";
import geocode, { config as geocodeConfig } from "../netlify/functions/geocode.mjs";
import weather, { config as weatherConfig } from "../netlify/functions/weather.mjs";

const require = createRequire(import.meta.url);
const { geocodeCache, openWeatherBreaker, requestBuckets } = require("../src/weather-service");

const rootDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const context = { ip: "203.0.113.20" };

describe("Netlify function entry points", () => {
  let warn;

  beforeEach(() => {
    geocodeCache.clear();
    openWeatherBreaker.reset();
    requestBuckets.clear();
    vi.stubEnv("OPENWEATHER_API_KEY", "test-key");
    vi.stubEnv("B2B_API_KEY", "b2b-key");
    warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    warn.mockRestore();
  });

  it("answers a Request with a Response, and works without Blobs", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        status: 200,
        json: async () => [{ name: "Tbilisi", country: "GE", lat: 41.7, lon: 44.8 }],
      })),
    );
    const response = await geocode(new Request("https://site.test/api/geocode?q=Tbilisi"), context);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toContain("public");
    expect((await response.json()).results[0].label).toBe("Tbilisi, GE");
    expect([...requestBuckets.keys()]).toEqual([context.ip]);
    expect(warn.mock.calls.flat().join("\n")).not.toContain(context.ip);
  });

  it("keeps validation and the B2B key check", async () => {
    const badRequest = await weather(new Request("https://site.test/api/weather?lat=x"), context);
    expect(badRequest.status).toBe(400);
    const url = "https://site.test/api/v2/b2b/anomaly?lat=1&lon=1";
    expect((await b2bAnomaly(new Request(url), context)).status).toBe(401);
  });

  it("serves every public route once, with at most two rate limit rules (free plan)", () => {
    expect(weatherConfig.path).toBe("/api/weather");
    expect(geocodeConfig.path).toBe("/api/geocode");
    expect(b2bConfig.path).toBe("/api/v2/b2b/anomaly");
    const rules = [weatherConfig, geocodeConfig, b2bConfig].filter((config) => config.rateLimit);
    expect(rules).toHaveLength(2);
    for (const { rateLimit } of rules) {
      expect(rateLimit.aggregateBy).toEqual(["ip", "domain"]);
      expect(rateLimit.windowSize).toBeLessThanOrEqual(180);
    }
    // A function with `path` has no /.netlify/functions/* address, so a redirect there would be 404.
    const toml = fs.readFileSync(path.join(rootDir, "netlify.toml"), "utf8");
    expect(toml).not.toContain("/.netlify/functions/");
  });

  it("requires no third-party package, because the bundler would leave it out", () => {
    const pending = ["src/netlify-handlers.js", "src/upstream-budget.js"];
    const seen = new Set();
    while (pending.length > 0) {
      const file = pending.pop();
      if (seen.has(file)) continue;
      seen.add(file);
      const source = fs.readFileSync(path.join(rootDir, file), "utf8");
      for (const [, name] of source.matchAll(/require\("([^"]+)"\)/g)) {
        expect(name, file).toMatch(/^(\.\/|node:)/);
        if (name.startsWith("./")) pending.push(`src/${name.slice(2)}.js`);
      }
    }
    expect(seen.size).toBeGreaterThan(4);
  });
});
