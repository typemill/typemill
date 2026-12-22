/**
 * Authentication helpers shared by api and e2e tests.
 *
 * Two flavours of authentication are exposed:
 *   - `loginViaUi(page)`                → drives the in-browser login form,
 *                                          persists the storage state to disk,
 *                                          and is reused across e2e specs.
 *   - `createApiContext(playwright)`    → builds a Playwright request context
 *                                          with HTTP Basic Auth credentials for
 *                                          API tests.
 *
 * The shared storage state lives in `tests/fixtures/.auth/` and is `.gitignore`d.
 */

const fs = require('fs');
const path = require('path');
const credentials = require('./credentials');

const AUTH_DIR = path.join(__dirname, '.auth');
const ADMIN_STATE_FILE = path.join(AUTH_DIR, 'admin.json');
const API_PATH = credentials.url('/tm/login');

function ensureAuthDir() {
    if (!fs.existsSync(AUTH_DIR)) {
        fs.mkdirSync(AUTH_DIR, { recursive: true });
    }
}

/**
 * Sign in through the login form and persist the resulting cookies/localStorage
 * so subsequent browser contexts can skip the login UI. Idempotent.
 */
async function loginViaUi(page) {
    ensureAuthDir();

    await page.goto(API_PATH);

    await page.locator('input[name="username"]').fill(credentials.admin.username);
    await page.locator('input[name="password"]').fill(credentials.admin.password);

    // SecurityMiddleware rejects POSTs without a Referer heading back to the
    // login page. The browser sends it automatically when triggered via
    // `form.submit()`, mirroring the legacy `cy.get("form").submit()`.
    await page.locator('form').evaluate((form) => form.submit());

    // A successful login redirects away from /tm/login. Wait until the URL
    // changes rather than brittle-locking onto a particular destination.
    await page.waitForURL((url) => !url.toString().includes('/tm/login'), { timeout: 10_000 });

    return ADMIN_STATE_FILE;
}

/**
 * Save the current browser context's storage state to disk so it can be reused.
 */
async function persistStorageState(context) {
    ensureAuthDir();
    await context.storageState({ path: ADMIN_STATE_FILE });
    return ADMIN_STATE_FILE;
}

/**
 * Build a Playwright `request` context preloaded with HTTP Basic Auth.
 * Returns the context AND a teardown function so callers can `await dispose()`
 * it in their own `afterAll`.
 *
 * Standard test users do not have `apiaccess: true` on their YAML files. We
 * rely on the local fixture installing that flag, otherwise HTTP Basic Auth
 * against `/api/v1/*` will be denied even with the right credentials. Session
 * auth (`X-Session-Auth`) is the more portable alternative and is exercised
 * in the e2e suite.
 */
function createApiContext(playwright, opts = {}) {
    const baseURL = process.env.TYPEMILL_BASE_URL || 'http://localhost/';
    const { username, password } = { ...credentials.admin, ...opts };

    return playwright.request.newContext({
        baseURL,
        extraHTTPHeaders: {
            Accept: 'application/json',
        },
        httpCredentials: { username, password },
    });
}

/**
 * Build a Playwright `request` context with a session login (typemill-session
 * cookie obtained through the web login form, which works for all test users
 * regardless of their `apiaccess` flag). API calls on the returned context
 * still need the `X-Session-Auth: true` header.
 */
async function sessionApiContext(playwright) {
    const baseURL = process.env.TYPEMILL_BASE_URL || 'http://localhost/';
    // SecurityMiddleware requires an ABSOLUTE same-origin Referer on form POSTs;
    // API_PATH alone is relative ('/typemill/tm/login') and would be rejected.
    const loginUrl = new URL(API_PATH, baseURL).toString();
    const context = await playwright.request.newContext({ baseURL });
    const response = await context.post(loginUrl, {
        headers: { Referer: loginUrl },
        form: { username: credentials.admin.username, password: credentials.admin.password },
    });
    if (new URL(response.url()).pathname.includes('/tm/login')) {
        await context.dispose();
        throw new Error(`session login failed for ${credentials.admin.username}`);
    }
    return context;
}

module.exports = {
    AUTH_DIR,
    ADMIN_STATE_FILE,
    API_PATH,
    loginViaUi,
    persistStorageState,
    createApiContext,
    sessionApiContext,
};
