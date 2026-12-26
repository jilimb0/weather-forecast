import { toNetlifyFunction } from "../../src/netlify-function.mjs";
import handlers from "../../src/netlify-handlers.js";

export default toNetlifyFunction(handlers.weatherHandler);

export const config = {
  path: "/api/weather",
  // One visitor must not spend the whole site's budget. Netlify counts this for all instances.
  rateLimit: {
    windowLimit: 60,
    windowSize: 60,
    aggregateBy: ["ip", "domain"],
  },
};
