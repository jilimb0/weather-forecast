const logger = require("./logger");

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;
const MAX_WRITE_ATTEMPTS = 12;
const MAX_BACKOFF_MS = 200;
const STORE_TIMEOUT_MS = 1500;
/** Then the request is refused: a function has about 10 seconds for everything. */
const SPEND_DEADLINE_MS = 3000;

/**
 * Site-wide limits, below the free quotas so that a burst at the edge of a window still fits a day.
 * OpenWeather: 60 calls a minute, 1,000,000 a month (31 x 30,000 = 930,000).
 * Open-Meteo: 5,000 an hour (60 x 80 = 4,800), 10,000 a day, 300,000 a month (31 x 9,000 = 279,000).
 */
const LIMITS = {
  openweather: { perMinute: 50, perDay: 30_000 },
  "open-meteo": { perMinute: 80, perDay: 9_000 },
};

function createBudgetError() {
  const err = new Error("The site has reached its weather data limit. Please try again shortly.");
  err.statusCode = 429;
  err.code = "UPSTREAM_BUDGET_EXHAUSTED";
  // Nothing is wrong with the provider: the circuit breaker must not count this.
  err.isUpstreamFailure = false;
  return err;
}

/** Counters after spending `cost`, or null when it does not fit. */
function addUsage(usage, { perMinute, perDay }, cost, now) {
  const minute = Math.floor(now / MINUTE_MS);
  const day = Math.floor(now / DAY_MS);
  const minuteCount = (usage?.minute === minute ? usage.minuteCount : 0) + cost;
  const dayCount = (usage?.day === day ? usage.dayCount : 0) + cost;
  if (minuteCount > perMinute || dayCount > perDay) return null;
  return { minute, minuteCount, day, dayCount };
}

/** One process only: for tests and as the fallback while the shared store is unavailable. */
function createMemoryStore() {
  const entries = new Map();
  return {
    read: async (provider) => ({ usage: entries.get(provider) ?? null }),
    write: async (provider, usage, previous) => {
      if ((entries.get(provider) ?? null) !== previous.usage) return false;
      entries.set(provider, usage);
      return true;
    },
  };
}

/**
 * Shared by every function instance. `blobs` must read with strong consistency; the ETag makes a
 * write fail when another instance has written in between. Holds four numbers per provider.
 */
function createBlobsStore(blobs) {
  return {
    read: async (provider) => {
      const entry = await blobs.getWithMetadata(provider, { type: "json" });
      return { usage: entry?.data ?? null, etag: entry?.etag };
    },
    write: async (provider, usage, { etag }) => {
      const condition = etag ? { onlyIfMatch: etag } : { onlyIfNew: true };
      return (await blobs.setJSON(provider, usage, condition)).modified;
    },
  };
}

async function withTimeout(promise, timeoutMs) {
  let timer;
  const timeout = new Promise((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error("The budget store timed out")), timeoutMs);
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

async function spendFrom(store, provider, limits, cost, now, timeoutMs = STORE_TIMEOUT_MS) {
  const startedAt = performance.now();
  for (let attempt = 0; attempt < MAX_WRITE_ATTEMPTS; attempt += 1) {
    if (performance.now() - startedAt > SPEND_DEADLINE_MS) return false;
    const previous = await withTimeout(store.read(provider), timeoutMs);
    const next = addUsage(previous.usage, limits, cost, now());
    if (!next) return false;
    if (await withTimeout(store.write(provider, next, previous), timeoutMs)) return true;
    const maxDelayMs = Math.min(MAX_BACKOFF_MS, 20 * 2 ** attempt);
    await new Promise((resolve) => setTimeout(resolve, Math.random() * maxDelayMs));
  }
  // Too many instances spend at once: refuse instead of calling the provider uncounted.
  return false;
}

const processStore = createMemoryStore();

function createUpstreamBudget({
  store,
  fallbackStore = processStore,
  limits = LIMITS,
  now = Date.now,
  storeTimeoutMs = STORE_TIMEOUT_MS,
}) {
  return {
    /** Reserves calls to a provider before they are made. Throws 429 when they do not fit. */
    async spend(provider, cost = 1) {
      let allowed;
      try {
        allowed = await spendFrom(store, provider, limits[provider], cost, now, storeTimeoutMs);
      } catch (error) {
        logger.warn("shared_budget_unavailable_counting_per_instance", { reason: error?.message });
        allowed = await spendFrom(fallbackStore, provider, limits[provider], cost, now);
      }
      if (!allowed) throw createBudgetError();
    },
  };
}

/** For the standalone server, which is not limited here. */
const UNLIMITED_BUDGET = { spend: async () => {} };

module.exports = {
  LIMITS,
  UNLIMITED_BUDGET,
  createBlobsStore,
  createMemoryStore,
  createUpstreamBudget,
};
