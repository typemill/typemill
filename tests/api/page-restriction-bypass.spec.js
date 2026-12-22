/**
 * API tests for the page-restriction bypass on the public content API
 * (tasks/10-version-2-29-2/02-api-page-restriction-bypass.md, CWE-863).
 *
 * `Controller::publicApiIsAllowed()` used to return "allowed" on the general
 * `content:read` permission before the page-level restriction checks ran, so
 * author/editor/manager could read any `allowedrole`/`alloweduser` restricted
 * page in full via the public API while the website showed them a 404.
 *
 * With `pageaccess` enabled, all four public article endpoints must now
 * enforce the page restrictions for every role (administrator excepted, as on
 * the frontend), and the live navigation must not enumerate restricted URLs.
 *
 * Test users (password `password`; `apiaccess: true` so HTTP Basic works):
 *   - `editor`      → content:read via inheritance → was able to bypass
 *   - `manager`     → allowedrole of the restricted fixture page → 200
 *   - `apitest`     → member, no content:read → 403 (control)
 *   - `trendschau`  → administrator → 200 (control)
 *   - `author`      → no apiaccess → session auth (X-Session-Auth), the
 *                     exact PoC user from the report
 */

const { test, expect } = require('@playwright/test');
const credentials = require('../fixtures/credentials');
const fixture = require('../fixtures/pageRestrictionBypassFixture');

const RESTRICTED_URL = '/' + fixture.RESTRICTED_PAGE.file;
const USERONLY_URL = '/' + fixture.USERONLY_PAGE.file;
const OPEN_URL = '/' + fixture.OPEN_PAGE.file;
const CHILD_URL = `${fixture.FOLDER_URL}/${fixture.CHILD_PAGE.file}`;

const editor = { username: 'editor', password: 'password' };
const manager = { username: 'manager', password: 'password' };
const member = { username: 'apitest', password: 'password' };
const author = { username: 'author', password: 'password' };

async function apiGet(playwright, user, path, params, extraHeaders = {}) {
    const baseURL = process.env.TYPEMILL_BASE_URL || 'http://localhost/';
    const context = await playwright.request.newContext({ baseURL });
    try {
        const headers = user ? { ...fixture.basicAuthHeader(user) } : {};
        const response = await context.get(credentials.url(path), {
            headers: { ...headers, ...extraHeaders },
            params,
        });
        let body = null;
        const raw = await response.text();
        try { body = JSON.parse(raw); } catch (e) { /* non-JSON error envelope */ }
        return { status: response.status(), body, raw };
    } finally {
        await context.dispose();
    }
}

/**
 * Log in through the web login form (works for users without `apiaccess`)
 * and return a request context carrying the session cookie. API calls on it
 * still need the `X-Session-Auth` header.
 */
async function sessionContext(playwright, user) {
    const baseURL = process.env.TYPEMILL_BASE_URL || 'http://localhost/';
    const loginUrl = credentials.url('/tm/login');
    const context = await playwright.request.newContext({ baseURL });
    const response = await context.post(new URL(loginUrl, baseURL).toString(), {
        headers: { Referer: new URL(loginUrl, baseURL).toString() },
        form: { username: user.username, password: user.password },
    });
    if (new URL(response.url()).pathname.includes('/tm/login')) {
        await context.dispose();
        throw new Error(`session login failed for ${user.username}`);
    }
    return context;
}

async function sessionGet(context, path, params) {
    const response = await context.get(credentials.url(path), {
        headers: { 'X-Session-Auth': 'true', Accept: 'application/json' },
        params,
    });
    let body = null;
    const raw = await response.text();
    try { body = JSON.parse(raw); } catch (e) { /* non-JSON error envelope */ }
    return { status: response.status(), body, raw };
}

function flatContent(body) {
    if (!body || !Array.isArray(body.content)) return '';
    return body.content.map((block) => block.markdown || '').join('\n');
}

test.describe('API page-restriction bypass (CWE-863)', () => {
    let handle;

    test.beforeAll(async ({ playwright }) => {
        handle = await fixture.setup(playwright);
    });

    test.afterAll(async ({ playwright }) => {
        await fixture.teardown(handle, playwright);
    });

    test('editor (content:read) gets 403 on /article/content for a allowedrole:manager page', async ({ playwright }) => {
        const { status, body } = await apiGet(playwright, editor, '/api/v1/article/content', { url: RESTRICTED_URL });
        expect(status).toBe(403);
        expect(body, 'expected an error envelope, not a content payload').not.toHaveProperty('content');
        expect(body).toHaveProperty('message');
    });

    test('editor gets 403 on /article/meta for the restricted page', async ({ playwright }) => {
        const { status, body } = await apiGet(playwright, editor, '/api/v1/article/meta', { url: RESTRICTED_URL });
        expect(status).toBe(403);
        expect(body).not.toHaveProperty('meta');
    });

    test('editor gets 403 on /article/item for the restricted page', async ({ playwright }) => {
        const { status, body } = await apiGet(playwright, editor, '/api/v1/article/item', { url: RESTRICTED_URL });
        expect(status).toBe(403);
        expect(body).not.toHaveProperty('item');
    });

    test('/article/items: administrator gets the restricted slug, editor gets none (404)', async ({ playwright }) => {
        const forAdmin = await apiGet(playwright, credentials.admin, '/api/v1/article/items', { slug: fixture.RESTRICTED_PAGE.file });
        expect(forAdmin.status).toBe(200);
        expect(forAdmin.body).toHaveProperty('items');
        expect(forAdmin.body.items.length).toBeGreaterThan(0);

        const forEditor = await apiGet(playwright, editor, '/api/v1/article/items', { slug: fixture.RESTRICTED_PAGE.file });
        expect(forEditor.status).toBe(404);
    });

    test('editor gets 403 on /article/content?draft=true for the restricted page', async ({ playwright }) => {
        const { status, body } = await apiGet(playwright, editor, '/api/v1/article/content', { url: RESTRICTED_URL, draft: 'true' });
        expect(status).toBe(403);
        expect(body).not.toHaveProperty('content');
    });

    test('author via session auth (PoC user, no apiaccess) gets 403 on /article/content', async ({ playwright }) => {
        const context = await sessionContext(playwright, author);
        try {
            const { status, body } = await sessionGet(context, '/api/v1/article/content', { url: RESTRICTED_URL });
            expect(status).toBe(403);
            expect(body).not.toHaveProperty('content');
        } finally {
            await context.dispose();
        }
    });

    test('manager (allowedrole) still gets the full content incl. the block below the content break', async ({ playwright }) => {
        const { status, body } = await apiGet(playwright, manager, '/api/v1/article/content', { url: RESTRICTED_URL });
        expect(status).toBe(200);
        expect(flatContent(body)).toContain(fixture.SECRET_MARKER);
    });

    test('administrator still gets the full content', async ({ playwright }) => {
        const { status, body } = await apiGet(playwright, credentials.admin, '/api/v1/article/content', { url: RESTRICTED_URL });
        expect(status).toBe(200);
        expect(flatContent(body)).toContain(fixture.SECRET_MARKER);
    });

    test('member (no content:read) gets 403 and anonymous gets 401 (unchanged controls)', async ({ playwright }) => {
        const denied = await apiGet(playwright, member, '/api/v1/article/content', { url: RESTRICTED_URL });
        expect(denied.status).toBe(403);
        expect(denied.body).not.toHaveProperty('content');

        const anonymous = await apiGet(playwright, null, '/api/v1/article/content', { url: RESTRICTED_URL });
        expect(anonymous.status).toBe(401);
    });

    test('alloweduser page: listed user (editor) gets 200, unlisted content:read role (manager) gets 403', async ({ playwright }) => {
        const allowed = await apiGet(playwright, editor, '/api/v1/article/content', { url: USERONLY_URL });
        expect(allowed.status).toBe(200);
        expect(allowed.body).toHaveProperty('content');

        const denied = await apiGet(playwright, manager, '/api/v1/article/content', { url: USERONLY_URL });
        expect(denied.status).toBe(403);
        expect(denied.body).not.toHaveProperty('content');
    });

    test('unrestricted page stays readable for editor when pageaccess is on (no false positives)', async ({ playwright }) => {
        const { status, body } = await apiGet(playwright, editor, '/api/v1/article/content', { url: OPEN_URL });
        expect(status).toBe(200);
        expect(flatContent(body)).toContain('Unrestricted fixture page');
    });

    test('page inside a manager-restricted folder: editor gets 403 (breadcrumb), manager gets 200', async ({ playwright }) => {
        const denied = await apiGet(playwright, editor, '/api/v1/article/content', { url: CHILD_URL });
        expect(denied.status).toBe(403);
        expect(denied.body).not.toHaveProperty('content');

        const allowed = await apiGet(playwright, manager, '/api/v1/article/content', { url: CHILD_URL });
        expect(allowed.status).toBe(200);
        expect(flatContent(allowed.body)).toContain('Child page with no own restriction');
    });

    test('live navigation does not enumerate restricted URLs for content:read roles, but does for administrator', async ({ playwright }) => {
        const forEditor = await apiGet(playwright, editor, '/api/v1/navigation', {});
        expect(forEditor.status).toBe(200);
        expect(forEditor.raw, 'restricted page URL must not leak to an editor').not.toContain(fixture.RESTRICTED_PAGE.file);
        expect(forEditor.raw, 'restricted folder URL must not leak to an editor').not.toContain(fixture.FOLDER_SLUG);
        expect(forEditor.raw, 'alloweduser page stays visible for the listed user').toContain(fixture.USERONLY_PAGE.file);

        const forAdmin = await apiGet(playwright, credentials.admin, '/api/v1/navigation', {});
        expect(forAdmin.status).toBe(200);
        expect(forAdmin.raw).toContain(fixture.RESTRICTED_PAGE.file);
        expect(forAdmin.raw).toContain(fixture.FOLDER_SLUG);
    });

    test('with pageaccess disabled, editor can read the page again (feature off = old behavior)', async ({ playwright }) => {
        fixture.setFlags({ pageaccess: false, hiderestrictedpageslive: true });
        await fixture.clearNavigation(playwright);
        try {
            const { status, body } = await apiGet(playwright, editor, '/api/v1/article/content', { url: RESTRICTED_URL });
            expect(status).toBe(200);
            expect(flatContent(body)).toContain(fixture.SECRET_MARKER);
        } finally {
            fixture.setFlags({ pageaccess: true, hiderestrictedpageslive: true });
            await fixture.clearNavigation(playwright);
        }
    });
});
