/**
 * Regression tests for CWE-204 account enumeration via `POST /tm/recover`
 * (see tasks/10-planned/07-username-disclosure-on-recover.md).
 *
 * The recovery confirmation page must be identical for registered and
 * unregistered email addresses: no `Dear <username>`, no mail error, no
 * recover token in the response body.
 *
 * These are HTTP-level tests (api project, no browser spin-up): the endpoint
 * is a plain form POST and all assertions are on the response.
 *
 * `recoverpw` and `fqdn` are enabled directly in `settings/settings.yaml`
 * for the duration of the suite — `fqdn` is required to reach the code path
 * that used to leak. `backupSettings`/`restoreSettings` leave the install
 * (including `settings/users/*`, which gains a recover token when the mail
 * actually sends) byte-identical afterwards.
 */

const { test, expect } = require('@playwright/test');
const fs = require('fs');
const path = require('path');
const credentials = require('../fixtures/credentials');
const { backupSettings, restoreSettings, SETTINGS_FILE, USERS_DIR } = require('../fixtures/instance');

const BASE_URL = process.env.TYPEMILL_BASE_URL || 'http://localhost/';

function enableRecover() {
    let yaml = fs.readFileSync(SETTINGS_FILE, 'utf8');
    const origin = new URL(BASE_URL).origin;
    if (/^recoverpw:/m.test(yaml)) {
        yaml = yaml.replace(/^recoverpw:.*$/m, 'recoverpw: true');
    } else {
        yaml += '\nrecoverpw: true\n';
    }
    if (/^fqdn:/m.test(yaml)) {
        yaml = yaml.replace(/^fqdn:.*$/m, `fqdn: ${origin}`);
    } else {
        yaml += `fqdn: ${origin}\n`;
    }
    fs.writeFileSync(SETTINGS_FILE, yaml);
}

function registeredEmail() {
    const userFile = path.join(USERS_DIR, credentials.admin.username + '.yaml');
    const yaml = fs.readFileSync(userFile, 'utf8');
    const match = yaml.match(/^email:\s*(.+)$/m);
    if (!match) {
        throw new Error(`no email found in ${userFile}`);
    }
    return match[1].trim();
}

async function postRecover(context, email, extraOptions = {}) {
    // SecurityMiddleware rejects POSTs whose Referer has no host (a relative
    // Referer is treated as cross-origin), so the Referer must be ABSOLUTE.
    const url = new URL(credentials.url('/tm/recover'), BASE_URL).href;
    return context.post(url, {
        headers: { Referer: url },
        form: { email },
        ...extraOptions,
    });
}

function extractConfirmation(html) {
    const h1 = (html.match(/<h1[^>]*>\s*([^<]+?)\s*<\/h1>/) || [])[1] || '';
    const paragraphs = [...html.matchAll(/<p[^>]*>\s*([^<]+?)\s*<\/p>/g)].map((m) => m[1]);
    return { title: h1, paragraphs };
}

test.describe('POST /tm/recover (CWE-204 enumeration regression)', () => {
    let backup;
    let email;

    test.beforeAll(() => {
        backup = backupSettings();
        enableRecover();
        email = registeredEmail();
    });

    test.afterAll(() => {
        restoreSettings(backup);
    });

    test('unregistered email returns the generic confirmation', async ({ playwright }) => {
        const context = await playwright.request.newContext({ baseURL: BASE_URL });
        try {
            const response = await postRecover(context, 'nonexistent99@fake.com');
            expect(response.status()).toBe(200);
            const body = await response.text();
            const confirmation = extractConfirmation(body);
            expect(confirmation.title).toBe('Check your inbox');
            expect(confirmation.paragraphs.join(' ')).toContain(
                'Please check the inbox of your email account for more instructions.'
            );
            expect(body).not.toContain('Dear');
        } finally {
            await context.dispose();
        }
    });

    test('registered email returns an identical confirmation without username or token', async ({ playwright }) => {
        const context = await playwright.request.newContext({ baseURL: BASE_URL });
        try {
            const unregistered = await postRecover(context, 'nonexistent99@fake.com');
            const registered = await postRecover(context, email);
            expect(registered.status()).toBe(200);

            const bodyUnregistered = await unregistered.text();
            const bodyRegistered = await registered.text();

            // The core regression assertion: no observable difference.
            expect(extractConfirmation(bodyRegistered)).toEqual(extractConfirmation(bodyUnregistered));

            // Defence-in-depth: no personalized greeting, no reset link/token,
            // no internal mail error in the registered-email response.
            expect(bodyRegistered).not.toContain('Dear');
            expect(bodyRegistered).not.toContain('recovertoken');
            expect(bodyRegistered).not.toMatch(/we could not send the email/i);
        } finally {
            await context.dispose();
        }
    });

    test('invalid email still redirects back to the recover form', async ({ playwright }) => {
        const context = await playwright.request.newContext({ baseURL: BASE_URL });
        try {
            // maxRedirects: 0 — the 302 itself is the expected contract, do not follow it.
            const response = await postRecover(context, 'not-an-email', { maxRedirects: 0 });
            expect(response.status()).toBe(302);
            expect(response.headers()['location'] || '').toContain('/tm/recover');
        } finally {
            await context.dispose();
        }
    });
});
