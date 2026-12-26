const { createHash, timingSafeEqual } = require("node:crypto");
const logger = require("./logger");
const { ResilientCache } = require("./cache");
const { CircuitBreaker } = require("./circuit-breaker");
const { UNLIMITED_BUDGET } = require("./upstream-budget");

const CACHE_TTL_MS = 5 * 60 * 1000;
const RATE_WINDOW_MS = 60 * 1000;
const RATE_MAX_REQUESTS = 60;
const MAX_RATE_BUCKETS = 10_000;
const FETCH_TIMEOUT_MS = 7000;
const MAX_RETRIES = 2;

const weatherCache = new ResilientCache({
  defaultTtlMs: CACHE_TTL_MS,
  maxStaleMs: 24 * 60 * 60 * 1000,
});
const geocodeCache = new ResilientCache({
  defaultTtlMs: 24 * 60 * 60 * 1000,
  maxStaleMs: 7 * 24 * 60 * 60 * 1000,
});
const openWeatherBreaker = new CircuitBreaker({
  name: "OpenWeather",
  failureThreshold: 4,
  recoveryTimeoutMs: 20000,
  halfOpenMaxAttempts: 1,
});

const requestBuckets = new Map();

function randomId() {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function parseCoordinate(value, label) {
  if (value === null || value === undefined || (typeof value === "string" && value.trim() === "")) {
    const err = new Error(`${label} must be a valid number`);
    err.statusCode = 400;
    err.code = "INVALID_COORDINATE";
    throw err;
  }

  const num = Number(value);
  if (!Number.isFinite(num)) {
    const err = new Error(`${label} must be a valid number`);
    err.statusCode = 400;
    err.code = "INVALID_COORDINATE";
    throw err;
  }

  if (label === "lat" && (num < -90 || num > 90)) {
    const err = new Error("lat must be between -90 and 90");
    err.statusCode = 400;
    err.code = "INVALID_COORDINATE";
    throw err;
  }

  if (label === "lon" && (num < -180 || num > 180)) {
    const err = new Error("lon must be between -180 and 180");
    err.statusCode = 400;
    err.code = "INVALID_COORDINATE";
    throw err;
  }

  return num;
}

function roundCoord(value) {
  return Math.round(value * 100) / 100;
}

function makeCacheKey(lat, lon, units = "metric") {
  return `${roundCoord(lat)}:${roundCoord(lon)}:${units}`;
}

function getCachedPayload(key) {
  return weatherCache.getFresh(key);
}

function setCachedPayload(key, payload) {
  weatherCache.set(key, payload);
}

/** Drops expired buckets and, if none expired, the oldest one, so the Map stays bounded. */
function pruneRateBuckets(now) {
  for (const [ipAddress, bucket] of requestBuckets) {
    if (now > bucket.resetAt) requestBuckets.delete(ipAddress);
  }
  if (requestBuckets.size >= MAX_RATE_BUCKETS) {
    requestBuckets.delete(requestBuckets.keys().next().value);
  }
}

function sha256(value) {
  return createHash("sha256").update(value).digest();
}

/** Guards `/api/v2/b2b/*`. Fails closed when the server has no key configured. */
function assertB2bApiKey(expectedKey, providedKey) {
  if (!expectedKey) {
    const err = new Error("B2B API is not configured");
    err.statusCode = 503;
    err.code = "B2B_KEY_NOT_CONFIGURED";
    throw err;
  }
  if (!timingSafeEqual(sha256(expectedKey), sha256(String(providedKey ?? "")))) {
    const err = new Error("Missing or invalid X-API-Key");
    err.statusCode = 401;
    err.code = "INVALID_API_KEY";
    throw err;
  }
}

function enforceRateLimit(ipAddress = "unknown") {
  const now = Date.now();
  const bucket = requestBuckets.get(ipAddress) || { count: 0, resetAt: now + RATE_WINDOW_MS };

  if (now > bucket.resetAt) {
    bucket.count = 0;
    bucket.resetAt = now + RATE_WINDOW_MS;
  }

  bucket.count += 1;
  if (!requestBuckets.has(ipAddress) && requestBuckets.size >= MAX_RATE_BUCKETS) {
    pruneRateBuckets(now);
  }
  requestBuckets.set(ipAddress, bucket);

  if (bucket.count > RATE_MAX_REQUESTS) {
    const err = new Error("Too many requests. Please retry in a moment.");
    err.statusCode = 429;
    err.code = "RATE_LIMITED";
    throw err;
  }
}

async function fetchWithTimeout(url, fetchImpl, timeoutMs = FETCH_TIMEOUT_MS) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetchImpl(url, { signal: controller.signal });
  } finally {
    clearTimeout(timeout);
  }
}

/** The caller has reserved the first attempt; `reserveRetry` reserves each further one. */
async function fetchWithRetry(url, fetchImpl, reserveRetry, maxRetries = MAX_RETRIES) {
  let lastError;
  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    try {
      return await fetchWithTimeout(url, fetchImpl);
    } catch (error) {
      lastError = error;
      if (attempt === maxRetries) break;
      const baseDelayMs = 150;
      const maxDelayMs = 2000;
      const expDelay = Math.min(maxDelayMs, baseDelayMs * 2 ** attempt);
      const jitterMs = Math.floor(Math.random() * expDelay);
      await new Promise((resolve) => setTimeout(resolve, jitterMs));
      await reserveRetry();
    }
  }

  const err = new Error("Upstream weather provider unavailable");
  err.statusCode = 502;
  err.code = "UPSTREAM_UNAVAILABLE";
  err.cause = lastError;
  throw err;
}

async function parseErrorBody(response) {
  try {
    const body = await response.json();
    return body?.message || body?.error || "";
  } catch (_error) {
    return "";
  }
}

function mapUpstreamStatus(status, message = "") {
  if (status === 429) {
    const err = new Error("Weather provider rate limit reached. Please try again shortly.");
    err.statusCode = 429;
    err.code = "UPSTREAM_RATE_LIMITED";
    err.details = message;
    return err;
  }

  const err = new Error("Upstream weather provider request failed");
  err.statusCode = 502;
  err.code = "UPSTREAM_UNAVAILABLE";
  err.details = message;
  return err;
}

function toIsoDate(timestampSec, timezoneOffsetSec) {
  return new Date((timestampSec + timezoneOffsetSec) * 1000).toISOString().slice(0, 10);
}

function toLocalHour(timestampSec, timezoneOffsetSec) {
  const daySec = 86400;
  const adjusted = (timestampSec + timezoneOffsetSec) % daySec;
  const normalized = adjusted < 0 ? adjusted + daySec : adjusted;
  return normalized / 3600;
}

function pickNoonEntry(entries, timezoneOffsetSec) {
  const target = 12;
  return entries.reduce((best, current) => {
    const bestDist = Math.abs(toLocalHour(best.dt, timezoneOffsetSec) - target);
    const currDist = Math.abs(toLocalHour(current.dt, timezoneOffsetSec) - target);
    return currDist < bestDist ? current : best;
  });
}

function aggregateDay(entries, timezoneOffsetSec) {
  const noonEntry = pickNoonEntry(entries, timezoneOffsetSec);
  let min = Number.POSITIVE_INFINITY;
  let max = Number.NEGATIVE_INFINITY;

  for (const item of entries) {
    min = Math.min(min, item.main.temp_min ?? item.main.temp);
    max = Math.max(max, item.main.temp_max ?? item.main.temp);
  }

  return {
    dt: noonEntry.dt,
    temp: {
      min,
      max,
      day: noonEntry.main.temp,
    },
    feelsLike: noonEntry.main.feels_like,
    condition: noonEntry.weather?.[0]?.main || "Clouds",
    icon: noonEntry.weather?.[0]?.icon || "03d",
    pop: noonEntry.pop || 0,
  };
}

function normalizeWeatherPayload(currentData, forecastData, units = "metric") {
  const timezoneOffsetSec = currentData.timezone || forecastData.city?.timezone || 0;
  const todayKey = toIsoDate(currentData.dt, timezoneOffsetSec);

  const hourly = (forecastData.list || []).slice(0, 8).map((item) => ({
    dt: item.dt,
    temp: item.main.temp,
    feelsLike: item.main.feels_like,
    condition: item.weather?.[0]?.main || "Clouds",
    icon: item.weather?.[0]?.icon || "03d",
    pop: item.pop || 0,
  }));

  const grouped = new Map();
  for (const entry of forecastData.list || []) {
    const key = toIsoDate(entry.dt, timezoneOffsetSec);
    if (!grouped.has(key)) grouped.set(key, []);
    grouped.get(key).push(entry);
  }

  const dailyKeys = [...grouped.keys()]
    .filter((k) => k > todayKey)
    .sort()
    .slice(0, 5);

  if (dailyKeys.length < 5) {
    const err = new Error("Insufficient forecast data from upstream provider");
    err.statusCode = 502;
    err.code = "UPSTREAM_INCOMPLETE";
    throw err;
  }

  const daily = dailyKeys.map((key) => aggregateDay(grouped.get(key), timezoneOffsetSec));
  const precipitationMmPerHour = Math.max(0, resolvePrecipitationMmPerHour(currentData));

  return {
    location: {
      name: currentData.name,
      country: currentData.sys?.country || "",
      timezone: timezoneOffsetSec,
      lat: currentData.coord?.lat,
      lon: currentData.coord?.lon,
    },
    current: {
      dt: currentData.dt,
      temp: currentData.main.temp,
      feelsLike: currentData.main.feels_like,
      humidity: currentData.main.humidity,
      wind: {
        speed: currentData.wind?.speed ?? 0,
        deg: currentData.wind?.deg ?? 0,
      },
      precipitationMmPerHour,
      pressure: currentData.main.pressure,
      visibility: currentData.visibility,
      condition: currentData.weather?.[0]?.main || "Clouds",
      icon: currentData.weather?.[0]?.icon || "03d",
    },
    hourly,
    daily,
    meta: {
      fetchedAt: new Date().toISOString(),
      source: "openweather",
      units,
      cacheTtlSec: CACHE_TTL_MS / 1000,
    },
  };
}

function mapOpenMeteoWmo(code) {
  if (code === 0) return { condition: "Clear", description: "clear sky", icon: "01d" };
  if (code <= 3) return { condition: "Clouds", description: "partly cloudy", icon: "03d" };
  if (code >= 51 && code <= 67) return { condition: "Rain", description: "rain", icon: "10d" };
  if (code >= 71 && code <= 77) return { condition: "Snow", description: "snow", icon: "13d" };
  if (code >= 80 && code <= 82) return { condition: "Rain", description: "showers", icon: "09d" };
  if (code >= 95) return { condition: "Thunderstorm", description: "thunderstorm", icon: "11d" };
  return { condition: "Clouds", description: "cloudy", icon: "04d" };
}

async function fetchOpenMeteoFallback({ lat, lon, units, fetchImpl, upstreamBudget }) {
  const tempUnit = units === "imperial" ? "fahrenheit" : "celsius";
  const windUnit = units === "imperial" ? "mph" : "ms";
  const url = `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&current=temperature_2m,apparent_temperature,relative_humidity_2m,surface_pressure,wind_speed_10m,wind_direction_10m,precipitation,weather_code&hourly=temperature_2m,precipitation_probability,weather_code&daily=temperature_2m_max,temperature_2m_min,weather_code,precipitation_probability_max&temperature_unit=${tempUnit}&wind_speed_unit=${windUnit}&forecast_days=5&timezone=auto`;

  const reserve = () => upstreamBudget.spend("open-meteo", 1);
  await reserve();
  const res = await fetchWithRetry(url, fetchImpl, reserve);
  if (!res.ok) {
    throw mapUpstreamStatus(res.status, await parseErrorBody(res));
  }
  const data = await res.json();
  const cur = data.current || {};
  const mapped = mapOpenMeteoWmo(Number(cur.weather_code ?? 0));

  const timezone = Number(data.utc_offset_seconds ?? 0);
  // Open-Meteo sends local times without an offset.
  const toUnix = (localTime) => Date.parse(`${localTime}Z`) / 1000 - timezone;
  const nowSec = Math.floor(Date.now() / 1000);

  // Every third hour from now, like the OpenWeather forecast.
  const hourly = (data.hourly?.time || [])
    .map((time, idx) => ({ dt: toUnix(time), idx }))
    .filter(({ dt }) => dt > nowSec - 3600)
    .filter((_entry, position) => position % 3 === 0)
    .slice(0, 8)
    .map(({ dt, idx }) => {
      const w = mapOpenMeteoWmo(Number(data.hourly.weather_code?.[idx] ?? 0));
      const temp = Number(data.hourly.temperature_2m?.[idx] ?? cur.temperature_2m ?? 0);
      return {
        dt,
        temp,
        feelsLike: temp,
        condition: w.condition,
        icon: w.icon,
        pop: Number(data.hourly.precipitation_probability?.[idx] ?? 0) / 100,
      };
    });

  const daily = (data.daily?.time || []).slice(0, 5).map((date, idx) => {
    const w = mapOpenMeteoWmo(Number(data.daily.weather_code?.[idx] ?? 0));
    const min = Number(data.daily.temperature_2m_min?.[idx] ?? 0);
    const max = Number(data.daily.temperature_2m_max?.[idx] ?? 0);
    const day = (min + max) / 2;
    return {
      dt: toUnix(`${date}T12:00`),
      temp: { min, max, day },
      feelsLike: day,
      condition: w.condition,
      icon: w.icon,
      pop: Number(data.daily.precipitation_probability_max?.[idx] ?? 0) / 100,
    };
  });

  return {
    location: { name: `${lat}, ${lon}`, country: "", timezone, lat, lon },
    current: {
      dt: nowSec,
      temp: Number(cur.temperature_2m ?? 0),
      feelsLike: Number(cur.apparent_temperature ?? cur.temperature_2m ?? 0),
      humidity: Number(cur.relative_humidity_2m ?? 0),
      wind: {
        speed: Number(cur.wind_speed_10m ?? 0),
        deg: Number(cur.wind_direction_10m ?? 0),
      },
      precipitationMmPerHour: Number(cur.precipitation ?? 0),
      pressure: Number(cur.surface_pressure ?? 1013),
      visibility: 10000,
      condition: mapped.condition,
      icon: mapped.icon,
    },
    hourly,
    daily,
    meta: {
      fetchedAt: new Date().toISOString(),
      source: "open-meteo",
      provider: "open-meteo",
      fallback: true,
      units,
      cacheTtlSec: CACHE_TTL_MS / 1000,
    },
  };
}

async function fetchWeatherPayload({
  apiKey,
  lat,
  lon,
  fetchImpl = fetch,
  ipAddress = "unknown",
  requestId = randomId(),
  units = "metric",
  upstreamBudget = UNLIMITED_BUDGET,
}) {
  enforceRateLimit(ipAddress);

  if (!apiKey) {
    const err = new Error("Server missing OpenWeather API key");
    err.statusCode = 500;
    err.code = "MISSING_API_KEY";
    throw err;
  }

  const parsedLat = roundCoord(parseCoordinate(lat, "lat"));
  const parsedLon = roundCoord(parseCoordinate(lon, "lon"));
  const cacheKey = makeCacheKey(parsedLat, parsedLon, units);

  const cachedPayload = getCachedPayload(cacheKey);
  if (cachedPayload) {
    return {
      ...cachedPayload,
      meta: {
        ...cachedPayload.meta,
        requestId,
        cacheHit: true,
      },
    };
  }

  const currentUrl = `https://api.openweathermap.org/data/2.5/weather?lat=${parsedLat}&lon=${parsedLon}&units=${units}&appid=${apiKey}`;
  const forecastUrl = `https://api.openweathermap.org/data/2.5/forecast?lat=${parsedLat}&lon=${parsedLon}&units=${units}&appid=${apiKey}`;

  let payload;
  try {
    payload = await openWeatherBreaker.execute(
      async () => {
        const reserveRetry = () => upstreamBudget.spend("openweather", 1);
        await upstreamBudget.spend("openweather", 2);
        const [currentResponse, forecastResponse] = await Promise.all([
          fetchWithRetry(currentUrl, fetchImpl, reserveRetry),
          fetchWithRetry(forecastUrl, fetchImpl, reserveRetry),
        ]);

        if (!currentResponse.ok) {
          throw mapUpstreamStatus(currentResponse.status, await parseErrorBody(currentResponse));
        }
        if (!forecastResponse.ok) {
          throw mapUpstreamStatus(forecastResponse.status, await parseErrorBody(forecastResponse));
        }

        const [currentData, forecastData] = await Promise.all([
          currentResponse.json(),
          forecastResponse.json(),
        ]);

        const normalized = normalizeWeatherPayload(currentData, forecastData, units);
        setCachedPayload(cacheKey, normalized);
        return normalized;
      },
      (err) => {
        const stale = weatherCache.getStale(cacheKey);
        if (stale) {
          logger.warn("serving_stale_weather_fallback", {
            requestId,
            lat: roundCoord(parsedLat),
            lon: roundCoord(parsedLon),
            reason: err?.message,
          });
          return {
            ...stale,
            meta: {
              ...stale.meta,
              requestId,
              cacheHit: true,
              stale: true,
            },
          };
        }
        return null;
      },
    );
  } catch (openWeatherError) {
    logger.warn("openweather_failed_attempting_open_meteo_fallback", {
      requestId,
      lat: roundCoord(parsedLat),
      lon: roundCoord(parsedLon),
      reason: openWeatherError?.message,
    });
    payload = await fetchOpenMeteoFallback({
      lat: parsedLat,
      lon: parsedLon,
      units,
      fetchImpl,
      upstreamBudget,
    });
    setCachedPayload(cacheKey, payload);
  }

  // If payload was served fresh from breaker action or as fresh cache
  const isStale = Boolean(payload?.meta?.stale);

  logger.info("weather_payload_served", {
    requestId,
    cacheHit: false,
    stale: isStale,
    lat: roundCoord(parsedLat),
    lon: roundCoord(parsedLon),
  });

  return {
    ...payload,
    meta: {
      ...payload.meta,
      requestId,
      cacheHit: isStale,
      stale: isStale,
    },
  };
}

async function geocodeCity({
  apiKey,
  query,
  fetchImpl = fetch,
  ipAddress = "unknown",
  upstreamBudget = UNLIMITED_BUDGET,
}) {
  if (!apiKey) {
    const err = new Error("Server missing OpenWeather API key");
    err.statusCode = 500;
    err.code = "MISSING_API_KEY";
    throw err;
  }

  if (!query || query.trim().length < 2) {
    const err = new Error("Query must be at least 2 characters");
    err.statusCode = 400;
    err.code = "INVALID_QUERY";
    throw err;
  }

  const queryKey = query.trim().toLowerCase();
  const cached = geocodeCache.getFresh(queryKey);
  if (cached) {
    return cached;
  }

  enforceRateLimit(ipAddress);

  const url = `https://api.openweathermap.org/geo/1.0/direct?q=${encodeURIComponent(query.trim())}&limit=5&appid=${apiKey}`;
  const results = await openWeatherBreaker.execute(
    async () => {
      const reserve = () => upstreamBudget.spend("openweather", 1);
      await reserve();
      const response = await fetchWithRetry(url, fetchImpl, reserve);
      if (!response.ok) {
        throw mapUpstreamStatus(response.status, await parseErrorBody(response));
      }
      const rows = await response.json();
      const mapped = rows.map((item) => ({
        name: item.name,
        country: item.country,
        state: item.state || "",
        lat: item.lat,
        lon: item.lon,
        label: `${item.name}${item.state ? `, ${item.state}` : ""}, ${item.country}`,
      }));
      geocodeCache.set(queryKey, mapped);
      return mapped;
    },
    () => {
      const stale = geocodeCache.getStale(queryKey);
      if (stale) return stale;
      return null;
    },
  );

  return results;
}

const BPS_SCALE = 10000;
const MIN_ANOMALY_FACTOR_BPS = 6500;
const MAX_ANOMALY_FACTOR_BPS = 10000;

function resolvePrecipitationMmPerHour(source = {}) {
  if (source.precipitationMmPerHour != null) {
    return Number(source.precipitationMmPerHour) || 0;
  }
  const rain1h =
    source.rain?.["1h"] ?? (source.rain?.["3h"] != null ? Number(source.rain["3h"]) / 3 : 0);
  const snow1h =
    source.snow?.["1h"] ?? (source.snow?.["3h"] != null ? Number(source.snow["3h"]) / 3 : 0);
  return Number(rain1h || 0) + Number(snow1h || 0);
}

function toNonNegativeBps(value) {
  const num = Number(value);
  if (!Number.isFinite(num) || num <= 0) {
    return 0;
  }
  return Math.round(num * BPS_SCALE);
}

/**
 * Convert a normalized weather payload into integer basis-point anomaly telemetry.
 * Coordinates are rounded to 2 decimal places per ADR-0002 privacy rules.
 */
function computeWeatherAnomalyBps(payload) {
  const rawLat = payload?.location?.lat;
  const rawLon = payload?.location?.lon;
  const latRounded =
    rawLat != null && Number.isFinite(Number(rawLat)) ? roundCoord(Number(rawLat)) : null;
  const lonRounded =
    rawLon != null && Number.isFinite(Number(rawLon)) ? roundCoord(Number(rawLon)) : null;

  const current = payload?.current || {};
  const precipitationMmPerHourBps = toNonNegativeBps(resolvePrecipitationMmPerHour(current));
  const windSpeedMsBps = toNonNegativeBps(current.wind?.speed ?? 0);

  // Penalize precipitation above 1.0 mm/h (10,000 bps) and wind above 8.0 m/s (80,000 bps)
  // so heavy rain/wind maps deterministically into 6500..8500 bps.
  const excessRainBps = Math.max(0, precipitationMmPerHourBps - 10000);
  const excessWindBps = Math.max(0, windSpeedMsBps - 80000);
  const rainPenaltyBps = Math.min(2500, Math.round(excessRainBps / 45));
  const windPenaltyBps = Math.min(2500, Math.round(excessWindBps / 40));

  const weatherAnomalyFactorBps = Math.max(
    MIN_ANOMALY_FACTOR_BPS,
    Math.min(MAX_ANOMALY_FACTOR_BPS, MAX_ANOMALY_FACTOR_BPS - rainPenaltyBps - windPenaltyBps),
  );

  return {
    latRounded,
    lonRounded,
    precipitationMmPerHourBps,
    precipitationBps: precipitationMmPerHourBps,
    windSpeedMsBps,
    windSpeedBps: windSpeedMsBps,
    weatherAnomalyFactorBps,
    isWeatherCacheStale: Boolean(payload?.meta?.stale),
    condition: current.condition || "Unknown",
    fetchedAt: payload?.meta?.fetchedAt || null,
    source: payload?.meta?.source || "openweather",
    ...(payload?.meta?.requestId ? { requestId: payload.meta.requestId } : {}),
  };
}

function mapApiError(error, requestId) {
  if (error.statusCode && error.code) {
    return {
      statusCode: error.statusCode,
      body: {
        error: error.message,
        code: error.code,
        requestId,
      },
    };
  }

  return {
    statusCode: 500,
    body: {
      error: "Internal server error",
      code: "INTERNAL_ERROR",
      requestId,
    },
  };
}

module.exports = {
  MAX_RATE_BUCKETS,
  requestBuckets,
  assertB2bApiKey,
  CACHE_TTL_MS,
  openWeatherBreaker,
  weatherCache,
  geocodeCache,
  parseCoordinate,
  normalizeWeatherPayload,
  fetchWeatherPayload,
  geocodeCity,
  computeWeatherAnomalyBps,
  mapApiError,
  randomId,
};
