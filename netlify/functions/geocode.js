const { geocodeCity, mapApiError, randomId } = require("../../src/weather-service");

exports.handler = async (event) => {
  const requestId =
    event.headers?.["x-request-id"] || event.headers?.["X-Request-Id"] || randomId();

  const ipAddress =
    event.headers?.["x-nf-client-connection-ip"] ||
    event.headers?.["x-forwarded-for"]?.split(",")?.[0]?.trim() ||
    "unknown";

  try {
    const q = event.queryStringParameters?.q || "";
    const results = await geocodeCity({
      apiKey: process.env.OPENWEATHER_API_KEY,
      query: q,
      fetchImpl: fetch,
      ipAddress,
    });

    return {
      statusCode: 200,
      headers: {
        "Content-Type": "application/json",
        "Cache-Control": "public, max-age=3600, stale-while-revalidate=86400",
      },
      body: JSON.stringify({ results, requestId }),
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
