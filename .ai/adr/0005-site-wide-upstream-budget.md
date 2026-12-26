# ADR-0005: Site-Wide Upstream Budget in Netlify Blobs

**Status:** Proposed
**Date:** 2026-12-26
**Deciders:** Repository owner (pending)
**Applies-To:** `src/upstream-budget.js`, `src/netlify-function.mjs`, `src/netlify-handlers.js`, `src/weather-service.js`, `netlify/functions/**`, `netlify.toml`
**Supersedes:** None (closes the open point of ADR-0004, extends ADR-0003)
**Overrides-Global:** None

## Y-Summary
In the context of the Netlify functions, facing a request limit that every function instance counted for itself, so that together they could spend the whole provider quota, we decided for **one counter per provider in Netlify Blobs, reserved before each upstream call, plus Netlify's own per-visitor limit**, accepting two storage requests per uncached lookup.

## Limits
| Provider | Free quota | Site budget |
|---|---|---|
| OpenWeather | 60 calls a minute, 1,000,000 a month | 50 a minute, 30,000 a day |
| Open-Meteo (fallback, non-commercial use only) | 5,000 an hour, 10,000 a day, 300,000 a month | 80 a minute, 9,000 a day |

An uncached forecast costs 2 calls, a city search 1, every retry 1 more. A spent OpenWeather budget is answered from the stale cache, then from Open-Meteo, then with `429 UPSTREAM_BUDGET_EXHAUSTED`; the page then shows its last saved forecast.

## Imperative Constraints for AI Agents (MUST / MUST NOT)
- **MUST:** Reserve every upstream call with `upstreamBudget.spend` before it is made, retries included.
- **MUST:** Keep the function entry points in the current format (`export default` in `.mjs`): strongly consistent Blobs reads do not work in functions that export `handler`.
- **MUST:** Import third-party packages for functions only in `.mjs` files. The bundler leaves out a `require` of a package in the CommonJS files, and the function crashes.
- **MUST:** Return the v2 contract (ADR-0002) from the Open-Meteo fallback.
- **MUST NOT:** Store or log IP addresses; the shared store holds four numbers per provider.
- **MUST NOT:** Add a redirect to `/.netlify/functions/*`: functions with a `path` have no such address.

## Considered Options & Rejected Alternatives
1. **Option 1 (Chosen): Blobs counter with conditional writes + `rateLimit` per visitor.** Works on the free plan, which allows two `rateLimit` rules: forecast and city search. The B2B feed is behind a key.
2. **Option 2 (Rejected): `rateLimit` alone.** One limit for all visitors (`aggregateBy: ["domain"]`) needs the Enterprise plan, and a window is at most 180 seconds, so there is no daily budget.
3. **Option 3 (Rejected): Redis or another external store.** One more account and secret for four numbers.

## Consequences & Trade-offs
- **Positive:** No number of instances or visitors can spend more than the budget.
- **Negative / Cost:** If Blobs is unavailable, each instance counts for itself (logged as `shared_budget_unavailable_counting_per_instance`). When many instances write at once, some lookups are refused rather than made uncounted.
- The standalone Hono server has no budget: it is one process with its own per-address limit.

## Verification Gate
- **Check Command:** `pnpm test && pnpm lint`
- **Code Anchors:** `tests/upstream-budget.test.mjs`, `tests/netlify-entry.test.mjs`
