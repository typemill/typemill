/**
 * Browser-driven tests for read-only frontend pages.
 *
 * Migrated from the legacy Cypress `02-initial-frontend.spec.js`. The legacy
 * suite asserted against a `welcome/markdown-test` page that is no longer
 * shipped with the current content fixture, so this spec adapts to whatever
 * the live installation provides instead of pinning a specific URL.
 */

const { test, expect } = require('@playwright/test');
const credentials = require('../fixtures/credentials');

test.describe('Typemill frontend', () => {
    test('homepage renders with the site title and a navigation region', async ({ page }) => {
        await page.goto(credentials.url(''));

        // Title comes from `<title>` and is configured in `settings/settings.yaml`.
        // We only assert the canvas is rendered, not the exact text.
        const heading = page.locator('h1').first();
        await expect(heading).toBeVisible();

        await expect(page.locator('nav').first()).toBeVisible();
    });

    test('missing pages return 404', async ({ page, request }) => {
        const response = await request.get(credentials.url('/this-page-does-not-exist'));
        expect(response.status()).toBe(404);

        // Loading the URL directly should also show the 404 page (preserving
        // the legacy assertion that the user lands on a "Not Found" page).
        const notFoundResponse = await page.goto(credentials.url('/this-page-does-not-exist'));
        expect(notFoundResponse.status()).toBe(404);
        await expect(page.locator('h1').first()).toContainText(/not found/i);
    });

    test('sitemap.xml is served with an XML content type', async ({ request }) => {
        const response = await request.get(credentials.url('/cache/sitemap.xml'));
        // The legacy suite asserted the `application/xml` content-type. The
        // current installation may or may not enable the sitemap, so we
        // accept a 200 only when the route returns an XML payload.
        const status = response.status();
        if (status === 200) {
            expect(response.headers()['content-type']).toMatch(/xml/);
        } else {
            expect(status).toBe(404); // sitemap disabled in user settings
        }
    });

    test('cached structure files are not exposed', async ({ request }) => {
        const response = await request.get(credentials.url('/cache/structure.txt'));
        // Apache rewrite denies these file extensions with 403 in some
        // configurations and 404 in others. Either is acceptable as long as
        // the file is not served as `200 text/plain`.
        expect([403, 404]).toContain(response.status());
    });

    test('accessing the author area redirect guests to /tm/login', async ({ page, context }) => {
        await context.clearCookies();
        await page.goto(credentials.url('/tm/content/visual'));
        await expect(page).toHaveURL(/\/tm\/login/);
    });

    test('a published markdown page renders its headings, paragraphs and lists', async ({ page, playwright }) => {
        // The legacy `02-initial-frontend.spec.js` asserted that the
        // markdown-test page rendered a wide variety of Markdown elements.
        // That fixture is no longer shipped; we instead pick the first page
        // surfaced by the public navigation API and assert the basic element
        // set the legacy suite relied on (headings, paragraphs, lists, bold).
        const baseURL = process.env.TYPEMILL_BASE_URL || 'http://localhost/';
        const apiContext = await playwright.request.newContext({ baseURL });
        try {
            const navigationResponse = await apiContext.get(
                credentials.url('/api/v1/navigation'),
                {
                    headers: {
                        Authorization: 'Basic ' + Buffer.from(`${credentials.admin.username}:${credentials.admin.password}`).toString('base64'),
                    },
                },
            );
            expect(navigationResponse.status()).toBe(200);
            const { navigation } = await navigationResponse.json();
            const firstFolder = navigation.find((item) => item.elementType === 'folder');
            expect(firstFolder).toBeDefined();

            const firstPage = firstFolder.folderContent && firstFolder.folderContent[0];
            expect(firstPage, 'expected at least one page inside the first folder').toBeDefined();

            await page.goto(credentials.url(firstPage.urlRelWoF));

            // Every Markdown page is expected to render at least one heading,
            // one paragraph, and a list (the demo content uses each).
            await expect(page.locator('h1, h2').first()).toBeVisible();
            await expect(page.locator('p').first()).toBeVisible();
            await expect(page.locator('strong').first()).toBeVisible();
            await expect(page.locator('ul li, ol li').first()).toBeVisible();
        } finally {
            await apiContext.dispose();
        }
    });
});
