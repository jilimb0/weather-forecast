// An ES module on purpose: Netlify's bundler does not find a `require` of a third-party package in
// the CommonJS files that a function imports, and the deployed function would crash.
import { getStore } from "@netlify/blobs";
import budget from "./upstream-budget.js";

/** `getStore` is called on use: outside Netlify there is no Blobs environment and it throws. */
function openSharedStore() {
  // Strong consistency is not available to functions that export `handler` (Lambda compatibility).
  return budget.createBlobsStore(getStore({ name: "upstream-budget", consistency: "strong" }));
}

const sharedStore = {
  read: async (provider) => openSharedStore().read(provider),
  write: async (provider, usage, previous) => openSharedStore().write(provider, usage, previous),
};

/** Runs an event handler as a Netlify function with the site-wide upstream budget. */
export function toNetlifyFunction(handler) {
  return async (request, context) => {
    const event = {
      headers: {
        ...Object.fromEntries(request.headers),
        ...(context?.ip ? { "x-nf-client-connection-ip": context.ip } : {}),
      },
      queryStringParameters: Object.fromEntries(new URL(request.url).searchParams),
    };
    const upstreamBudget = budget.createUpstreamBudget({ store: sharedStore });
    const { statusCode, headers, body } = await handler(event, { upstreamBudget });
    return new Response(body, { status: statusCode, headers });
  };
}
