---
name: playwright-tests
description: Conventions for writing Typemill Playwright tests (tests/api, tests/e2e, plugins/*/tests) - project layout, fixtures, env vars, and the request-level traps (mandatory Referer header, X-Session-Auth, maxRedirects, baseURL host-only). Use before writing or running any Playwright spec. See tests/README.md for layout/scripts; this skill covers what the README does not.
---

# Playwright test conventions

All tests run against an **external live instance** — Playwright never boots its own webserver. Layout, npm scripts, and fixture overview: `tests/README.md`. This skill captures the conventions and traps that are not in the README.

## Projects and how to run

- `api` → `tests/api/*.spec.js`: HTTP-level, no browser. Use `playwright.request.newContext({ baseURL })`; dispose in `finally`.
- `chromium` → `tests/e2e/*.spec.js`: browser-driven, uses the `page` fixture.
- `plugins` → `plugins/<name>/tests/*.spec.js`: one folder per plugin, HTTP and browser specs mixed.
- `workers: 1`, `fullyParallel: false` — always run **targeted** specs, never the full suite:
  `npx playwright test tests/api/<file>.spec.js --project=api`
- `tests/global-setup.js` fails fast with a clear error if the instance is unreachable.
- Failure artifacts (trace/video/screenshot) land in `test-results/`; inspect with `npx playwright show-trace <file>`.

## Env vars and URL building

- `TYPEMILL_BASE_URL` (default `http://localhost/`), `TYPEMILL_SUBPATH` (default `/typemill`), `TYPEMILL_TEST_USER` / `TYPEMILL_TEST_PASSWORD` (default `trendschau` / `password`).
- Playwright's `baseURL` is **host-only**: always build URLs via `credentials.url('/tm/...')` from `tests/fixtures/credentials.js` — never hardcode the subpath.
- In HTTP specs, set `baseURL` explicitly on the request context: `playwright.request.newContext({ baseURL: process.env.TYPEMILL_BASE_URL || 'http://localhost/' })`.

## Request-level traps (the ones that silently fail)

1. **`Referer` header is mandatory on all non-`/api/` POSTs.** `SecurityMiddleware` silently 302s POSTs without a matching Referer back to `/tm/login`. A missing Referer looks exactly like a wrong password. Always send `headers: { Referer: <full URL of the form page> }` on form POSTs. `/api/*` POSTs are exempt.
2. **Session-authenticated API calls** need the `typemill-session` cookie (from a web login) **plus** `X-Session-Auth: true`. HTTP Basic Auth only works for users with `apiaccess: true` in their yaml (standard test users do not have it).
3. **Asserting redirects:** Playwright auto-follows redirects — pass `maxRedirects: 0` when the 302 itself is the expected contract.
4. **Form POSTs:** use the `form: { ... }` option (urlencoded). For raw/malformed bytes use `data: Buffer.from(...)` — a plain string gets re-JSON-encoded.
5. **Browser form submits:** drive real submits via `page.locator('form').evaluate((f) => f.submit())` so the browser sends a genuine Referer header.

## Fixtures (reuse, never duplicate)

- `tests/fixtures/credentials.js` — admin credentials + `url()` helper.
- `tests/fixtures/instance.js` — `backupSettings()` / `restoreSettings(backupDir)`: snapshot/restore `settings/settings.yaml` **and** `settings/users/*`. Any spec that mutates live settings must call these in `beforeAll`/`afterAll` so the install stays byte-identical on success or failure.
- `tests/fixtures/auth.js` — login helpers (see `local-instance-login` skill for curl-level auth details).
- Plugin specs: import via deep relative path (`../../../tests/fixtures/...`).

## Settings-mutation caveat

PHP-FPM workers may cache the in-memory settings array across requests, so direct file edits may not reach controllers mid-run. Prefer the authenticated `POST /api/v1/settings` (invalidates the cache), or accept that some specs only pass where the cache is invalidated between requests (see notes in `tests/README.md`).

## Security-regression specs pattern

For response-differential bugs (CWE-204 style): POST the same endpoint with a known-good and a known-bad input in one test, extract the comparable parts (title/message elements), assert they are **equal**, and assert the sensitive data (username, token, internal error) is absent from both bodies. Example: `tests/api/recover-enumeration.spec.js`.
