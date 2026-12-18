/**
 * HTTP-level regression tests for the CSRF referer origin check in
 * SecurityMiddleware (task 09-version-2-29-1/05).
 *
 * Before the fix, SecurityMiddleware only checked that *any* Referer header
 * was present, so every non-/api/ POST (login, recover, ...) could be
 * triggered from an attacker-controlled page, since browsers send at least
 * the origin as Referer on cross-site form posts. The fix rejects POSTs
 * whose Referer origin does not match the request origin (the configured
 * `fqdn` when set, otherwise the request host), and the honeypot /
 * wrong-captcha branches no longer redirect to the raw client-controlled
 * Referer value.
 *
 * Conventions: `maxRedirects: 0` because the 302 itself is the contract;
 * `baseURL` is host-only and all URLs are built via credentials.url().
 * Referer headers must be ABSOLUTE URLs — a relative Referer has no host
 * and is rejected by the origin check. Settings-mutating describes use
 * backupSettings()/restoreSettings() and self-skip when Apache workers
 * cache the old $settings array (MaxConnectionsPerChild=0) — same pattern
 * as captcha-stale-state.spec.js.
 */

const { test, expect } = require('@playwright/test');
const credentials = require('../fixtures/credentials');
const { backupSettings, restoreSettings, SETTINGS_FILE } = require('../fixtures/instance');
const fs = require('fs');

const BASE_URL = process.env.TYPEMILL_BASE_URL || 'http://localhost/';
const HOST = new URL(BASE_URL).host;
const LOGIN_URL = credentials.url('/tm/login');
const RECOVER_URL = credentials.url('/tm/recover');
const CONTENT_URL = credentials.url('/tm/content/visual');

/** Absolute URL inside the install, for use as a Referer header value. */
function absUrl(path) {
    return new URL(credentials.url(path), BASE_URL).href;
}

const SAME_ORIGIN_REFERER = absUrl('/tm/login');
const CROSS_ORIGIN_REFERER = 'https://evil.example/attack.html';
const LOOKALIKE_REFERER = 'http://localhost.evil.example/tm/login';

function readSetting(content, key) {
    const match = content.match(new RegExp(`^\\s*${key}\\s*:\\s*(.*)$`, 'm'));
    if (!match) return null;
    return match[1].trim().replace(/^['"]|['"]$/g, '');
}

function writeSetting(content, key, value) {
    const pattern = new RegExp(`^(\\s*)${key}\\s*:[^\\n]*$`, 'm');
    if (pattern.test(content)) {
        return content.replace(pattern, `$1${key}: ${value}`);
    }
    return content + `\n${key}: ${value}\n`;
}

function setSetting(key, value) {
    fs.writeFileSync(SETTINGS_FILE, writeSetting(fs.readFileSync(SETTINGS_FILE, 'utf8'), key, value));
}

/**
 * POST a urlencoded form with maxRedirects: 0 so the middleware's 302 is
 * visible. `referer: null` sends no Referer header at all.
 */
async function postForm(ctx, url, form, referer) {
    const headers = { 'Content-Type': 'application/x-www-form-urlencoded' };
    if (referer !== null && referer !== undefined) headers.Referer = referer;
    return ctx.post(url, { maxRedirects: 0, headers, data: form });
}

function loginForm() {
    return [
        'username=' + credentials.admin.username,
        'password=' + credentials.admin.password,
        'personal-honey-mail=',
    ].join('&');
}

test.describe('SecurityMiddleware referer origin check (task 09-05)', () => {
    test('POST without Referer is redirected to login (existing behavior)', async ({ playwright }) => {
        const ctx = await playwright.request.newContext({ baseURL: BASE_URL });
        try {
            const res = await postForm(ctx, LOGIN_URL, loginForm(), null);
            expect(res.status()).toBe(302);
            expect(res.headers().location).toBe(LOGIN_URL);
        } finally {
            await ctx.dispose();
        }
    });

    test('cross-origin Referer is rejected even with valid credentials', async ({ playwright }) => {
        const ctx = await playwright.request.newContext({ baseURL: BASE_URL });
        try {
            const res = await postForm(ctx, LOGIN_URL, loginForm(), CROSS_ORIGIN_REFERER);
            expect(res.status()).toBe(302);
            expect(res.headers().location).toBe(LOGIN_URL);

            // no session must have been created: the protected page still bounces
            const protectedPage = await ctx.get(CONTENT_URL, { maxRedirects: 0 });
            expect(protectedPage.status()).toBe(302);
        } finally {
            await ctx.dispose();
        }
    });

    test('lookalike-host Referer is rejected', async ({ playwright }) => {
        const ctx = await playwright.request.newContext({ baseURL: BASE_URL });
        try {
            const res = await postForm(ctx, LOGIN_URL, loginForm(), LOOKALIKE_REFERER);
            expect(res.status()).toBe(302);
            expect(res.headers().location).toBe(LOGIN_URL);
        } finally {
            await ctx.dispose();
        }
    });

    test('relative Referer (no host) is rejected', async ({ playwright }) => {
        const ctx = await playwright.request.newContext({ baseURL: BASE_URL });
        try {
            const res = await postForm(ctx, LOGIN_URL, loginForm(), LOGIN_URL);
            expect(res.status()).toBe(302);
            expect(res.headers().location).toBe(LOGIN_URL);
        } finally {
            await ctx.dispose();
        }
    });

    test('malformed Referer is rejected', async ({ playwright }) => {
        const ctx = await playwright.request.newContext({ baseURL: BASE_URL });
        try {
            const res = await postForm(ctx, LOGIN_URL, loginForm(), 'not-a-url');
            expect(res.status()).toBe(302);
            expect(res.headers().location).toBe(LOGIN_URL);
        } finally {
            await ctx.dispose();
        }
    });

    test('same-origin Referer with valid credentials still logs in', async ({ playwright }) => {
        const ctx = await playwright.request.newContext({ baseURL: BASE_URL });
        try {
            const res = await postForm(ctx, LOGIN_URL, loginForm(), SAME_ORIGIN_REFERER);
            expect(res.status()).toBe(302);
            expect(res.headers().location).toBe(CONTENT_URL);
        } finally {
            await ctx.dispose();
        }
    });

    test('same-origin Referer with wrong credentials fails normally (302 to login)', async ({ playwright }) => {
        const ctx = await playwright.request.newContext({ baseURL: BASE_URL });
        try {
            const res = await postForm(
                ctx,
                LOGIN_URL,
                'username=' + credentials.admin.username + '&password=definitely-wrong',
                SAME_ORIGIN_REFERER,
            );
            expect(res.status()).toBe(302);
            expect(res.headers().location).toBe(LOGIN_URL);
        } finally {
            await ctx.dispose();
        }
    });

    test('honeypot redirects to the internal login route, not to the Referer', async ({ playwright }) => {
        const ctx = await playwright.request.newContext({ baseURL: BASE_URL });
        try {
            // same-origin referer with a unique marker so we can prove the
            // Location header does not echo the client-controlled value
            const referer = SAME_ORIGIN_REFERER + '?honeypot-marker=1';
            const res = await postForm(
                ctx,
                LOGIN_URL,
                loginForm() + '&personal-honey-mail=spam@example.com',
                referer,
            );
            expect(res.status()).toBe(302);
            expect(res.headers().location).toBe(LOGIN_URL);
            expect(res.headers().location).not.toContain('honeypot-marker');
        } finally {
            await ctx.dispose();
        }
    });

    test('honeypot with cross-origin Referer is stopped by the origin check first', async ({ playwright }) => {
        const ctx = await playwright.request.newContext({ baseURL: BASE_URL });
        try {
            const res = await postForm(
                ctx,
                LOGIN_URL,
                loginForm() + '&personal-honey-mail=spam@example.com',
                CROSS_ORIGIN_REFERER,
            );
            expect(res.status()).toBe(302);
            expect(res.headers().location).toBe(LOGIN_URL);
        } finally {
            await ctx.dispose();
        }
    });

    test('API POST without Referer still bypasses the form checks (auth middleware applies)', async ({ playwright }) => {
        const ctx = await playwright.request.newContext({ baseURL: BASE_URL });
        try {
            const res = await ctx.post(credentials.url('/api/v1/article'), {
                maxRedirects: 0,
                headers: { 'Content-Type': 'application/json' },
                data: '{}',
            });
            expect(res.status()).toBe(401);
            expect(await res.json()).toEqual({ message: 'Authentication required.' });
        } finally {
            await ctx.dispose();
        }
    });
});

test.describe('referer origin check on POST /tm/recover', () => {
    let backup = null;
    let enabled = false;

    const SKIP_REASON =
        'recoverpw=true did not take effect — Apache workers may be caching ' +
        'the old $settings array (MaxConnectionsPerChild=0). Restart Apache ' +
        '(apache2ctl graceful) or run the spec after a fresh worker was spawned.';

    test.beforeAll(async ({ playwright }) => {
        backup = backupSettings();
        setSetting('recoverpw', 'true');

        // probe until some worker serves GET /tm/recover with 200
        for (let i = 0; i < 25; i++) {
            const ctx = await playwright.request.newContext({ baseURL: BASE_URL });
            try {
                const res = await ctx.get(RECOVER_URL);
                if (res.status() === 200) {
                    enabled = true;
                    break;
                }
            } finally {
                await ctx.dispose();
            }
        }
        if (!enabled) {
            test.info().annotations.push({ type: 'skip-reason', description: SKIP_REASON });
        }
    });

    test.afterAll(() => {
        try {
            if (backup) restoreSettings(backup);
        } finally {
            backup = null;
        }
    });

    test('cross-origin Referer is rejected with 302 to login', async ({ playwright }) => {
        test.skip(!enabled, SKIP_REASON);
        const ctx = await playwright.request.newContext({ baseURL: BASE_URL });
        try {
            const res = await postForm(ctx, RECOVER_URL, 'email=nobody@example.com', CROSS_ORIGIN_REFERER);
            expect(res.status()).toBe(302);
            expect(res.headers().location).toBe(LOGIN_URL);
        } finally {
            await ctx.dispose();
        }
    });

    test('same-origin Referer is processed (200 confirmation page, not a bounce)', async ({ playwright }) => {
        test.skip(!enabled, SKIP_REASON);
        const ctx = await playwright.request.newContext({ baseURL: BASE_URL });
        try {
            const res = await postForm(ctx, RECOVER_URL, 'email=nobody@example.com', absUrl('/tm/recover'));
            expect(res.status()).toBe(200);
        } finally {
            await ctx.dispose();
        }
    });
});

test.describe('fqdn as canonical origin (scheme compared)', () => {
    let backup = null;
    let enabled = false;

    // instance is plain http, so fqdn with https scheme makes same-host
    // http referers rejectable — that is what the probe looks for
    const FQDN = 'https://' + HOST;
    const HTTPS_REFERER = 'https://' + HOST + LOGIN_URL;

    const SKIP_REASON =
        'fqdn=' + FQDN + ' did not take effect — Apache workers may be ' +
        'caching the old $settings array (MaxConnectionsPerChild=0). Restart ' +
        'Apache (apache2ctl graceful) or run the spec after a fresh worker was spawned.';

    test.beforeAll(async ({ playwright }) => {
        backup = backupSettings();
        setSetting('fqdn', FQDN);

        // probe: an absolute same-host http referer must start being
        // rejected once a worker has loaded the fqdn (before that, the
        // request-host fallback accepts it)
        for (let i = 0; i < 25; i++) {
            const ctx = await playwright.request.newContext({ baseURL: BASE_URL });
            try {
                const res = await postForm(ctx, LOGIN_URL, loginForm(), SAME_ORIGIN_REFERER);
                if (res.status() === 302 && res.headers().location === LOGIN_URL) {
                    enabled = true;
                    break;
                }
            } finally {
                await ctx.dispose();
            }
        }
        if (!enabled) {
            test.info().annotations.push({ type: 'skip-reason', description: SKIP_REASON });
        }
    });

    test.afterAll(() => {
        try {
            if (backup) restoreSettings(backup);
        } finally {
            backup = null;
        }
    });

    test('Referer matching fqdn scheme+host is accepted', async ({ playwright }) => {
        test.skip(!enabled, SKIP_REASON);
        const ctx = await playwright.request.newContext({ baseURL: BASE_URL });
        try {
            const res = await postForm(ctx, LOGIN_URL, loginForm(), HTTPS_REFERER);
            expect(res.status()).toBe(302);
            expect(res.headers().location).toBe(CONTENT_URL);
        } finally {
            await ctx.dispose();
        }
    });

    test('same-host Referer with scheme differing from fqdn is rejected', async ({ playwright }) => {
        test.skip(!enabled, SKIP_REASON);
        const ctx = await playwright.request.newContext({ baseURL: BASE_URL });
        try {
            const res = await postForm(ctx, LOGIN_URL, loginForm(), SAME_ORIGIN_REFERER);
            expect(res.status()).toBe(302);
            expect(res.headers().location).toBe(LOGIN_URL);
        } finally {
            await ctx.dispose();
        }
    });
});
