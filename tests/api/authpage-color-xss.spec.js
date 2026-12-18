/**
 * Regression tests for the stored XSS via quote breakout in the auth-page
 * color settings (task 09-version-2-29-1 / 01-stored-xss-login-page.md).
 *
 * A manager could store e.g.
 *   authpagebgcolor: '#fff" tabindex="0" autofocus onfocus="alert(1)"'
 * which broke out of the style="..." attribute on /tm/login (and the
 * recover/reset/authcode pages) and executed on page load via
 * autofocus + onfocus, on the page where credentials are entered.
 *
 * Fix: the four authpage* color settings are validated server-side
 * (hex color or alphabetic CSS color keyword only, via the "pattern" field
 * option) and sanitized again at render time (Validation::colorOrDefault in
 * getAuthPageSettings()); the auth templates escape them with |e('html_attr').
 *
 * Scenarios:
 *   1. POST /api/v1/settings with the PoC quote-breakout payload, a
 *      CSS-breakout payload and a <script> payload -> 400 with a field error
 *      (the quote payload was accepted with 200 before the fix)
 *   2. benign values (#A1B2C3, named color, empty string) -> 200
 *   3. unauthenticated GET /tm/login renders a saved color escaped inside the
 *      style attribute, no injected event handlers
 *   4. a malicious value stored directly in settings.yaml (legacy value that
 *      bypasses the API validation) renders as the fallback default, never as
 *      markup -- for both the style attribute and the <style> block
 *
 * Settings + user files are snapshotted with backupSettings()/restoreSettings()
 * so the live install stays byte-identical.
 */

const fs = require('fs');
const { test, expect } = require('@playwright/test');
const credentials = require('../fixtures/credentials');
const { backupSettings, restoreSettings, SETTINGS_FILE } = require('../fixtures/instance');

const BASE_URL = process.env.TYPEMILL_BASE_URL || 'http://localhost/';
// Absolute URLs: SecurityMiddleware's same-origin check requires the Referer
// to carry a host, so a relative Referer would bounce the login POST.
const LOGIN_URL = new URL(credentials.url('/tm/login'), BASE_URL).href;
const SETTINGS_API = new URL(credentials.url('/api/v1/settings'), BASE_URL).href;

const USERNAME = credentials.admin.username;
const PASSWORD = credentials.admin.password;

const QUOTE_PAYLOAD = '#fff" tabindex="0" autofocus onfocus="alert(ZZXSS9911)"';
const CSS_PAYLOAD = 'red;}body{background:url(//evil.example)}';
const SCRIPT_PAYLOAD = '<script>alert(1)</script>';
const LEGACY_ATTR_PAYLOAD = '#fff" tabindex="0" autofocus onfocus="alert(ZZLEGACY1)"';
const LEGACY_CSS_PAYLOAD = 'red}</style><script>alert(ZZLEGACY2)</script>';

/** Admin session via the login form (302 itself is the contract, never follow redirects). */
async function adminSession(playwright) {
    const ctx = await playwright.request.newContext({ baseURL: BASE_URL });
    const response = await ctx.post(LOGIN_URL, {
        maxRedirects: 0,
        headers: { Referer: LOGIN_URL, 'Content-Type': 'application/x-www-form-urlencoded' },
        form: { username: USERNAME, password: PASSWORD },
    });
    if (response.status() !== 302 || (response.headers().location || '').includes('/tm/login')) {
        throw new Error(`admin session login failed for ${USERNAME}`);
    }
    return ctx;
}

/** POST the full settings object with one key changed, like the Vue admin does. */
async function postSettings(ctx, settings, overrides) {
    return ctx.post(SETTINGS_API, {
        headers: { 'X-Session-Auth': 'true', 'Content-Type': 'application/json' },
        data: { settings: { ...settings, ...overrides } },
    });
}

test.describe('stored XSS via auth-page color settings (task 09-29-1)', () => {
    let backup = null;
    let adminCtx = null;
    let originalSettings = null;

    test.beforeAll(async ({ playwright }) => {
        backup = backupSettings();
        adminCtx = await adminSession(playwright);

        const getResponse = await adminCtx.get(SETTINGS_API, {
            headers: { 'X-Session-Auth': 'true', Accept: 'application/json' },
        });
        expect(getResponse.status()).toBe(200);
        originalSettings = (await getResponse.json()).settings;
    });

    test.afterAll(async () => {
        try {
            // restore the original color values through the API so the
            // PHP-FPM settings cache is invalidated, then restore the files
            if (adminCtx && originalSettings) {
                await postSettings(adminCtx, originalSettings, {
                    authpagebgcolor: originalSettings.authpagebgcolor,
                    authpagetextcolor: originalSettings.authpagetextcolor,
                    authpagerightbg: originalSettings.authpagerightbg,
                    authpagerighttextcolor: originalSettings.authpagerighttextcolor,
                });
            }
            if (backup) restoreSettings(backup);
        } finally {
            backup = null;
            if (adminCtx) await adminCtx.dispose();
        }
    });

    test('quote-breakout payload in authpagebgcolor is rejected with 400', async () => {
        const response = await postSettings(adminCtx, originalSettings, { authpagebgcolor: QUOTE_PAYLOAD });
        expect(response.status()).toBe(400);
        const body = await response.json();
        expect(body.errors.authpagebgcolor).toBeTruthy();
    });

    test('CSS-breakout and <script> payloads in the color settings are rejected with 400', async () => {
        for (const [field, payload] of [
            ['authpagebgcolor', CSS_PAYLOAD],
            ['authpagetextcolor', SCRIPT_PAYLOAD],
            ['authpagerightbg', CSS_PAYLOAD],
            ['authpagerighttextcolor', QUOTE_PAYLOAD],
        ]) {
            const response = await postSettings(adminCtx, originalSettings, { [field]: payload });
            expect(response.status(), `${field} should be rejected`).toBe(400);
            const body = await response.json();
            expect(body.errors[field], `${field} should carry a field error`).toBeTruthy();
        }
    });

    test('benign hex color, named color and empty value are accepted with 200', async () => {
        for (const value of ['#A1B2C3', 'red', '']) {
            const response = await postSettings(adminCtx, originalSettings, { authpagebgcolor: value });
            expect(response.status(), `value ${JSON.stringify(value)} should be accepted`).toBe(200);
        }
    });

    test('GET /tm/login renders a saved color escaped inside the style attribute', async ({ playwright }) => {
        const save = await postSettings(adminCtx, originalSettings, { authpagebgcolor: '#A1B2C3' });
        expect(save.status()).toBe(200);

        const ctx = await playwright.request.newContext({ baseURL: BASE_URL });
        try {
            const response = await ctx.get(LOGIN_URL);
            expect(response.status()).toBe(200);
            const body = await response.text();
            // html_attr escaping: the color stays inside the attribute value
            expect(body).toContain('style="background-color: &#x23;A1B2C3;');
            // no attribute breakout, no injected handlers
            expect(body).not.toContain('onfocus');
            expect(body).not.toContain('ZZXSS9911');
        } finally {
            await ctx.dispose();
        }
    });

    test('legacy malicious values stored directly in settings.yaml render as fallback defaults', async ({ playwright }) => {
        // bypass the API validation the way a pre-fix stored value would:
        // write the payload straight into settings/settings.yaml
        const original = fs.readFileSync(SETTINGS_FILE, 'utf8');
        const tampered = original
            .replace(/^authpagebgcolor:.*$/m, `authpagebgcolor: '${LEGACY_ATTR_PAYLOAD}'`)
            .replace(/^authpagerightbg:.*$/m, `authpagerightbg: '${LEGACY_CSS_PAYLOAD}'`);
        expect(tampered).not.toBe(original);
        fs.writeFileSync(SETTINGS_FILE, tampered);

        const ctx = await playwright.request.newContext({ baseURL: BASE_URL });
        try {
            const response = await ctx.get(LOGIN_URL);
            expect(response.status()).toBe(200);
            const body = await response.text();

            // no payload marker anywhere in the page (attribute and <style> block)
            expect(body).not.toContain('ZZLEGACY1');
            expect(body).not.toContain('ZZLEGACY2');
            expect(body).not.toContain('<script>alert(ZZLEGACY2)');
            expect(body).not.toContain('onfocus');

            // the attribute sink falls back to the default color, escaped
            expect(body).toContain('style="background-color: &#x23;0d9488;');
            // the <style> block falls back to the default color as plain CSS
            expect(body).toContain('background-color: #ffffff;');
        } finally {
            fs.writeFileSync(SETTINGS_FILE, original);
            await ctx.dispose();
        }
    });
});
