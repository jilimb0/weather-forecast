const fs = require("node:fs");
const path = require("node:path");
const { Hono } = require("hono");
const { serveStatic } = require("@hono/node-server/serve-static");
const { getConnInfo } = require("@hono/node-server/conninfo");
const { serve } = require("@hono/node-server");
const Sentry = require("@sentry/node");
const { isPublicAssetPath } = require("./static-assets");
const {
  assertB2bApiKey,
  computeWeatherAnomalyBps,
  fetchWeatherPayload,
  geocodeCity,
  mapApiError,
  randomId,
} = require("./weather-service");

const WEATHER_CACHE_CONTROL = "public, max-age=60, stale-while-revalidate=240";
const B2B_CACHE_CONTROL = "private, max-age=60";

/** The socket address: X-Forwarded-For is set by the client and must not select the rate bucket. */
function getClientIp(c) {
  return c.env?.incoming ? getConnInfo(c).remote.address || "unknown" : "unknown";
}

function createEndpointHandler(execute, { cacheControl = null } = {}) {
  return async function endpointHandler(req, res) {
    if (res && typeof res.status === "function") {
      const requestId = req.headers?.["x-request-id"] || randomId();
      try {
        const body = await execute({
          query: req.query || {},
          providedKey: req.headers?.["x-api-key"],
          ipAddress: req.ip || "unknown",
          requestId,
        });
        if (cacheControl) {
          res.status(200).set("Cache-Control", cacheControl).json(body);
        } else {
          res.status(200).json(body);
        }
      } catch (error) {
        const mapped = mapApiError(error, requestId);
        res.status(mapped.statusCode).json(mapped.body);
      }
      return;
    }

    const c = req;
    const requestId = c.req.header("x-request-id") || randomId();
    try {
      const body = await execute({
        query: {
          lat: c.req.query("lat"),
          lon: c.req.query("lon"),
          q: c.req.query("q"),
        },
        providedKey: c.req.header("x-api-key"),
        ipAddress: getClientIp(c),
        requestId,
      });
      if (cacheControl) {
        c.header("Cache-Control", cacheControl);
      }
      return c.json(body, 200);
    } catch (error) {
      const mapped = mapApiError(error, requestId);
      return c.json(mapped.body, mapped.statusCode);
    }
  };
}

function createWeatherHandler({ apiKey, fetchImpl = fetch } = {}) {
  return createEndpointHandler(
    ({ query, ipAddress, requestId }) =>
      fetchWeatherPayload({
        apiKey,
        lat: query.lat,
        lon: query.lon,
        fetchImpl,
        ipAddress,
        requestId,
      }),
    { cacheControl: WEATHER_CACHE_CONTROL },
  );
}

function createGeocodeHandler({ apiKey, fetchImpl = fetch } = {}) {
  return createEndpointHandler(async ({ query, ipAddress, requestId }) => {
    const results = await geocodeCity({
      apiKey,
      query: query.q,
      fetchImpl,
      ipAddress,
    });
    return { results, requestId };
  });
}

function createB2bAnomalyHandler({ apiKey, b2bApiKey, fetchImpl = fetch } = {}) {
  return createEndpointHandler(
    async ({ query, providedKey, ipAddress, requestId }) => {
      assertB2bApiKey(b2bApiKey, providedKey);
      const payload = await fetchWeatherPayload({
        apiKey,
        lat: query.lat,
        lon: query.lon,
        fetchImpl,
        ipAddress,
        requestId,
      });
      return computeWeatherAnomalyBps(payload);
    },
    { cacheControl: B2B_CACHE_CONTROL },
  );
}

function createApp({ apiKey, b2bApiKey, fetchImpl = fetch, liveReloadMiddleware = null } = {}) {
  const app = new Hono();

  if (process.env.SENTRY_DSN) {
    Sentry.init({
      dsn: process.env.SENTRY_DSN,
      tracesSampleRate: 0.2,
      sendDefaultPii: false,
      beforeSend(event) {
        if (event.request?.headers) {
          delete event.request.headers["authorization"];
          delete event.request.headers["cookie"];
          delete event.request.headers["x-forwarded-for"];
        }
        if (event.request?.query_string) {
          delete event.request.query_string;
        }
        return event;
      },
    });
  }

  // Defensive security headers & correlation ID middleware
  app.use("*", async (c, next) => {
    const correlationId =
      c.req.header("x-correlation-id") || c.req.header("x-request-id") || randomId();
    await next();
    c.header("X-Correlation-ID", correlationId);
    c.header("X-Content-Type-Options", "nosniff");
    c.header("X-Frame-Options", "DENY");
    c.header("Referrer-Policy", "strict-origin-when-cross-origin");
    c.header("Permissions-Policy", "geolocation=(self)");
    c.header(
      "Content-Security-Policy",
      "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; connect-src 'self' https://api.open-meteo.com https://api.openweathermap.org; img-src 'self' data: https:; font-src 'self'; frame-ancestors 'none'; base-uri 'self';",
    );
  });

  if (liveReloadMiddleware) {
    app.get("/__live-reload", (c) => {
      if (c.env?.incoming && c.env?.outgoing) {
        liveReloadMiddleware(c.env.incoming, c.env.outgoing);
      }
      return new Response(null);
    });
  }

  const healthHandler = (c) => {
    return c.json(
      {
        status: "ok",
        ok: true,
        timestamp: new Date().toISOString(),
        checks: {
          apiKey: apiKey ? "configured" : "missing",
        },
      },
      200,
    );
  };

  app.get("/health", healthHandler);
  app.get("/healthz", healthHandler);

  const weatherHandler = createWeatherHandler({ apiKey, fetchImpl });
  const geocodeHandler = createGeocodeHandler({ apiKey, fetchImpl });
  const b2bAnomalyHandler = createB2bAnomalyHandler({ apiKey, b2bApiKey, fetchImpl });

  app.get("/api/weather", (c) => weatherHandler(c));
  app.get("/api/geocode", (c) => geocodeHandler(c));
  app.get("/api/v2/b2b/anomaly", (c) => b2bAnomalyHandler(c));

  const getIndexHtml = () => {
    const indexPath = path.join(__dirname, "..", "index.html");
    const html = fs.readFileSync(indexPath, "utf-8");
    const script = `<script>window.__WEATHER_CONFIG__=${JSON.stringify({
      defaultLocation: {
        lat: Number(process.env.DEFAULT_LAT) || 41.7151,
        lon: Number(process.env.DEFAULT_LON) || 44.8271,
        label: "Default",
      },
    })}</script>`;
    return html.replace("</head>", `${script}</head>`);
  };

  app.get("/", (c) => c.html(getIndexHtml()));
  app.get("/index.html", (c) => c.html(getIndexHtml()));

  const staticRoot = path.relative(process.cwd(), path.join(__dirname, "..")) || "./";
  const serveSiteFile = serveStatic({ root: staticRoot });
  app.use("/*", (c, next) => (isPublicAssetPath(c.req.path) ? serveSiteFile(c, next) : next()));

  app.listen = (port, callback) => serve({ fetch: app.fetch, port }, callback);

  return app;
}

module.exports = {
  createApp,
  createWeatherHandler,
  createGeocodeHandler,
  createB2bAnomalyHandler,
};
