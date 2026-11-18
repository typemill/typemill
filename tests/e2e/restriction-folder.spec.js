/**
 * E2E tests for folder restrictions (frontend).
 *
 * With `pageaccess` + `hiderestrictedpageslive` enabled, restricted content
 * must look non-existent to visitors who do not satisfy it:
 *
 *   1. The restricted folder (incl. its whole subtree) is absent from the
 *      live navigation.
 *   2. A direct visit to the restricted folder, to any page inside it, or
 *      to a page with its own restriction returns a 404.
 *   3. Restrictions are cumulative along the path: a visitor must satisfy
 *      the folder restriction AND the page restriction.
 *   4. Hidden pages are NOT affected: a direct visit to a hidden page keeps
 *      returning 200 (hidden means "unlisted", not "forbidden").
 *
 * The live installation is mutated by the shared fixture
 * (`tests/fixtures/restrictionFixture.js`) and restored in `afterAll`. The
 * fixture folder slug is fixed (`restriction-test`) so concurrent or
 * repeated test runs are deterministic.
 */

const { test, expect } = require('@playwright/test');
const credentials = require('../fixtures/credentials');
const fixture = require('../fixtures/restrictionFixture');

// The actual role needed to satisfy a restriction is rarely the same as
// the role(s) the test uses to deny access. Sign in as a specific user
// via the in-browser login form so each test can choose the role that
// actually exercises the path under test.
async function signInAs(page, username, password) {
    await page.context().clearCookies();
    await page.goto(credentials.url('/tm/login'));
    await page.locator('input[name="username"]').fill(username);
    await page.locator('input[name="password"]').fill(password);
    await page.locator('form').evaluate((form) => form.submit());
    await page.waitForURL((url) => !url.toString().includes('/tm/login'), { timeout: 10_000 });
}

const FOLDER_URL = fixture.FOLDER_URL;
const PLAIN_URL = `${FOLDER_URL}/${fixture.PLAIN_PAGE.file}`;
const RESTRICTED_URL = `${FOLDER_URL}/${fixture.RESTRICTED_PAGE.file}`;

// Unique markers from the fixture page bodies that blocked visitors must
// NOT see and satisfied visitors MUST see.
const PLAIN_BODY_MARKER = 'inside a restricted folder';
const RESTRICTED_BODY_MARKER = 'own administrator restriction';

test.describe('Folder restrictions (frontend)', () => {
    let handle;

    test.beforeAll(async ({ playwright }) => {
        handle = await fixture.setup(playwright);
    });

    test.afterAll(async ({ playwright }) => {
        await fixture.teardown(handle, playwright);
    });

    test('anonymous GET on the restricted folder returns 404', async ({ page }) => {
        const response = await page.goto(credentials.url(FOLDER_URL));
        expect(response.status()).toBe(404);
    });

    test('anonymous GET on a page inside a restricted folder returns 404', async ({ page }) => {
        const response = await page.goto(credentials.url(PLAIN_URL));
        expect(response.status()).toBe(404);

        const body = await page.locator('body').innerText();
        expect(body, 'anonymous must NOT see the plain page body').not.toContain(PLAIN_BODY_MARKER);
    });

    test('anonymous GET on the restricted sub-page returns 404', async ({ page }) => {
        const response = await page.goto(credentials.url(RESTRICTED_URL));
        expect(response.status()).toBe(404);

        const body = await page.locator('body').innerText();
        expect(body, 'anonymous must NOT see the restricted page body').not.toContain(RESTRICTED_BODY_MARKER);
    });

    test('anonymous home page does not surface the restricted folder in the navigation', async ({ page }) => {
        await page.goto(credentials.url(''));

        // The navigation is rendered through the live-tree builder; the
        // restricted subtree must be absent for visitors who cannot satisfy
        // the restriction. Other folders (e.g. /01-publish-status/, /02-news/)
        // remain visible, so we only assert that the restricted folder is
        // stripped.
        const navLinks = await page.locator('nav a').allInnerTexts();
        expect(
            navLinks.map((text) => text.toLowerCase()).join('|'),
            'expected restricted folder to be absent from the navigation'
        ).not.toContain('restriction test');
    });

    test('hidden pages stay reachable for anonymous visitors (no 404)', async ({ page }) => {
        // A hidden page is unlisted in the navigation but must remain
        // reachable via direct URL. Guards against the folder-restriction
        // 404 logic accidentally catching hidden pages. Uses the fixture's
        // own hidden page at the content root so the assertion does not
        // depend on the restriction state of the live content.
        const response = await page.goto(credentials.url('/' + fixture.HIDDEN_PAGE.file));
        expect(response.status(), 'hidden page must not return 404').toBe(200);

        const body = await page.locator('body').innerText();
        expect(body, 'hidden page should render its body').toContain('must stay reachable');
    });

    test('manager satisfies the folder restriction and sees the full body', async ({ page }) => {
        // Sign in as `manager` - that role satisfies the folder restriction.
        // (The admin user `trendschau` is `role=administrator` and also
        // satisfies it, but using `manager` keeps the assertion tied to the
        // role under test rather than to a flag-all-roles override.)
        await signInAs(page, 'manager', 'password');

        const response = await page.goto(credentials.url(PLAIN_URL));
        expect(response.status()).toBe(200);

        const body = await page.locator('body').innerText();
        expect(body, 'manager should see the plain page body').toContain(PLAIN_BODY_MARKER);
    });

    test('manager gets 404 on the restricted sub-page (cumulative restriction not satisfied)', async ({ page }) => {
        // The restricted page sets `allowedrole: administrator`. The
        // `manager` role satisfies the folder restriction but NOT the
        // page's own administrator restriction - every restriction along
        // the path must be satisfied.
        await signInAs(page, 'manager', 'password');

        const response = await page.goto(credentials.url(RESTRICTED_URL));
        expect(response.status()).toBe(404);

        const body = await page.locator('body').innerText();
        expect(body, 'manager must NOT see the restricted page body').not.toContain(RESTRICTED_BODY_MARKER);
    });

    test('administrator satisfies both restrictions and sees the restricted sub-page', async ({ page }) => {
        await signInAs(page, credentials.admin.username, credentials.admin.password);

        const response = await page.goto(credentials.url(RESTRICTED_URL));
        expect(response.status()).toBe(200);

        const body = await page.locator('body').innerText();
        expect(body, 'administrator should see the restricted page body').toContain(RESTRICTED_BODY_MARKER);
    });
});
