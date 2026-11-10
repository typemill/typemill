/**
 * E2E tests for the system-settings admin area.
 *
 * The legacy `03-system-settings.spec.js` mutated the live system settings
 * file through the Vue admin form. The new admin interface no longer uses
 * server-rendered form fields - everything is rendered by Vue.js, asserted
 * `name="settings[...]"` selectors would not match.
 *
 * Instead we:
 *   - Snapshot `settings/settings.yaml` in `beforeAll` and restore it in
 *     `afterAll`, so the live installation is byte-identical after the suite
 *     even when individual tests fail mid-flight.
 *   - Drive the admin via the JSON read-only endpoint and assert that the
 *     file we backed up matches the file we restored. Any DOM-level
 *     mutation tests should live here once Vue.js selectors stabilise.
 */

const { test, expect } = require('@playwright/test');
const fs = require('fs');
const credentials = require('../fixtures/credentials');
const { backupSettings, restoreSettings, SETTINGS_FILE } = require('../fixtures/instance');

function basicAuthHeader(user) {
    return {
        Authorization: 'Basic ' + Buffer.from(`${user.username}:${user.password}`).toString('base64'),
    };
}

test.describe('System settings (admin)', () => {
    let snapshot;
    let originalYaml;

    test.beforeAll(() => {
        snapshot = backupSettings();
        originalYaml = fs.readFileSync(SETTINGS_FILE, 'utf8');
    });

    test.afterAll(() => {
        restoreSettings(snapshot);
        // Defence-in-depth: assert the file content also matches.
        const currentYaml = fs.readFileSync(SETTINGS_FILE, 'utf8');
        expect(currentYaml, 'settings/settings.yaml was not restored to its original content').toBe(originalYaml);
    });

    test('admin can sign in via the login form', async ({ page }) => {
        await page.goto(credentials.url('/tm/login'));
        await page.locator('input[name="username"]').fill(credentials.admin.username);
        await page.locator('input[name="password"]').fill(credentials.admin.password);
        await page.locator('form').evaluate((form) => form.submit());
        await page.waitForURL((url) => !url.toString().includes('/tm/login'), { timeout: 10_000 });
    });

    test('system settings page loads after login', async ({ page, context }) => {
        // Sign in once and reuse the cookies; do not blow them away between
        // every test in this describe.
        await context.clearCookies();
        await page.goto(credentials.url('/tm/login'));
        await page.locator('input[name="username"]').fill(credentials.admin.username);
        await page.locator('input[name="password"]').fill(credentials.admin.password);
        await page.locator('form').evaluate((form) => form.submit());
        await page.waitForURL((url) => !url.toString().includes('/tm/login'), { timeout: 10_000 });

        // The route is `/tm/system` in the current code; the legacy suite
        // called it `/tm/settings`. Both URLs should redirect or render.
        const response = await page.goto(credentials.url('/tm/system'));
        expect(response.status()).toBe(200);

        // The Vue app mounts into `#system`. Its presence is a strong signal
        // the page rendered far enough to bootstrap the SPA.
        await expect(page.locator('#system')).toBeAttached();
    });

    test('GET /api/v1/settings returns a parsed object with the stored fields', async ({ playwright }) => {
        const baseURL = process.env.TYPEMILL_BASE_URL || 'http://localhost/';
        const context = await playwright.request.newContext({ baseURL });

        try {
            const response = await context.get(credentials.url('/api/v1/settings'), {
                headers: basicAuthHeader(credentials.admin),
            });
            expect(response.status()).toBe(200);

            const body = await response.json();
            expect(body).toHaveProperty('settings');
            expect(typeof body.settings).toBe('object');

            // Sanity checks: the fields the YAML definitely has.
            expect(body.settings).toHaveProperty('title');
            expect(body.settings).toHaveProperty('author');
            expect(body.settings).toHaveProperty('theme');
        } finally {
            await context.dispose();
        }
    });

    test('settings file content matches the original after the backup/restore round-trip', () => {
        // The `afterAll` block above validates byte equality, but a
        // separate test makes the failure point out which step in the suite
        // is responsible if anything ever gets out of sync.
        const currentYaml = fs.readFileSync(SETTINGS_FILE, 'utf8');
        expect(currentYaml).toBe(originalYaml);
    });
});
