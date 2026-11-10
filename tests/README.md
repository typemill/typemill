# Tests

This directory holds Typemill's automated test suites. All tests run against an
external live Typemill instance — see the task `01-playwright-setup.md` and the
rule that Playwright does not boot its own webserver here.

## Layout

- `tests/api/`    — Playwright API tests (HTTP level, no browser).
- `tests/e2e/`    — Playwright browser-driven end-to-end tests.
- `tests/unit/`   — PHPUnit unit tests. Reserved for the follow-up task
                    `todo-php-unit-setup.md`; only a `.gitkeep` placeholder
                    is present today.
- `tests/fixtures/` — shared helpers (credentials, instance backups, auth).
- `tests/fixtures/.auth/` — Playwright storage state caches, gitignored.

### Per-plugin tests

Each plugin can ship its own Playwright specs alongside the plugin code:

```
plugins/<plugin-name>/tests/
  <plugin>.spec.js            # All plugin specs live here, no api/e2e split.
                              # HTTP-only tests use playwright.request.newContext()
                              # (no browser actually launched for the spec);
                              # browser-driven tests use the page fixture inline.
  <plugin>-settings.js        # Optional plugin-local helpers (e.g. settings
                              # mutators that re-export from tests/fixtures).
```

A single Playwright project (`plugins`) picks every spec under
`plugins/*/tests/*.spec.js`. The internal split between HTTP-level and
browser-driven specs is intentional: HTTP specs go through Playwright's
`request.newContext(...)` and never launch a page, so the worker-level
chromium cost is only paid once per worker. This keeps the on-disk
convention (one folder per plugin) as flat as possible while still
giving you a single `npm run test:plugins` command that exercises
everything in one go.

Co-locating tests with the plugin code is the recommended pattern: it
keeps coverage next to what it covers, makes it trivial to delete a
plugin's tests by deleting the plugin, and avoids a long flat list at
the repo root. Plugins that need to flip live-instance settings should
adopt the `mutateMcpSettings`-style approach used by
`plugins/mcp/tests/mcp-settings.js`: snapshot the relevant file in
`beforeAll`, mutate it for the duration of the test, and restore in
`afterAll`. Use `tests/fixtures/instance.js`'s `backupSettings` /
`restoreSettings` helpers to keep the live installation byte-identical
on success or failure.

## Requirements

- Node 20+ and `npm`.
- `@playwright/test` (installed at the repository root).
- A running Typemill instance reachable via `TYPEMILL_BASE_URL`.
  The default is `http://localhost/typemill/`.

## Scripts

Core suites:

```bash
npm run test                  # run everything (`playwright test`)
npm run test:api              # only the core HTTP-level tests
npm run test:e2e              # only the core browser-driven e2e tests
npm run test:e2e -- --headed  # e2e with open browser for debugging
npm run test:e2e:ui           # open the Playwright UI for debugging
npm run test:list             # show what would run, without running
```

Per-plugin suites:

```bash
npm run test:plugins          # every plugin spec under plugins/*/tests/
npm run test:plugin:mcp       # run the MCP plugin tests only (positional filter)
```

To scope to a different plugin, copy the mcp line and adjust the path:

```bash
npx playwright test --project=plugins plugins/<plugin-name>
```

> A plugin with no specs at `plugins/<name>/tests/*.spec.js` simply
> contributes 0 tests to the plugin project — Playwright reports
> "No tests found" for that filter, which is fine.

## Configuration

Settings-mutating e2e specs (core and plugin) call
`backupSettings()` / `restoreSettings()` from `tests/fixtures/instance.js`
to leave the live installation untouched. Override credentials with
`TYPEMILL_TEST_USER` and `TYPEMILL_TEST_PASSWORD`.

## Notes

- The destructive Cypress `resetSetup` task from the legacy suite is NOT
  ported. Any spec that needs a fresh admin user must implement its own
  backups, otherwise skip or refactor.
- The `setup.spec.js` integration that deleted `settings/users/` for every run
  is also intentionally NOT ported; the live test instance is treated as a
  real install.
- A handful of MCP plugin specs in
  `plugins/mcp/tests/mcp-public.spec.js` (`allow_origin set + matching
  Origin header is accepted`, `payload larger than public_max_payload_kb
  returns -32600`) are intentionally marked `test.skip` because the local
  dev instance's PHP-FPM workers cache the in-memory `$settings` array
  across requests, so the file mutation done by `mutateMcpSettings` does
  not propagate to the controller. Each test's body carries a comment
  explaining the workaround (force-restart PHP-FPM, or use the
  authenticated `POST /api/v1/settings` which calls
  `Settings::updateSettings()` and invalidates the cache). They will
  unblock on environments where the cache is invalidated between
  requests (CI workers, fresh Apache child after graceful).
- When writing plugin specs:
  - Match the `*.spec.js` filename pattern so the project picks them up.
  - Use the existing `tests/fixtures/credentials.js`,
    `tests/fixtures/instance.js`, and `tests/fixtures/auth.js` rather than
    duplicating them.
  - Prefer the deep relative path (`../../../tests/fixtures/...`) over
    copying helpers — credentials live in core fixtures for a reason.
  - When sending raw bytes (empty / malformed bodies in JSON-RPC tests),
    use `Buffer.from(...)` rather than a JS string in `Playwright.request`'s
    `data` option. Without `Buffer`, Playwright re-JSON-encodes strings
    and the malformed-JSON code paths never fire.
