/**
 * HTTP-level regression tests for the CSRF referer origin check in
 * SecurityMiddleware (task 09-version-2-29-1/05).
 *
 * Before the fix, SecurityMiddleware only checked that *any* Referer header
 * was present, so every non-/api/ POST (login, recover, ...) could be
 * triggered from an attacker-controlled page, since browsers send at least
 * the origin as Referer on cross-site form posts. The fix rejects POSTs
 * whose Referer origin does not match the request origin, and the honeypot /
 * wrong-captcha branches no longer redirect to the raw client-controlled
 * Referer value.
 *
 * Since task 10-04 (PikaPods/docker), the check prefers the browser-set
 * `Sec-Fetch-Site` header and otherwise compares hosts only — scheme and
 * port are ignored because they are unreliable behind a reverse proxy
 * (X-Forwarded-Proto/Port), and the configured `fqdn` is an *additional*
 * allowed host, not a canonical origin.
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
async function postForm(ctx, url, form, referer, extraHeaders) {
    const headers = { 'Content-Type': 'application/x-www-form-urlencoded', ...(extraHeaders || {}) };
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

test.describe('fqdn as additional allowed origin (scheme ignored, task 10-04)', () => {
    let backup = null;
    let enabled = false;

    // fqdn points to a public host that differs from the local request host;
    // a referer matching that host is only accepted once a worker has loaded
    // the fqdn setting (before that, the request-host fallback rejects it)
    const FQDN = 'https://public.example.com';
    const FQDN_REFERER = FQDN + credentials.url('/tm/login');
    const FQDN_REFERER_HTTP = 'http://public.example.com' + credentials.url('/tm/login');

    const SKIP_REASON =
        'fqdn=' + FQDN + ' did not take effect — Apache workers may be ' +
        'caching the old $settings array (MaxConnectionsPerChild=0). Restart ' +
        'Apache (apache2ctl graceful) or run the spec after a fresh worker was spawned.';

    test.beforeAll(async ({ playwright }) => {
        backup = backupSettings();
        setSetting('fqdn', FQDN);

        // probe: a referer on the fqdn host must start being accepted once a
        // worker has loaded the fqdn (before that it is rejected)
        for (let i = 0; i < 25; i++) {
            const ctx = await playwright.request.newContext({ baseURL: BASE_URL });
            try {
                const res = await postForm(ctx, LOGIN_URL, loginForm(), FQDN_REFERER);
                if (res.status() === 302 && res.headers().location === CONTENT_URL) {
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

    test('Referer matching the fqdn host is accepted', async ({ playwright }) => {
        test.skip(!enabled, SKIP_REASON);
        const ctx = await playwright.request.newContext({ baseURL: BASE_URL });
        try {
            const res = await postForm(ctx, LOGIN_URL, loginForm(), FQDN_REFERER);
            expect(res.status()).toBe(302);
            expect(res.headers().location).toBe(CONTENT_URL);
        } finally {
            await ctx.dispose();
        }
    });

    test('scheme is ignored: http Referer on the fqdn host is accepted too', async ({ playwright }) => {
        test.skip(!enabled, SKIP_REASON);
        const ctx = await playwright.request.newContext({ baseURL: BASE_URL });
        try {
            const res = await postForm(ctx, LOGIN_URL, loginForm(), FQDN_REFERER_HTTP);
            expect(res.status()).toBe(302);
            expect(res.headers().location).toBe(CONTENT_URL);
        } finally {
            await ctx.dispose();
        }
    });

    test('Referer matching the request host is still accepted when fqdn is set elsewhere', async ({ playwright }) => {
        test.skip(!enabled, SKIP_REASON);
        const ctx = await playwright.request.newContext({ baseURL: BASE_URL });
        try {
            const res = await postForm(ctx, LOGIN_URL, loginForm(), SAME_ORIGIN_REFERER);
            expect(res.status()).toBe(302);
            expect(res.headers().location).toBe(CONTENT_URL);
        } finally {
            await ctx.dispose();
        }
    });

    test('cross-origin Referer is still rejected when fqdn is set', async ({ playwright }) => {
        test.skip(!enabled, SKIP_REASON);
        const ctx = await playwright.request.newContext({ baseURL: BASE_URL });
        try {
            const res = await postForm(ctx, LOGIN_URL, loginForm(), CROSS_ORIGIN_REFERER);
            expect(res.status()).toBe(302);
            expect(res.headers().location).toBe(LOGIN_URL);
        } finally {
            await ctx.dispose();
        }
    });
});

test.describe('Sec-Fetch-Site header wins over Referer (task 10-04)', () => {
    test('Sec-Fetch-Site: same-origin allows login even with a cross-origin Referer', async ({ playwright }) => {
        const ctx = await playwright.request.newContext({ baseURL: BASE_URL });
        try {
            const res = await postForm(ctx, LOGIN_URL, loginForm(), CROSS_ORIGIN_REFERER, { 'Sec-Fetch-Site': 'same-origin' });
            expect(res.status()).toBe(302);
            expect(res.headers().location).toBe(CONTENT_URL);
        } finally {
            await ctx.dispose();
        }
    });

    test('Sec-Fetch-Site: none is allowed', async ({ playwright }) => {
        const ctx = await playwright.request.newContext({ baseURL: BASE_URL });
        try {
            const res = await postForm(ctx, LOGIN_URL, loginForm(), SAME_ORIGIN_REFERER, { 'Sec-Fetch-Site': 'none' });
            expect(res.status()).toBe(302);
            expect(res.headers().location).toBe(CONTENT_URL);
        } finally {
            await ctx.dispose();
        }
    });

    test('Sec-Fetch-Site: cross-site is rejected even with a same-origin Referer', async ({ playwright }) => {
        const ctx = await playwright.request.newContext({ baseURL: BASE_URL });
        try {
            const res = await postForm(ctx, LOGIN_URL, loginForm(), SAME_ORIGIN_REFERER, { 'Sec-Fetch-Site': 'cross-site' });
            expect(res.status()).toBe(302);
            expect(res.headers().location).toBe(LOGIN_URL);
        } finally {
            await ctx.dispose();
        }
    });

    test('Sec-Fetch-Site: same-site (sibling subdomain) is rejected', async ({ playwright }) => {
        const ctx = await playwright.request.newContext({ baseURL: BASE_URL });
        try {
            const res = await postForm(ctx, LOGIN_URL, loginForm(), SAME_ORIGIN_REFERER, { 'Sec-Fetch-Site': 'same-site' });
            expect(res.status()).toBe(302);
            expect(res.headers().location).toBe(LOGIN_URL);
        } finally {
            await ctx.dispose();
        }
    });

    test('Referer with explicit standard port is accepted (port ignored)', async ({ playwright }) => {
        const ctx = await playwright.request.newContext({ baseURL: BASE_URL });
        try {
            const res = await postForm(ctx, LOGIN_URL, loginForm(), 'http://localhost:80' + credentials.url('/tm/login'));
            expect(res.status()).toBe(302);
            expect(res.headers().location).toBe(CONTENT_URL);
        } finally {
            await ctx.dispose();
        }
    });
});

test.describe('proxy detection on: reverse-proxy headers (PikaPods/docker case, task 10-04)', () => {
    let backup = null;
    let enabled = false;

    // the docker image sets TYPEMILL_PROXY_DETECTION=true; locally we enable
    // the same via settings so X-Forwarded-* headers are honoured
    const XFH = 'pod.example.com';
    const PUBLIC_REFERER = 'https://' + XFH + credentials.url('/tm/login');
    const HTTPS_REFERER = 'https://' + HOST + credentials.url('/tm/login');

    const SKIP_REASON =
        'proxy=true did not take effect — Apache workers may be caching ' +
        'the old $settings array (MaxConnectionsPerChild=0). Restart Apache ' +
        '(apache2ctl graceful) or run the spec after a fresh worker was spawned.';

    test.beforeAll(async ({ playwright }) => {
        backup = backupSettings();
        setSetting('proxy', 'true');

        // probe: with proxy detection loaded, X-Forwarded-Host rewrites the
        // request host, so a referer on that host starts being accepted
        for (let i = 0; i < 25; i++) {
            const ctx = await playwright.request.newContext({ baseURL: BASE_URL });
            try {
                const res = await postForm(ctx, LOGIN_URL, loginForm(), PUBLIC_REFERER, { 'X-Forwarded-Host': XFH });
                if (res.status() === 302 && res.headers().location === CONTENT_URL) {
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

    test('X-Forwarded-Proto: https without X-Forwarded-Port + https Referer logs in (was rejected in 2.29.1)', async ({ playwright }) => {
        test.skip(!enabled, SKIP_REASON);
        const ctx = await playwright.request.newContext({ baseURL: BASE_URL });
        try {
            const res = await postForm(ctx, LOGIN_URL, loginForm(), HTTPS_REFERER, { 'X-Forwarded-Proto': 'https' });
            expect(res.status()).toBe(302);
            expect(res.headers().location).toBe(CONTENT_URL);
        } finally {
            await ctx.dispose();
        }
    });

    test('X-Forwarded-Proto: https + X-Forwarded-Port: 443 + https Referer logs in', async ({ playwright }) => {
        test.skip(!enabled, SKIP_REASON);
        const ctx = await playwright.request.newContext({ baseURL: BASE_URL });
        try {
            const res = await postForm(ctx, LOGIN_URL, loginForm(), HTTPS_REFERER, { 'X-Forwarded-Proto': 'https', 'X-Forwarded-Port': '443' });
            expect(res.status()).toBe(302);
            expect(res.headers().location).toBe(CONTENT_URL);
        } finally {
            await ctx.dispose();
        }
    });

    test('X-Forwarded-Host + X-Forwarded-Proto + public Referer logs in (normal PikaPods setup)', async ({ playwright }) => {
        test.skip(!enabled, SKIP_REASON);
        const ctx = await playwright.request.newContext({ baseURL: BASE_URL });
        try {
            const res = await postForm(ctx, LOGIN_URL, loginForm(), PUBLIC_REFERER, { 'X-Forwarded-Host': XFH, 'X-Forwarded-Proto': 'https' });
            expect(res.status()).toBe(302);
            expect(res.headers().location).toBe(CONTENT_URL);
        } finally {
            await ctx.dispose();
        }
    });

    test('http Referer on the same host still works when the proxy forces https (scheme ignored)', async ({ playwright }) => {
        test.skip(!enabled, SKIP_REASON);
        const ctx = await playwright.request.newContext({ baseURL: BASE_URL });
        try {
            const res = await postForm(ctx, LOGIN_URL, loginForm(), SAME_ORIGIN_REFERER, { 'X-Forwarded-Proto': 'https' });
            expect(res.status()).toBe(302);
            expect(res.headers().location).toBe(CONTENT_URL);
        } finally {
            await ctx.dispose();
        }
    });

    test('cross-origin Referer is still rejected with proxy headers on', async ({ playwright }) => {
        test.skip(!enabled, SKIP_REASON);
        const ctx = await playwright.request.newContext({ baseURL: BASE_URL });
        try {
            const res = await postForm(ctx, LOGIN_URL, loginForm(), CROSS_ORIGIN_REFERER, { 'X-Forwarded-Host': XFH, 'X-Forwarded-Proto': 'https' });
            expect(res.status()).toBe(302);
            expect(res.headers().location).toBe(LOGIN_URL);
        } finally {
            await ctx.dispose();
        }
    });
});
