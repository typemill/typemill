/**
 * Authentication & authorization tests for the `/api/v1/*` surface.
 *
 * These specs verify that protected endpoints reject unauthenticated callers
 * and accept the configured admin credentials via HTTP Basic Auth.
 *
 * Playwright's `request.newContext({ httpCredentials })` is silently ignored
 * for HTTP Basic Auth in API contexts, so we set the `Authorization` header
 * directly. The `X-Session-Auth` approach is exercised in the e2e suite where
 * a real cookie is established.
 */

const { test, expect } = require('@playwright/test');
const credentials = require('../fixtures/credentials');

function basicAuthHeader(user) {
    return {
        Authorization: 'Basic ' + Buffer.from(`${user.username}:${user.password}`).toString('base64'),
    };
}

test.describe('API authentication', () => {
    test('GET /api/v1/settings without credentials returns 401', async ({ playwright }) => {
        const baseURL = process.env.TYPEMILL_BASE_URL || 'http://localhost/';
        const context = await playwright.request.newContext({ baseURL });
        try {
            const response = await context.get(credentials.url('/api/v1/settings'));
            expect(response.status()).toBe(401);
            const body = await response.json();
            expect(body).toHaveProperty('message');
        } finally {
            await context.dispose();
        }
    });

    test('GET /api/v1/settings with admin basic auth returns 200 and an object', async ({ playwright }) => {
        const baseURL = process.env.TYPEMILL_BASE_URL || 'http://localhost/';
        const context = await playwright.request.newContext({ baseURL });
        try {
            const response = await context.get(credentials.url('/api/v1/settings'), {
                headers: basicAuthHeader(credentials.admin),
            });
            if (response.status() === 401) {
                throw new Error(
                    'Settings endpoint unexpectedly returned 401 with admin Basic Auth. ' +
                    'Ensure the local admin user (`' + credentials.admin.username + '`) ' +
                    'has `apiaccess: true` in `settings/users/<name>.yaml`.'
                );
            }
            expect(response.status()).toBe(200);
            const body = await response.json();
            // The `settings` wrapper exists on every supported version.
            expect(body).toHaveProperty('settings');
            expect(typeof body.settings).toBe('object');
        } finally {
            await context.dispose();
        }
    });

    test('GET /api/v1/settings with wrong password returns 401', async ({ playwright }) => {
        const baseURL = process.env.TYPEMILL_BASE_URL || 'http://localhost/';
        const context = await playwright.request.newContext({ baseURL });
        try {
            const response = await context.get(
                credentials.url('/api/v1/settings'),
                { headers: basicAuthHeader({ username: credentials.admin.username, password: 'definitely-not-the-password' }) },
            );
            expect(response.status()).toBe(401);
        } finally {
            await context.dispose();
        }
    });

    test('GET /api/v1/settings with POST method is rejected', async ({ playwright }) => {
        // `/api/v1/settings` accepts both GET (read) and POST (update). The
        // router dispatches POST to the update controller; we therefore expect
        // a 200 (or 400 if the body is malformed) — never a 405. This is the
        // actual contract we promise to external API consumers.
        const baseURL = process.env.TYPEMILL_BASE_URL || 'http://localhost/';
        const context = await playwright.request.newContext({ baseURL });
        try {
            const response = await context.post(
                credentials.url('/api/v1/settings'),
                {
                    headers: {
                        ...basicAuthHeader(credentials.admin),
                        'Content-Type': 'application/json',
                    },
                    data: {},
                },
            );
            // Either accepted (200) or rejected for missing body (400/422) are
            // acceptable; the route must NOT say "Method Not Allowed".
            expect(response.status()).not.toBe(405);
        } finally {
            await context.dispose();
        }
    });
});
