// @ts-check

/**
 * Playwright configuration for Typemill.
 *
 * Three projects are defined:
 *   - api      → tests/api      : HTTP-level tests using Playwright's request fixture.
 *   - chromium → tests/e2e      : Browser-driven end-to-end tests.
 *   - plugins  → plugins/<name>/tests/ : Per-plugin tests (HTTP-level AND
 *                                      browser-driven, in a single folder).
 *
 * Plugins deliberately keep a single `tests/` folder with no `api/e2e`
 * subdirectory split: plugin specs are scattered enough across the codebase
 * that the file-system ceremony of two sub-folders per plugin outweighs the
 * small per-run browser spinup (~3 s). If profiling later demonstrates
 * that cost matters at scale, the split can be reintroduced by tightening
 * `testMatch` on a per-project basis (e.g. matching a `*.browser.spec.js`
 * suffix instead of a folder path).
 *
 * The live Typemill instance is expected to be running externally. The base URL
 * can be overridden with the `TYPEMILL_BASE_URL` environment variable.
 *
 * Note: Playwright's `baseURL` strips the path and only keeps the host part
 * when specs request absolute paths like `/api/...`. We therefore set the
 * base URL to the host root and either configure the install subpath via
 * `TYPEMILL_SUBPATH` (default `/typemill`) or have callers use full URLs.
 */

/** @type {import('@playwright/test').PlaywrightTestConfig} */
const config = {
    testDir: './tests',
    testMatch: /.*\.spec\.js$/,

    // Legacy suites were stateful and order-dependent. Run serially until we
    // gain confidence to relax per-spec, then move to fullyParallel: true.
    fullyParallel: false,
    workers: 1,
    forbidOnly: !!process.env.CI,
    retries: process.env.CI ? 2 : 0,

    reporter: [
        ['list'],
        ['html', { open: 'never', outputFolder: 'playwright-report' }],
    ],

    // Persist artifacts on failure only - keeps the working tree small.
    use: {
        // Playwright's host-only baseURL keeps request URLs stable across
        // installations. Specs compose the full path via TYPEMILL_SUBPATH.
        baseURL: process.env.TYPEMILL_BASE_URL || 'http://localhost/',
        trace: 'retain-on-failure',
        screenshot: 'only-on-failure',
        video: 'retain-on-failure',
        actionTimeout: 10_000,
        navigationTimeout: 15_000,

        // Default HTTP credentials available to all requests when a test does
        // not override them via the `request` fixture / context options.
        extraHTTPHeaders: {},
    },

    expect: {
        timeout: 5_000,
    },

    // Fail fast with a readable error if the live Typemill instance is not
    // reachable, instead of letting every spec fail with an opaque connection
    // error. Located at `tests/global-setup.js` so it sits with the suites.
    globalSetup: require.resolve('./tests/global-setup.js'),

    projects: [
        {
            name: 'api',
            testDir: './tests/api',
            testMatch: /.*\.spec\.js$/,
            use: {},
            // `api` is a logical bucket, not a browser project - keep
            // browser-side options out so we don't accidentally spin one up.
        },
        {
            name: 'chromium',
            testDir: './tests/e2e',
            testMatch: /.*\.spec\.js$/,
            use: {
                browserName: 'chromium',
                headless: true,
            },
        },
        // Plugin tests live next to the plugin code under `plugins/<name>/tests/`.
        // The regex anchors the path so a plugin test is never picked up by the
        // core `api` or `chromium` projects above (those have their own testDir).
        // A single project runs both HTTP-level and browser-driven specs; the
        // browser only spins up when a spec uses the `page` fixture, so the
        // overhead for HTTP-only plugin tests is just the worker startup.
        {
            name: 'plugins',
            testDir: './plugins',
            testMatch: /\/tests\/.*\.spec\.js$/,
            use: {
                browserName: 'chromium',
                headless: true,
            },
        },
    ],
};

module.exports = config;
