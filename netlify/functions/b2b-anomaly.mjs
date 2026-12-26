import { toNetlifyFunction } from "../../src/netlify-function.mjs";
import handlers from "../../src/netlify-handlers.js";

export default toNetlifyFunction(handlers.b2bAnomalyHandler);

export const config = {
  path: "/api/v2/b2b/anomaly",
};
