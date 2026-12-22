/**
 * API tests for folder restrictions.
 *
 * With `pageaccess` + `hiderestrictedpageslive` enabled, the public API
 * endpoints (`/api/v1/article/content`, `/api/v1/article/meta`,
 * `/api/v1/navigation`) must treat pages inside a restricted folder as
 * restricted themselves:
 *
 *   - A page with no own restriction inside a restricted folder is blocked
 *     for visitors who do not satisfy the folder restriction.
 *   - Restrictions are cumulative along the path: a page with its own
 *     restriction inside a restricted folder must satisfy both.
 *   - The `navigation` endpoint surfaces only each item's own restriction
 *     flags (no inheritance cascade, no inheritedRestriction marker).
 *
 * Note: since the CWE-863 fix (tasks/10-version-2-29-2/02), page
 * restrictions are enforced for every role when `pageaccess` is on —
 * including roles with `content:read` (see `Controller::publicApiIsAllowed`
 * and `tests/api/page-restriction-bypass.spec.js`). The member-role `apitest`
 * user is still used here because the member role lacks `content:read`
 * (its yaml has `apiaccess: true`).
 *
 * The live installation is mutated by the shared fixture
 * (`tests/fixtures/restrictionFixture.js`) and restored in `afterAll`.
 */

const { test, expect } = require('@playwright/test');
const credentials = require('../fixtures/credentials');
const fixture = require('../fixtures/restrictionFixture');

const FOLDER_URL = fixture.FOLDER_URL;
const PLAIN_URL = `${FOLDER_URL}/${fixture.PLAIN_PAGE.file}`;
const RESTRICTED_URL = `${FOLDER_URL}/${fixture.RESTRICTED_PAGE.file}`;

const basicAuthHeader = fixture.basicAuthHeader;

function authHeaders(user) {
    return {
        ...basicAuthHeader(user),
        'X-Session-Auth': 'true',
        'Content-Type': 'application/json',
    };
}

/**
 * The navigation endpoint passes the PHP array straight to json_encode.
 * When `Navigation::removePages()` unsets items (e.g. hidden pages), the
 * keys are no longer contiguous and json_encode emits an object
 * (`{"0": ..., "1": ..., "4": ...}`) instead of an array. Normalize both
 * shapes to a plain array.
 */
function asArray(value) {
    if (Array.isArray(value)) return value;
    if (value && typeof value === 'object') return Object.values(value);
    return [];
}

test.describe('Folder restrictions (API)', () => {
    let handle;

    test.beforeAll(async ({ playwright }) => {
        handle = await fixture.setup(playwright);
    });

    test.afterAll(async ({ playwright }) => {
        await fixture.teardown(handle, playwright);
    });

    test('member-role user reading a page inside a restricted folder via /api/v1/article/content gets 403', async ({ playwright }) => {
        const baseURL = process.env.TYPEMILL_BASE_URL || 'http://localhost/';
        const context = await playwright.request.newContext({ baseURL });
        try {
            const response = await context.get(credentials.url('/api/v1/article/content'), {
                headers: basicAuthHeader({ username: 'apitest', password: 'password' }),
                params: { url: PLAIN_URL },
            });
            expect(response.status()).toBe(403);
            const body = await response.json();
            expect(body, 'expected an error envelope, not a content payload').not.toHaveProperty('content');
            expect(body).toHaveProperty('message');
        } finally {
            await context.dispose();
        }
    });

    test('member-role user reading the restricted sub-page via /api/v1/article/content gets 403', async ({ playwright }) => {
        const baseURL = process.env.TYPEMILL_BASE_URL || 'http://localhost/';
        const context = await playwright.request.newContext({ baseURL });
        try {
            const response = await context.get(credentials.url('/api/v1/article/content'), {
                headers: basicAuthHeader({ username: 'apitest', password: 'password' }),
                params: { url: RESTRICTED_URL },
            });
            expect(response.status()).toBe(403);
            const body = await response.json();
            expect(body, 'expected an error envelope, not a content payload').not.toHaveProperty('content');
        } finally {
            await context.dispose();
        }
    });

    test('member-role user reading meta for a page inside a restricted folder gets 403', async ({ playwright }) => {
        const baseURL = process.env.TYPEMILL_BASE_URL || 'http://localhost/';
        const context = await playwright.request.newContext({ baseURL });
        try {
            const response = await context.get(credentials.url('/api/v1/article/meta'), {
                headers: basicAuthHeader({ username: 'apitest', password: 'password' }),
                params: { url: PLAIN_URL },
            });
            expect(response.status()).toBe(403);
        } finally {
            await context.dispose();
        }
    });

    test('manager reading a page inside the restricted folder via content endpoint receives full content', async ({ playwright }) => {
        const baseURL = process.env.TYPEMILL_BASE_URL || 'http://localhost/';
        const context = await playwright.request.newContext({ baseURL });
        try {
            const response = await context.get(credentials.url('/api/v1/article/content'), {
                headers: basicAuthHeader({ username: 'manager', password: 'password' }),
                params: { url: PLAIN_URL },
            });
            expect(response.status()).toBe(200);
            const body = await response.json();
            expect(body).toHaveProperty('content');
            expect(Array.isArray(body.content)).toBe(true);
            const flatText = body.content.map((block) => block.markdown).join('\n');
            expect(flatText, 'manager should see the plain page body').toContain('inside a restricted folder');
        } finally {
            await context.dispose();
        }
    });

    test('/api/v1/navigation surfaces only the items own restriction flags', async ({ playwright }) => {
        const baseURL = process.env.TYPEMILL_BASE_URL || 'http://localhost/';
        const context = await playwright.request.newContext({ baseURL });
        try {
            const response = await context.get(credentials.url('/api/v1/navigation'), {
                headers: basicAuthHeader(credentials.admin),
            });
            expect(response.status()).toBe(200);
            const body = await response.json();
            const folder = asArray(body.navigation).find(
                (item) => item.elementType === 'folder' && item.urlRelWoF === FOLDER_URL
            );
            expect(folder, 'expected the restriction-test folder in the navigation').toBeDefined();
            expect(folder.allowedrole, 'folder must carry its own restriction').toBe('manager');

            const plain = asArray(folder.folderContent).find(
                (item) => item.urlRelWoF === PLAIN_URL
            );
            expect(plain, 'expected the plain sub-page in the folder').toBeDefined();
            expect(plain.allowedrole, 'plain sub-page must NOT carry the folder restriction (no cascade)').toBeFalsy();
            expect(plain.alloweduser, 'plain sub-page must NOT carry an inherited user restriction').toBeFalsy();

            const restricted = asArray(folder.folderContent).find(
                (item) => item.urlRelWoF === RESTRICTED_URL
            );
            expect(restricted, 'expected the restricted sub-page in the folder').toBeDefined();
            expect(restricted.allowedrole, 'restricted sub-page must keep its own restriction').toBe('administrator');

            const serialized = JSON.stringify(body.navigation);
            expect(serialized, 'no item anywhere may carry the removed inheritedRestriction marker').not.toContain('inheritedRestriction');
        } finally {
            await context.dispose();
        }
    });

    test('removing the folder restriction via the author meta api clears the navigation cache', async ({ playwright }) => {
        // Regression test for the stale-cache bug: removing an allowedrole
        // (sent as null by the author UI) was not detected as a change, so
        // the navigation caches kept the old restriction.
        const baseURL = process.env.TYPEMILL_BASE_URL || 'http://localhost/';
        const context = await playwright.request.newContext({ baseURL });
        const headers = authHeaders(credentials.admin);

        const readFolderFlag = async () => {
            const navResponse = await context.get(credentials.url('/api/v1/navigation'), { headers });
            expect(navResponse.status()).toBe(200);
            const navBody = await navResponse.json();
            const folder = asArray(navBody.navigation).find(
                (item) => item.elementType === 'folder' && item.urlRelWoF === FOLDER_URL
            );
            expect(folder, 'expected the restriction-test folder in the navigation').toBeDefined();
            return folder.allowedrole;
        };

        try {
            // sanity: fixture folder starts out restricted
            expect(await readFolderFlag(), 'fixture folder should start restricted').toBe('manager');

            // fetch the current meta tab exactly as the author UI does
            const metaResponse = await context.get(credentials.url('/api/v1/meta'), {
                headers,
                params: { url: FOLDER_URL },
            });
            expect(metaResponse.status()).toBe(200);
            const metaBody = await metaResponse.json();
            const data = metaBody.metadata.meta;

            // remove the restriction the way the author form does: cleared
            // selects are submitted as null
            data.allowedrole = null;

            const updateResponse = await context.post(credentials.url('/api/v1/meta'), {
                headers,
                data: { url: FOLDER_URL, tab: 'meta', data },
            });
            expect(updateResponse.status()).toBe(200);

            expect(
                await readFolderFlag(),
                'navigation must drop the restriction immediately after the meta save'
            ).toBeFalsy();

            // restore the fixture state and verify the restriction applies again
            data.allowedrole = 'manager';

            const restoreResponse = await context.post(credentials.url('/api/v1/meta'), {
                headers,
                data: { url: FOLDER_URL, tab: 'meta', data },
            });
            expect(restoreResponse.status()).toBe(200);

            expect(
                await readFolderFlag(),
                'navigation must show the restriction again after it is re-added'
            ).toBe('manager');
        } finally {
            await context.dispose();
        }
    });
});
