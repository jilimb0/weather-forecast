const {
  assertB2bApiKey,
  computeWeatherAnomalyBps,
  fetchWeatherPayload,
  mapApiError,
  randomId,
} = require("../../src/weather-service");

exports.handler = async (event) => {
  const requestId =
    event.headers?.["x-request-id"] || event.headers?.["X-Request-Id"] || randomId();

  const ipAddress =
    event.headers?.["x-nf-client-connection-ip"] ||
    event.headers?.["x-forwarded-for"]?.split(",")?.[0]?.trim() ||
    "unknown";

  try {
    assertB2bApiKey(
      process.env.B2B_API_KEY,
      event.headers?.["x-api-key"] || event.headers?.["X-API-Key"],
    );

    const { lat, lon } = event.queryStringParameters || {};

    const payload = await fetchWeatherPayload({
      apiKey: process.env.OPENWEATHER_API_KEY,
      lat,
      lon,
      fetchImpl: fetch,
      ipAddress,
      requestId,
    });

    return {
      statusCode: 200,
      headers: {
        "Content-Type": "application/json",
        "Cache-Control": "private, max-age=60",
      },
      body: JSON.stringify(computeWeatherAnomalyBps(payload)),
    };
  } catch (error) {
    const mapped = mapApiError(error, requestId);
    return {
      statusCode: mapped.statusCode,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(mapped.body),
    };
  }
};
