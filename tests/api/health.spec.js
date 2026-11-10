/**
 * Smoke tests that exercise the public API surface of a running Typemill
 * instance.
 *
 * The `public` ACL on these endpoints only loosens *authorization*, not
 * authentication - `ApiAuthentication` still requires HTTP Basic Auth or a
 * session. We therefore send credentials so the requests actually reach the
 * controller.
 */

const { test, expect } = require('@playwright/test');
const credentials = require('../fixtures/credentials');

function basicAuthHeader(user) {
    return {
        Authorization: 'Basic ' + Buffer.from(`${user.username}:${user.password}`).toString('base64'),
    };
}

test.describe('Public API', () => {
    test('GET /api/v1/navigation returns a 200 JSON payload', async ({ playwright }) => {
        const baseURL = process.env.TYPEMILL_BASE_URL || 'http://localhost/';
        const context = await playwright.request.newContext({ baseURL });
        try {
            const response = await context.get(
                credentials.url('/api/v1/navigation'),
                { headers: basicAuthHeader(credentials.admin) },
            );
            expect(response.status()).toBe(200);
            expect(response.headers()['content-type']).toContain('application/json');

            const body = await response.json();
            // The controller returns `{ "navigation": [...] }` for live navigation.
            expect(body).toHaveProperty('navigation');
            expect(Array.isArray(body.navigation)).toBe(true);
        } finally {
            await context.dispose();
        }
    });

    test('GET /api/v1/navigation includes at least one content folder', async ({ playwright }) => {
        const baseURL = process.env.TYPEMILL_BASE_URL || 'http://localhost/';
        const context = await playwright.request.newContext({ baseURL });
        try {
            const response = await context.get(
                credentials.url('/api/v1/navigation'),
                { headers: basicAuthHeader(credentials.admin) },
            );
            expect(response.status()).toBe(200);

            const body = await response.json();
            const navigation = body.navigation;

            // The exact slug for the homepage folder differs between installations
            // ("getting started", "welcome", "docs", ...); only the wrapper shape
            // and the existence of a folder element is stable.
            const folder = navigation.find((item) => item.elementType === 'folder');
            expect(folder, 'expected at least one folder in the live navigation').toBeDefined();
            expect(folder).toHaveProperty('urlRelWoF');
            expect(folder.urlRelWoF.startsWith('/')).toBe(true);
        } finally {
            await context.dispose();
        }
    });

    test('GET /api/v1/article/meta?url=/ returns metadata for the index page', async ({ playwright }) => {
        const baseURL = process.env.TYPEMILL_BASE_URL || 'http://localhost/';
        const context = await playwright.request.newContext({ baseURL });
        try {
            const response = await context.get(
                credentials.url('/api/v1/article/meta?url=/'),
                { headers: basicAuthHeader(credentials.admin) },
            );
            expect(response.status()).toBe(200);

            const body = await response.json();
            // The endpoint is shaped like `{ meta: {...} }`. Detail shape will
            // drift between versions, so just check the wrapper.
            expect(body).toHaveProperty('meta');
        } finally {
            await context.dispose();
        }
    });
});
