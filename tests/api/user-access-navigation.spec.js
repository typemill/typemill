/**
 * API tests for user access on `GET /api/v1/navigation`
 * (tasks/09-planned/03-user-access-core-api.md, findings C-01 and C-07).
 *
 * The public navigation endpoint must not leak the URLs of role/user
 * restricted pages to low-privilege API consumers, and it must respect the
 * `folderaccess` scope of the calling user - regardless of the
 * `hiderestrictedpageslive` toggle (the fixture deliberately leaves that
 * toggle off, which proves the "always filter" behaviour).
 *
 * Users with `content:read` (editor and above) see restricted entries in the
 * navigation whenever the restriction flags are inactive (this fixture leaves
 * `pageaccess` off). When `pageaccess` + `hiderestrictedpageslive` are on,
 * they are filtered too — covered by page-restriction-bypass.spec.js
 * (tasks/10-version-2-29-2/02, CWE-863 fix).
 *
 * Test users (all password `password`, `apiaccess: true` so HTTP Basic auth
 * works on the API):
 *   - `apitest`     → member role, no content:read  → must NOT see restricted entries
 *   - `editor`      → content:read via inheritance   → must see everything
 *   - `trendschau`  → administrator                  → must see everything
 */

const { test, expect } = require('@playwright/test');
const credentials = require('../fixtures/credentials');
const fixture = require('../fixtures/navigationAccessFixture');

const FOLDER_URL = fixture.FOLDER_URL;
const SECRET_URL = `${FOLDER_URL}/${fixture.SECRET_PAGE.file}`;

// existing live content with a role restriction (content/01-publish-status/index.yaml: allowedrole editor)
const EXISTING_RESTRICTED_FOLDER = 'publish-status';

const member = { username: 'apitest', password: 'password' };
const editor = { username: 'editor', password: 'password' };

async function getNavigation(playwright, user) {
    const baseURL = process.env.TYPEMILL_BASE_URL || 'http://localhost/';
    const context = await playwright.request.newContext({ baseURL });
    try {
        const response = await context.get(credentials.url('/api/v1/navigation'), {
            headers: fixture.basicAuthHeader(user),
        });
        const raw = await response.text();
        let body = null;
        try { body = JSON.parse(raw); } catch (e) { /* non-JSON error envelope */ }
        return { status: response.status(), body, raw };
    } finally {
        await context.dispose();
    }
}

function topLevelUrls(body) {
    const navi = body && body.navigation;
    if (!navi) return [];
    const items = Array.isArray(navi) ? navi : Object.values(navi);
    return items.map((item) => item.urlRelWoF);
}

test.describe('user access on /api/v1/navigation (C-01, C-07)', () => {
    let handle;

    test.beforeAll(async ({ playwright }) => {
        handle = await fixture.setup(playwright);
    });

    test.afterAll(async ({ playwright }) => {
        await fixture.teardown(handle, playwright);
    });

    test('member role does not see restricted folders or pages in the navigation (C-01)', async ({ playwright }) => {
        const { status, raw } = await getNavigation(playwright, member);
        expect(status).toBe(200);
        expect(raw, 'fixture folder URL must not leak to a member').not.toContain(fixture.FOLDER_SLUG);
        expect(raw, 'fixture secret page URL must not leak to a member').not.toContain(fixture.SECRET_PAGE.file);
        expect(raw, 'existing role-restricted folder must not leak to a member').not.toContain(EXISTING_RESTRICTED_FOLDER);
    });

    test('user with content:read (editor) still sees restricted entries in the navigation', async ({ playwright }) => {
        const { status, raw } = await getNavigation(playwright, editor);
        expect(status).toBe(200);
        expect(raw, 'editor has content:read and must see the restricted fixture folder').toContain(fixture.FOLDER_SLUG);
        expect(raw).toContain(fixture.SECRET_PAGE.file);
        expect(raw).toContain(EXISTING_RESTRICTED_FOLDER);
    });

    test('administrator sees restricted entries in the navigation', async ({ playwright }) => {
        const { status, raw } = await getNavigation(playwright, credentials.admin);
        expect(status).toBe(200);
        expect(raw).toContain(fixture.FOLDER_SLUG);
    });

    test('folderaccess restricts the live navigation to the allowed folders (C-07)', async ({ playwright }) => {
        // folderaccess uses URL segments without numeric prefix ('news' = content/02-news)
        fixture.setFolderAccess(member.username, 'news');
        try {
            const { status, body } = await getNavigation(playwright, member);
            expect(status).toBe(200);
            expect(topLevelUrls(body)).toEqual(['/news']);
        } finally {
            fixture.setFolderAccess(member.username, null);
        }
    });

    test('restricted page content is still blocked for a member (regression guard)', async ({ playwright }) => {
        const baseURL = process.env.TYPEMILL_BASE_URL || 'http://localhost/';
        const context = await playwright.request.newContext({ baseURL });
        try {
            const response = await context.get(credentials.url('/api/v1/article/content'), {
                headers: fixture.basicAuthHeader(member),
                params: { url: SECRET_URL },
            });
            expect(response.status()).toBe(403);
            const body = await response.json();
            expect(body, 'expected an error envelope, not a content payload').not.toHaveProperty('content');
        } finally {
            await context.dispose();
        }
    });

    test('navigation without credentials returns 401', async ({ playwright }) => {
        const baseURL = process.env.TYPEMILL_BASE_URL || 'http://localhost/';
        const context = await playwright.request.newContext({ baseURL });
        try {
            const response = await context.get(credentials.url('/api/v1/navigation'));
            expect(response.status()).toBe(401);
        } finally {
            await context.dispose();
        }
    });
});
