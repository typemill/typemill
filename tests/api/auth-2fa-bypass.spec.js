/**
 * Regression tests for the 2FA authentication bypass (task 09-02):
 *
 *   loginWithAuthcode() used to accept an email verification code without
 *   verifying that the password stage had been passed, so a valid code plus
 *   the username was enough to get a fully authenticated session.
 *
 * The fix requires a server-side pending state ($_SESSION['authpending'],
 * username + device fingerprint + 5-minute expiry) that is only set after a
 * successful password/plugin authentication, and no code is generated or
 * emailed on a wrong password anymore.
 *
 * The three most important scenarios:
 *   1. wrong password -> authcode page is shown (enumeration resistance), but
 *      no code is generated/stored and submitting any code does not authenticate
 *   2. correct password + valid code -> authenticated (2FA still works)
 *   3. a valid code submitted from a session that never passed the password
 *      stage (e.g. attacker's own browser) -> rejected
 *
 * Settings + user files are snapshotted with backupSettings()/restoreSettings()
 * so the live install stays byte-identical. 2FA is enabled through the
 * authenticated settings API (invalidates the PHP-FPM settings cache and
 * registers the /tm/authcode route), not by editing settings.yaml directly.
 */

const fs = require('fs');
const path = require('path');
const { test, expect } = require('@playwright/test');
const credentials = require('../fixtures/credentials');
const { backupSettings, restoreSettings, USERS_DIR } = require('../fixtures/instance');

const BASE_URL = process.env.TYPEMILL_BASE_URL || 'http://localhost/';
// Absolute URLs for requests and Referer headers: SecurityMiddleware's
// same-origin check requires a Referer WITH host, a relative Referer is
// rejected and the POST is bounced to /tm/login.
const abs = (path) => new URL(credentials.url(path), BASE_URL).href;
const LOGIN_PATH = credentials.url('/tm/login'); // Location headers are paths
const LOGIN_URL = abs('/tm/login');
const AUTHCODE_URL = abs('/tm/authcode');
const EDITOR_URL = abs('/tm/content/raw');
const SETTINGS_API = abs('/api/v1/settings');

const USERNAME = credentials.admin.username;
const PASSWORD = credentials.admin.password;
const USER_YAML = path.join(USERS_DIR, `${USERNAME}.yaml`);

const SKIP_REASON = 'email login verification could not be enabled on this instance (settings API or PHP-FPM settings cache)';

/** POST the login form; the 302/200 itself is the contract, so never follow redirects. */
async function postLogin(ctx, username, password) {
    return ctx.post(LOGIN_URL, {
        maxRedirects: 0,
        headers: { Referer: LOGIN_URL, 'Content-Type': 'application/x-www-form-urlencoded' },
        form: { username, password },
    });
}

/** POST the authcode form. */
async function postAuthcode(ctx, username, authcode) {
    return ctx.post(AUTHCODE_URL, {
        maxRedirects: 0,
        headers: { Referer: LOGIN_URL, 'Content-Type': 'application/x-www-form-urlencoded' },
        form: { username, authcode },
    });
}

/** true when the context holds a fully authenticated admin session. */
async function isAuthenticated(ctx) {
    const response = await ctx.get(EDITOR_URL, { maxRedirects: 0 });
    return response.status() === 200;
}

/** Read the stored authcode from the user yaml: 'value:generated:validated'. */
function readStoredAuthcode() {
    if (!fs.existsSync(USER_YAML)) return null;
    const yaml = fs.readFileSync(USER_YAML, 'utf8');
    const match = yaml.match(/authcodedata:\s*['"]?(\d+):(\d+):(\d+)/);
    return match ? match[1] : null;
}

/** Admin session via the login form (must be created BEFORE 2FA is enabled). */
async function adminSession(playwright) {
    const ctx = await playwright.request.newContext({ baseURL: BASE_URL });
    const response = await postLogin(ctx, USERNAME, PASSWORD);
    if (response.status() !== 302 || (response.headers().location || '').includes('/tm/login')) {
        throw new Error(`admin session login failed for ${USERNAME}`);
    }
    return ctx;
}

test.describe('2FA authentication bypass (task 09-02)', () => {
    let backup = null;
    let adminCtx = null;
    let enabled = false;

    test.beforeAll(async ({ playwright }) => {
        backup = backupSettings();

        // enable email login verification through the settings API so the
        // PHP-FPM settings cache is invalidated and /tm/authcode is registered
        adminCtx = await adminSession(playwright);
        const getResponse = await adminCtx.get(SETTINGS_API, {
            headers: { 'X-Session-Auth': 'true', Accept: 'application/json' },
        });
        expect(getResponse.status()).toBe(200);
        const settings = (await getResponse.json()).settings;
        settings.authcode = true;
        settings.mailfrom = 'authcode-test@example.com';
        settings.mailsmtp = false; // use PHP mail(), the code is stored before sending anyway
        const postResponse = await adminCtx.post(SETTINGS_API, {
            headers: { 'X-Session-Auth': 'true', 'Content-Type': 'application/json' },
            data: { settings },
        });
        expect(postResponse.status()).toBe(200);

        // probe: a correct-password login must now land on the authcode page
        const probeCtx = await playwright.request.newContext({ baseURL: BASE_URL });
        try {
            await probeCtx.get(LOGIN_URL);
            const probe = await postLogin(probeCtx, USERNAME, PASSWORD);
            enabled = probe.status() === 200 && (await probe.text()).includes('name="authcode"');
        } finally {
            await probeCtx.dispose();
        }
        if (!enabled) {
            test.info().annotations.push({ type: 'skip-reason', description: SKIP_REASON });
        }
    });

    test.afterAll(async () => {
        try {
            if (backup) restoreSettings(backup);
        } finally {
            backup = null;
            if (adminCtx) await adminCtx.dispose();
        }
    });

    test('wrong password shows the authcode page but generates no code; any submitted code is rejected', async ({ playwright }) => {
        test.skip(!enabled, SKIP_REASON);

        const ctx = await playwright.request.newContext({ baseURL: BASE_URL });
        try {
            await ctx.get(LOGIN_URL); // prime the session cookie

            // wrong password: page is still shown (no username/password enumeration) ...
            const login = await postLogin(ctx, USERNAME, 'definitely-wrong-password');
            expect(login.status()).toBe(200);
            expect(await login.text()).toContain('name="authcode"');

            // ... but no authcode exists in the user file anymore
            expect(readStoredAuthcode()).toBeNull();

            // submitting any code must not create a session
            const codeAttempt = await postAuthcode(ctx, USERNAME, '123456');
            expect(codeAttempt.status()).toBe(302);
            expect(codeAttempt.headers().location).toBe(LOGIN_PATH);
            expect(await isAuthenticated(ctx)).toBe(false);
        } finally {
            await ctx.dispose();
        }
    });

    test('correct password plus valid email code authenticates', async ({ playwright }) => {
        test.skip(!enabled, SKIP_REASON);

        const ctx = await playwright.request.newContext({ baseURL: BASE_URL });
        try {
            await ctx.get(LOGIN_URL);

            const login = await postLogin(ctx, USERNAME, PASSWORD);
            expect(login.status()).toBe(200);
            expect(await login.text()).toContain('name="authcode"');

            // the code is stored in the user yaml even if mail delivery fails locally
            const code = readStoredAuthcode();
            expect(code, 'expected a stored authcode after correct password').toMatch(/^\d{6}$/);

            const codeResponse = await postAuthcode(ctx, USERNAME, code);
            expect(codeResponse.status()).toBe(302);
            expect(codeResponse.headers().location || '').not.toContain('/tm/login');
            expect(await isAuthenticated(ctx)).toBe(true);
        } finally {
            await ctx.dispose();
        }
    });

    test('a valid code is rejected when the session never passed the password stage', async ({ playwright }) => {
        test.skip(!enabled, SKIP_REASON);

        // victim/legit flow: correct password generates a valid code in context A.
        // A distinct User-Agent gives ctxA its own device fingerprint, otherwise
        // the device is already trusted from test 2 and no new code is generated.
        const ctxA = await playwright.request.newContext({
            baseURL: BASE_URL,
            extraHTTPHeaders: { 'User-Agent': 'playwright-2fa-test3-victim' },
        });
        let code;
        try {
            await ctxA.get(LOGIN_URL);
            const login = await postLogin(ctxA, USERNAME, PASSWORD);
            expect(login.status()).toBe(200);
            code = readStoredAuthcode();
            expect(code, 'expected a stored authcode after correct password').toMatch(/^\d{6}$/);
        } finally {
            await ctxA.dispose();
        }

        // attacker flow: fresh session (no password attempt) submits the valid code
        const ctxB = await playwright.request.newContext({ baseURL: BASE_URL });
        try {
            const codeResponse = await postAuthcode(ctxB, USERNAME, code);
            expect(codeResponse.status()).toBe(302);
            expect(codeResponse.headers().location).toBe(LOGIN_PATH);
            expect(await isAuthenticated(ctxB)).toBe(false);
        } finally {
            await ctxB.dispose();
        }
    });
});
