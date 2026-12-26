import fs from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { getStore, setEnvironmentContext } from "@netlify/blobs";
import { BlobsServer } from "@netlify/blobs/server";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const require = createRequire(import.meta.url);
const {
  LIMITS,
  createBlobsStore,
  createMemoryStore,
  createUpstreamBudget,
} = require("../src/upstream-budget");
const {
  fetchWeatherPayload,
  geocodeCity,
  geocodeCache,
  openWeatherBreaker,
  requestBuckets,
  weatherCache,
} = require("../src/weather-service");

const NOW = Date.parse("2026-12-26T12:00:00.000Z");
const MINUTE = 60_000;
const exhausted = { code: "UPSTREAM_BUDGET_EXHAUSTED", statusCode: 429 };

async function spendUntilDenied(budget, provider, max) {
  let spent = 0;
  while (spent < max) {
    try {
      await budget.spend(provider);
    } catch (error) {
      expect(error).toMatchObject(exhausted);
      return spent;
    }
    spent += 1;
  }
  return spent;
}

describe("upstream budget", () => {
  it("stays below the provider quotas", () => {
    // OpenWeather: 60 a minute, 1,000,000 a month. Open-Meteo: 5,000 an hour, 300,000 a month.
    expect(LIMITS.openweather.perMinute).toBeLessThanOrEqual(60);
    expect(LIMITS.openweather.perDay * 31).toBeLessThanOrEqual(1_000_000);
    expect(LIMITS["open-meteo"].perMinute * 60).toBeLessThanOrEqual(5_000);
    expect(LIMITS["open-meteo"].perDay * 31).toBeLessThanOrEqual(300_000);
  });

  it("limits a minute and a day and starts again in the next one", async () => {
    let now = NOW;
    const budget = createUpstreamBudget({
      store: createMemoryStore(),
      limits: { openweather: { perMinute: 3, perDay: 5 } },
      now: () => now,
    });
    expect(await spendUntilDenied(budget, "openweather", 10)).toBe(3);
    now += MINUTE;
    expect(await spendUntilDenied(budget, "openweather", 10)).toBe(2);
    now += 86_400_000;
    expect(await spendUntilDenied(budget, "openweather", 10)).toBe(3);
  });

  it("does not spend a part of a request that does not fit", async () => {
    const budget = createUpstreamBudget({
      store: createMemoryStore(),
      limits: { openweather: { perMinute: 3, perDay: 5 } },
      now: () => NOW,
    });
    await budget.spend("openweather", 2);
    await expect(budget.spend("openweather", 2)).rejects.toMatchObject(exhausted);
    await budget.spend("openweather", 1);
  });

  it("counts per instance while the shared store is down or hangs", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const down = async () => {
      throw new Error("blobs are down");
    };
    for (const read of [down, () => new Promise(() => {})]) {
      const budget = createUpstreamBudget({
        store: { read, write: down },
        fallbackStore: createMemoryStore(),
        limits: { openweather: { perMinute: 2, perDay: 5 } },
        now: () => NOW,
        storeTimeoutMs: 20,
      });
      expect(await spendUntilDenied(budget, "openweather", 10)).toBe(2);
    }
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });
});

describe("contention", () => {
  it("refuses instead of calling the provider uncounted", async () => {
    const fallbackStore = createMemoryStore();
    const write = vi.fn(async () => false);
    const budget = createUpstreamBudget({
      store: { read: async () => ({ usage: null }), write },
      fallbackStore,
      now: () => NOW,
    });
    await expect(budget.spend("openweather")).rejects.toMatchObject(exhausted);
    expect(write.mock.calls.length).toBeGreaterThan(5);
    expect((await fallbackStore.read("openweather")).usage).toBeNull();
  });
});

describe("shared budget on Netlify Blobs (local emulator)", () => {
  let server;
  let directory;

  beforeAll(async () => {
    directory = await fs.mkdtemp(path.join(os.tmpdir(), "weather-blobs-"));
    server = new BlobsServer({ directory, token: "local" });
    const { port } = await server.start();
    const url = `http://localhost:${port}`;
    setEnvironmentContext({
      siteID: "site",
      token: "local",
      edgeURL: url,
      uncachedEdgeURL: url,
    });
  });

  afterAll(async () => {
    await server.stop();
    await fs.rm(directory, { recursive: true, force: true });
  });

  /**
   * The emulator checks the ETag and writes in two steps, so its writes are queued here. That
   * Netlify itself checks and writes atomically is its documented behaviour, not proven by this test.
   */
  let writes = Promise.resolve();
  const atomicFetch = (url, options) => {
    if (options?.method !== "put") return fetch(url, options);
    const write = writes.then(() => fetch(url, options));
    writes = write.catch(() => {});
    return write;
  };

  const instance = (name, limits, now = () => NOW) =>
    createUpstreamBudget({
      store: createBlobsStore(getStore({ name, consistency: "strong", fetch: atomicFetch })),
      limits,
      now,
    });

  it("is one limit for all instances", async () => {
    const limits = { openweather: { perMinute: 5, perDay: 100 } };
    const first = instance("sequential", limits);
    const second = instance("sequential", limits);
    expect(await spendUntilDenied(first, "openweather", 3)).toBe(3);
    expect(await spendUntilDenied(second, "openweather", 10)).toBe(2);
    expect(await spendUntilDenied(first, "openweather", 10)).toBe(0);
  });

  it("never exceeds the limit when instances spend at the same time", async () => {
    const limits = { openweather: { perMinute: 5, perDay: 100 } };
    const results = await Promise.allSettled(
      Array.from({ length: 20 }, () => instance("parallel", limits).spend("openweather")),
    );
    const allowed = results.filter((result) => result.status === "fulfilled").length;
    const stored = await getStore({ name: "parallel", consistency: "strong" }).get("openweather", {
      type: "json",
    });
    expect(allowed).toBeGreaterThan(0);
    expect(allowed).toBeLessThanOrEqual(5);
    expect(stored.minuteCount).toBe(allowed);
  });

  it("stores counters only", async () => {
    await instance("content", LIMITS).spend("openweather", 2);
    const store = getStore({ name: "content", consistency: "strong" });
    expect((await store.list()).blobs.map((blob) => blob.key)).toEqual(["openweather"]);
    expect(await store.get("openweather", { type: "json" })).toEqual({
      minute: NOW / MINUTE,
      minuteCount: 2,
      day: Math.floor(NOW / 86_400_000),
      dayCount: 2,
    });
  });
});

describe("weather service with an exhausted budget", () => {
  const coordinates = { apiKey: "k", lat: 41.7, lon: 44.8, ipAddress: "203.0.113.9" };
  const budgetWithout = (...providers) => ({
    spend: vi.fn(async (provider) => {
      if (providers.includes(provider)) {
        throw Object.assign(new Error("over"), exhausted, { isUpstreamFailure: false });
      }
    }),
  });
  const openMeteo = async (url) => {
    expect(url).toContain("api.open-meteo.com");
    return { ok: true, status: 200, json: async () => ({ current: { temperature_2m: 7 } }) };
  };

  beforeEach(() => {
    weatherCache.clear();
    geocodeCache.clear();
    openWeatherBreaker.reset();
    requestBuckets.clear();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("answers from Open-Meteo without calling OpenWeather or opening the circuit", async () => {
    const upstreamBudget = budgetWithout("openweather");
    for (let lat = 1; lat <= 6; lat += 1) {
      const payload = await fetchWeatherPayload({
        ...coordinates,
        lat,
        fetchImpl: openMeteo,
        upstreamBudget,
      });
      expect(payload.current.temp).toBe(7);
    }
    expect(openWeatherBreaker.getState()).toBe("CLOSED");
    expect(upstreamBudget.spend).toHaveBeenCalledWith("openweather", 2);
    expect(upstreamBudget.spend).toHaveBeenCalledWith("open-meteo", 1);
  });

  it("answers with the stale forecast first", async () => {
    vi.useFakeTimers({ now: NOW });
    weatherCache.set("41.7:44.8:metric", { current: { temp: 3 }, meta: {} });
    vi.setSystemTime(NOW + 10 * MINUTE);
    const payload = await fetchWeatherPayload({
      ...coordinates,
      fetchImpl: () => expect.unreachable(),
      upstreamBudget: budgetWithout("openweather", "open-meteo"),
    });
    expect(payload).toMatchObject({ current: { temp: 3 }, meta: { stale: true } });
  });

  it("answers 429 when nothing is cached and both budgets are spent", async () => {
    const options = {
      fetchImpl: () => expect.unreachable(),
      upstreamBudget: budgetWithout("openweather", "open-meteo"),
    };
    await expect(fetchWeatherPayload({ ...coordinates, ...options })).rejects.toMatchObject(
      exhausted,
    );
    await expect(geocodeCity({ apiKey: "k", query: "Tbilisi", ...options })).rejects.toMatchObject(
      exhausted,
    );
  });

  it("spends one more call for every retry", async () => {
    const upstreamBudget = budgetWithout();
    let calls = 0;
    await geocodeCity({
      apiKey: "k",
      query: "Tbilisi",
      upstreamBudget,
      fetchImpl: async () => {
        calls += 1;
        if (calls < 3) throw new Error("network");
        return { ok: true, status: 200, json: async () => [] };
      },
    });
    expect(calls).toBe(3);
    expect(upstreamBudget.spend).toHaveBeenCalledTimes(3);
  });
});
