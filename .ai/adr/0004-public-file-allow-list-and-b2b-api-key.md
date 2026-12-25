# ADR-0004: Public File Allow-List & B2B API Key

**Status:** Proposed
**Date:** 2026-12-24
**Deciders:** Repository owner (pending)
**Applies-To:** `netlify.toml`, `scripts/build-static.mjs`, `src/static-assets.js`, `src/server.js`, `src/weather-service.js`, `netlify/functions/**`
**Supersedes:** None
**Overrides-Global:** None

## Y-Summary
In the context of the public site and the internal B2B feed, facing a publish root that exposed every tracked file and an open endpoint that spends the OpenWeather quota, we decided for **an allow-list of browser files (`src/static-assets.js`) copied to `dist/`, and a shared `X-API-Key` on `/api/v2/b2b/*`**, accepting a copy step on deploy and one more environment variable.

## Imperative Constraints for AI Agents (MUST / MUST NOT)
- **MUST:** Add a new browser-facing file to `src/static-assets.js`; both Netlify and Hono serve only that list.
- **MUST:** Check `B2B_API_KEY` through `assertB2bApiKey` before any upstream call, and fail closed (`503`) when it is unset.
- **MUST:** Send B2B responses with `Cache-Control: private`, so a shared cache cannot answer callers without a key.
- **MUST NOT:** Publish or serve the repository root.
- **MUST NOT:** Take the rate-limit key from `X-Forwarded-For` in `src/server.js`.

## Considered Options & Rejected Alternatives
1. **Option 1 (Chosen): allow-list + copy script + shared key.** No bundler (ADR-0001) and no new dependency.
2. **Option 2 (Rejected — DO NOT PROPOSE): publish the root and block paths with redirects.** Every new file is public until someone blocks it.

## Consequences & Trade-offs
- **Positive:** Sources and repository files are no longer downloadable; the B2B feed cannot be used without the key.
- **Negative / Cost:** The rate limiter and cache are still per instance on Netlify. A limit shared by all instances needs Netlify `rateLimit` (functions with an exported `config`) or an external store.

## Verification Gate
- **Check Command:** `pnpm test && pnpm lint`
- **Code Anchors:** `src/static-assets.js`, `scripts/build-static.mjs`, `tests/static-publish.test.mjs`, `tests/b2b-auth-and-limits.test.mjs`
