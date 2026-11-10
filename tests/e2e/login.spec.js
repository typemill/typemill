/**
 * Browser-driven tests for the Typemill login flow.
 *
 * Migrated from `cypress/integration/99-login.spec.js`. The line 64 bug
 * (`passwordhave.value` instead of `password:have.value`) that was blocking
 * the legacy suite is fixed here.
 *
 * Each test starts from a clean cookie jar so tests cannot leak authentication
 * state into each other.
 */

const { test, expect } = require('@playwright/test');
const credentials = require('../fixtures/credentials');

test.describe('Typemill login', () => {
    test.beforeEach(async ({ context }) => {
        await context.clearCookies();
    });

    test('redirects to /tm/login when visiting a protected dashboard route', async ({ page }) => {
        // `/tm/content/visual` is the default author-area entry point. It is
        // gated by `WebRedirectIfUnauthenticated` and must bounce guests back
        // to `/tm/login` with the destination preserved.
        await page.goto(credentials.url('/tm/content/visual'));

        await expect(page).toHaveURL(/\/tm\/login(\?|$)/);
    });

    test('logs in with valid credentials and lands on the dashboard', async ({ page }) => {
        await page.goto(credentials.url('/tm/login'));
        await expect(page).toHaveURL(/\/tm\/login(\?|$)/);

        await page.locator('input[name="username"]').fill(credentials.admin.username);
        await page.locator('input[name="password"]').fill(credentials.admin.password);

        // Required attributes hint at the server-side validators and let us
        // assert that the form is the production form and not a degraded page.
        await expect(page.locator('input[name="username"]')).toHaveAttribute('required', '');
        await expect(page.locator('input[name="password"]')).toHaveAttribute('required', '');

        // Drive the form via real submit() so the browser sends a Referer
        // header that SecurityMiddleware requires.
        await page.locator('form').evaluate((form) => form.submit());

        // Successful login redirects away from /tm/login (typically to
        // /tm/content/visual for admin-style users). Wait until the URL is
        // off the login route rather than brittle-locking onto a destination.
        await page.waitForURL((url) => !url.toString().includes('/tm/login'), { timeout: 10_000 });

        const cookies = await page.context().cookies();
        const session = cookies.find((c) => c.name === 'typemill-session');
        expect(session, 'expected a typemill-session cookie after logging in').toBeDefined();
        expect(session.httpOnly).toBe(true);
    });

    test('redirects to the dashboard when revisiting /tm/login while logged in', async ({ page }) => {
        // Sign in first via the form.
        await page.goto(credentials.url('/tm/login'));
        await page.locator('input[name="username"]').fill(credentials.admin.username);
        await page.locator('input[name="password"]').fill(credentials.admin.password);
        await page.locator('form').evaluate((form) => form.submit());
        await page.waitForURL((url) => !url.toString().includes('/tm/login'), { timeout: 10_000 });

        // Visiting /tm/login while authenticated should bounce off the login page.
        await page.goto(credentials.url('/tm/login'));
        await expect(page).not.toHaveURL(/\/tm\/login(\?|$)/);
    });

    test('invalid credentials surface a flash error and clear the password', async ({ page }) => {
        await page.goto(credentials.url('/tm/login'));

        await page.locator('input[name="username"]').fill(credentials.admin.username);
        await page.locator('input[name="password"]').fill('definitely-not-the-password');
        await page.locator('form').evaluate((form) => form.submit());

        // The flash message is rendered on the same page (a redirect-with-flash).
        await expect(page.locator('#flash-message')).toContainText(/wrong|invalid|try again/i);

        // The form should clear the password on failure so it isn't echoed
        // back to anyone shoulder-surfing. The fixed selector from the legacy
        // test is the same here; only the typo was the cause of the old bug.
        await expect(page.locator('input[name="password"]')).toHaveValue('');
    });

    test('logout from a logged-in session returns to /tm/login', async ({ page }) => {
        // Sign in first.
        await page.goto(credentials.url('/tm/login'));
        await page.locator('input[name="username"]').fill(credentials.admin.username);
        await page.locator('input[name="password"]').fill(credentials.admin.password);
        await page.locator('form').evaluate((form) => form.submit());
        await page.waitForURL((url) => !url.toString().includes('/tm/login'), { timeout: 10_000 });

        // The legacy suite used a click on a "Logout" link; that link is in
        // the author sidebar. Hit the route directly instead to avoid coupling
        // to the menu-order of the active theme.
        await page.goto(credentials.url('/tm/logout'));

        await expect(page).toHaveURL(/\/tm\/login(\?|$)/);
    });
});
