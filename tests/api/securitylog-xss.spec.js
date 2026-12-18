/**
 * Regression tests for stored XSS via the security log
 * (tasks/09-version-2-29-1/03-xss-via-security-log.md).
 *
 * An unauthenticated attacker can plant HTML/JS in the Referer header of a POST
 * that trips the honeypot check (SecurityMiddleware). The raw value used to be
 * written to data/security/securitylog.txt and was later rendered with v-html
 * in the Kixote console (vue-kixote.js), executing in the admin session.
 *
 * Fix under test: Helpers::addLogEntry() HTML-escapes the entry at write time.
 * (Legacy raw entries are additionally escaped on read in
 * ControllerApiGlobals::showSecurityLog; that path needs a pre-fix log line on
 * disk which this spec cannot write, as the web server owns the file.)
 *
 * HTTP-level tests (api project): plant via unauthenticated honeypot POST,
 * read back via GET /api/v1/securitylog with an admin session, and inspect the
 * log file on disk.
 *
 * settings.yaml is snapshotted/restored with backupSettings(). The log file
 * lives in /data, which is disposable derived data, and is only read here —
 * the web server (www-data) owns it, so the spec cannot restore it.
 */

const { test, expect } = require('@playwright/test');
const fs = require('fs');
const path = require('path');
const credentials = require('../fixtures/credentials');
const { backupSettings, restoreSettings, SETTINGS_FILE, REPO_ROOT } = require('../fixtures/instance');

const BASE_URL = process.env.TYPEMILL_BASE_URL || 'http://localhost/';
const LOGIN_URL = credentials.url('/tm/login');
const SECURITYLOG_URL = credentials.url('/api/v1/securitylog');
const LOG_FILE = path.join(REPO_ROOT, 'data', 'security', 'securitylog.txt');

const PAYLOAD = '<img src=x onerror=alert(1)>';
const ESCAPED = '&lt;img src=x onerror=alert(1)&gt;';

const SKIP_REASON =
    `securitylog=true did not take effect — Apache workers ` +
    `may be caching the old $settings array (MaxConnectionsPerChild=0). ` +
    `Restart Apache (apache2ctl graceful) or run the spec after a fresh ` +
    `worker has been spawned.`;

function setSecuritylog(value) {
    const pattern = /^(\s*)securitylog\s*:[^\n]*$/m;
    let yaml = fs.readFileSync(SETTINGS_FILE, 'utf8');
    if (pattern.test(yaml)) {
        yaml = yaml.replace(pattern, `$1securitylog: ${value}`);
    } else {
        yaml += `\nsecuritylog: ${value}\n`;
    }
    fs.writeFileSync(SETTINGS_FILE, yaml);
}

function readLog() {
    try {
        return fs.readFileSync(LOG_FILE, 'utf8');
    } catch {
        return '';
    }
}

/**
 * Plant a honeypot hit: POST /tm/login with the given Referer and the honeypot
 * field filled. SecurityMiddleware logs the Referer and 302s back to it.
 * No valid credentials are needed — the middleware answers before the
 * controller. maxRedirects: 0 because the 302 itself is the contract.
 */
async function plantHoneypot(context, referer) {
    return context.post(LOGIN_URL, {
        maxRedirects: 0,
        headers: { Referer: referer },
        form: {
            'personal-honey-mail': 'spam',
            username: 'nobody',
            password: 'wrong',
        },
    });
}

/**
 * Probe whether a freshly written securitylog=true setting has reached the
 * worker handling our requests, by planting a unique marker referer and
 * looking for it in the log file.
 */
async function probeSecuritylogEnabled(playwright, attempts = 25) {
    for (let i = 0; i < attempts; i++) {
        const context = await playwright.request.newContext({ baseURL: BASE_URL });
        try {
            const marker = `https://example.com/probe-${Date.now()}-${i}`;
            await plantHoneypot(context, marker);
            if (readLog().includes(`honeypot ${marker}`)) return true;
        } finally {
            await context.dispose();
        }
    }
    return false;
}

/**
 * Admin session login (the honeypot plant itself is unauthenticated). The
 * returned context carries the typemill-session cookie; API calls still need
 * the X-Session-Auth: true header.
 */
async function adminSession(playwright) {
    const context = await playwright.request.newContext({ baseURL: BASE_URL });
    const response = await context.post(LOGIN_URL, {
        headers: { Referer: LOGIN_URL },
        form: { username: credentials.admin.username, password: credentials.admin.password },
    });
    if (new URL(response.url()).pathname.includes('/tm/login')) {
        throw new Error(`session login failed for ${credentials.admin.username}`);
    }
    return context;
}

async function getSecurityLog(context) {
    const response = await context.get(SECURITYLOG_URL, {
        headers: { 'X-Session-Auth': 'true', Accept: 'application/json' },
    });
    expect(response.status()).toBe(200);
    return response.json();
}

test.describe('security log stored XSS (task 09-03)', () => {
    let backup;
    let enabled;

    test.beforeAll(async ({ playwright }) => {
        backup = backupSettings();
        setSecuritylog('true');
        enabled = await probeSecuritylogEnabled(playwright);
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

    test('honeypot Referer payload is stored HTML-escaped in the log file', async ({ playwright }) => {
        test.skip(!enabled, SKIP_REASON);

        const context = await playwright.request.newContext({ baseURL: BASE_URL });
        try {
            const response = await plantHoneypot(context, PAYLOAD);
            expect(response.status()).toBe(302);

            const log = readLog();
            expect(log).toContain(`honeypot ${ESCAPED}`);
            expect(log).not.toContain(PAYLOAD);
        } finally {
            await context.dispose();
        }
    });

    test('GET /api/v1/securitylog returns only escaped lines (no raw markup)', async ({ playwright }) => {
        test.skip(!enabled, SKIP_REASON);

        const context = await adminSession(playwright);
        try {
            await plantHoneypot(context, PAYLOAD);

            const data = await getSecurityLog(context);
            expect(Array.isArray(data.lines)).toBe(true);
            expect(data.lines.length).toBeGreaterThan(0);

            const raw = await context
                .get(SECURITYLOG_URL, { headers: { 'X-Session-Auth': 'true' } })
                .then((r) => r.text());
            expect(raw).toContain(ESCAPED);
            expect(raw).not.toContain(PAYLOAD);
            for (const line of data.lines) {
                expect(line, `raw "<" in log line: ${line}`).not.toContain('<');
            }
        } finally {
            await context.dispose();
        }
    });

    test('plain Referer is still logged verbatim (no over-escaping regression)', async ({ playwright }) => {
        test.skip(!enabled, SKIP_REASON);

        const referer = 'https://example.com/some/page';
        const context = await playwright.request.newContext({ baseURL: BASE_URL });
        try {
            const response = await plantHoneypot(context, referer);
            expect(response.status()).toBe(302);
            expect(readLog()).toContain(`honeypot ${referer}`);
        } finally {
            await context.dispose();
        }
    });
});
