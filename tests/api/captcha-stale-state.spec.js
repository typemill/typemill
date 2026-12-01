/**
 * HTTP-level regression tests for SecurityMiddleware's captcha handling.
 *
 * Targeted at the bug where `SecurityMiddleware::process()` called
 * `Gregwar\Captcha\PhraseBuilder::comparePhrases($_SESSION['phrase'], ...)`
 * without first verifying that `$_SESSION['phrase']` was set. The session key
 * `phrase` and the flag `captcha` are managed independently, so a stale
 * `(captcha='error', phrase missing)` state can develop — most notably after
 * `ValidationErrorsMiddleware` unsets `phrase` between redirects. The fix adds
 * a precondition so the comparison is short-circuited and the request falls
 * into the existing wrong-captcha branch.
 *
 * The bug only manifests when:
 *   1. `$_SESSION['captcha']` is truthy (any value: `true`, `'error'`, ...),
 *   2. `$_SESSION['phrase']` is not set,
 *   3. The incoming POST carries a non-null `captcha` field.
 *
 * To engineer that state, the spec primes it via the documented wrong-captcha
 * flow (which is what the production trace shows) and then sends a second POST
 * without re-rendering the login page in between.
 *
 * Note: `authcaptcha` must be enabled (`'standard'`) for the captcha helper to
 * run on the login page and prime the session. The local dev instance has
 * `MaxConnectionsPerChild: 0`, so existing Apache workers cache `$settings`
 * indefinitely; a fresh worker needs to handle a request for a settings change
 * to take effect. `probeCaptchaEnabled()` retries the GET a few times and skips
 * the suite if no worker picks the change up — restarting Apache
 * (`apache2ctl graceful`) is the deterministic fix in that situation.
 */

const { test, expect } = require('@playwright/test');
const credentials = require('../fixtures/credentials');
const { backupSettings, restoreSettings, SETTINGS_FILE } = require('../fixtures/instance');
const fs = require('fs');

const AUTHCAPTCHA_KEY = 'authcaptcha';
const AUTHCAPTCHA_VALUE = 'standard';
const LOGIN_URL = credentials.url('/tm/login');

const SKIP_REASON =
    `authcaptcha=${AUTHCAPTCHA_VALUE} did not take effect — Apache workers ` +
    `may be caching the old $settings array (MaxConnectionsPerChild=0). ` +
    `Restart Apache (apache2ctl graceful) or run the spec after a fresh ` +
    `worker has been spawned.`;

function readAuthCaptcha(content) {
    const match = content.match(new RegExp(`^\\s*${AUTHCAPTCHA_KEY}\\s*:\\s*(.*)$`, 'm'));
    if (!match) return null;
    return match[1].trim().replace(/^['"]|['"]$/g, '');
}

function writeAuthCaptcha(content, value) {
    const pattern = new RegExp(`^(\\s*)${AUTHCAPTCHA_KEY}\\s*:[^\\n]*$`, 'm');
    if (pattern.test(content)) {
        return content.replace(pattern, `$1${AUTHCAPTCHA_KEY}: ${value}`);
    }
    return content + `\n${AUTHCAPTCHA_KEY}: ${value}\n`;
}

function setAuthCaptcha(value) {
    fs.writeFileSync(
        SETTINGS_FILE,
        writeAuthCaptcha(fs.readFileSync(SETTINGS_FILE, 'utf8'), value),
    );
}

/**
 * Probe the login page a handful of times to detect whether any Apache worker
 * has loaded the new `authcaptcha` value. Returns true as soon as the rendered
 * form contains `name="captcha"`. We can only wait for a fresh worker to be
 * spawned (which happens on load) — we cannot force a recycle because
 * `MaxConnectionsPerChild: 0`.
 */
async function probeCaptchaEnabled(playwright, attempts = 25) {
    const baseURL = process.env.TYPEMILL_BASE_URL || 'http://localhost/';
    for (let i = 0; i < attempts; i++) {
        const ctx = await playwright.request.newContext({ baseURL });
        try {
            const response = await ctx.get(LOGIN_URL);
            if (response.status() === 200) {
                const body = await response.text();
                if (body.includes('name="captcha"')) return true;
            }
        } finally {
            await ctx.dispose();
        }
    }
    return false;
}

/**
 * POST a urlencoded login form to `/tm/login` with `Referer` set, since
 * SecurityMiddleware bounces POSTs without a Referer back to the login page.
 *
 * `maxRedirects: 0` is essential: Playwright's request context follows
 * redirects by default, so the middleware's 302 would be followed to the
 * login page and surface as a 200. The 302 itself is the contract here.
 */
async function postLoginInContext(ctx, body) {
    return await ctx.post(LOGIN_URL, {
        maxRedirects: 0,
        headers: {
            Referer: LOGIN_URL,
            'Content-Type': 'application/x-www-form-urlencoded',
        },
        data: body,
    });
}

test.describe('SecurityMiddleware captcha stale-state', () => {
    let snapshot = null;

    test.beforeAll(async ({ playwright }) => {
        snapshot = backupSettings();
        setAuthCaptcha(AUTHCAPTCHA_VALUE);

        const enabled = await probeCaptchaEnabled(playwright);
        if (!enabled) {
            // Mark the suite as disabled for this run. `test.skip` inside
            // `beforeAll` does not propagate to subsequent tests, so we stash
            // the result and let every test self-skip.
            test.info().annotations.push({ type: 'skip-reason', description: SKIP_REASON });
            snapshot.skip = true;
        }
    });

    test.afterAll(() => {
        try {
            if (snapshot) restoreSettings(snapshot);
        } finally {
            snapshot = null;
        }
    });

    test('wrong captcha submission redirects to the referer (regression baseline)', async ({ playwright }) => {
        test.skip(snapshot && snapshot.skip, SKIP_REASON);

        const baseURL = process.env.TYPEMILL_BASE_URL || 'http://localhost/';
        const ctx = await playwright.request.newContext({ baseURL });
        try {
            // GET primes the session: server-side captcha helper sets
            // `$_SESSION['captcha'] = true` and `$_SESSION['phrase'] = <word>`.
            const prime = await ctx.get(LOGIN_URL);
            expect(prime.status()).toBe(200);
            expect(await prime.text()).toContain('name="captcha"');

            // Wrong captcha answer — middleware must take the wrong-captcha
            // branch, log a securitylog entry when enabled, and redirect.
            const wrong = await postLoginInContext(ctx, [
                'username=',
                'password=',
                'captcha=definitely-not-the-captcha',
                'personal-honey-mail=',
            ].join('&'));

            expect(wrong.status()).toBe(302);
            expect(wrong.headers().location).toBe(LOGIN_URL);
        } finally {
            await ctx.dispose();
        }
    });

    test('replaying POST after a wrong-captcha attempt does not crash the middleware (fix)', async ({ playwright }) => {
        test.skip(snapshot && snapshot.skip, SKIP_REASON);

        const baseURL = process.env.TYPEMILL_BASE_URL || 'http://localhost/';
        const ctx = await playwright.request.newContext({ baseURL });
        try {
            // 1) Prime the session so captcha + phrase exist.
            const prime = await ctx.get(LOGIN_URL);
            expect(prime.status()).toBe(200);

            // 2) Wrong-captcha submission. Middleware takes the wrong-captcha
            // branch which sets `$_SESSION['captcha'] = 'error'` and unsets
            // `$_SESSION['phrase']`. This is the exact stale state the
            // production trace exhibits.
            const wrong = await postLoginInContext(ctx, [
                'username=',
                'password=',
                'captcha=definitely-not-the-captcha',
                'personal-honey-mail=',
            ].join('&'));
            expect(wrong.status()).toBe(302);

            // 3) Replay POST without re-rendering the page (no intermediate
            // GET) — the cookie jar still carries `captcha='error'`, and
            // `phrase` is missing. Before the fix this crashed with a
            // TypeError because `comparePhrases(null, ...)` was called.
            const replay = await postLoginInContext(ctx, [
                'username=',
                'password=',
                'captcha=any-value',
                'personal-honey-mail=',
            ].join('&'));

            // After the fix the middleware short-circuits on the missing
            // `phrase` and reuses the wrong-captcha redirect. The original
            // bug surfaced as `TypeError` ⇒ Slim `ErrorMiddleware` returned a
            // 500-class page.
            expect(replay.status()).toBe(302);
            expect(replay.headers().location).toBe(LOGIN_URL);
            expect(replay.status()).toBeLessThan(500);
        } finally {
            await ctx.dispose();
        }
    });

    test('replaying POST with full login form fields still does not crash', async ({ playwright }) => {
        test.skip(snapshot && snapshot.skip, SKIP_REASON);

        const baseURL = process.env.TYPEMILL_BASE_URL || 'http://localhost/';
        const ctx = await playwright.request.newContext({ baseURL });
        try {
            // Same setup: prime → wrong-captcha → replay, but the replay
            // carries a realistic form body (filled username, password,
            // honeypot empty). The bug must not manifest regardless of which
            // additional fields are present.
            await ctx.get(LOGIN_URL);

            const wrong = await postLoginInContext(ctx, [
                'username=' + credentials.admin.username,
                'password=' + credentials.admin.password,
                'captcha=definitely-not-the-captcha',
                'personal-honey-mail=',
            ].join('&'));
            expect(wrong.status()).toBe(302);

            const replay = await postLoginInContext(ctx, [
                'username=' + credentials.admin.username,
                'password=' + credentials.admin.password,
                'captcha=stale-value',
                'personal-honey-mail=',
            ].join('&'));

            expect(replay.status()).toBe(302);
            expect(replay.headers().location).toBe(LOGIN_URL);
            expect(replay.status()).toBeLessThan(500);
        } finally {
            await ctx.dispose();
        }
    });
});
