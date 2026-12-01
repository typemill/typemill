/**
 * API tests for the media delete endpoints and the file-restriction registry
 * (tasks/10-planned/03-delete-file-restrictions.md, 04-delete-user-images.md,
 * 05-delete-user-media.md).
 *
 *   - DELETE /api/v1/file and DELETE /api/v1/image require `content:delete`
 *     (editor+): a contributor must get 403 even for files/images it does
 *     not own (CWE-639 IDOR, tasks 04/05).
 *   - Reserved names (dotfiles, `filerestrictions.yaml`, `*.yaml`) must
 *     never be deletable through the media APIs, otherwise deleting the
 *     restriction registry silently disables all download restrictions
 *     (CWE-863, task 03).
 *   - Download restrictions from `filerestrictions.yaml` must keep working
 *     after all of the above (regression guard).
 *
 * The live installation is mutated by the shared fixture
 * (`tests/fixtures/mediaDeleteFixture.js`) and restored in `afterAll`.
 */

const { test, expect } = require('@playwright/test');
const credentials = require('../fixtures/credentials');
const fixture = require('../fixtures/mediaDeleteFixture');

async function apiCall(context, method, path, body) {
    return context[method](credentials.url(path), {
        headers: {
            'X-Session-Auth': 'true',
            'Content-Type': 'application/json',
        },
        data: JSON.stringify(body || {}),
    });
}

async function deleteFile(context, name) {
    return apiCall(context, 'delete', '/api/v1/file', { name });
}

async function deleteImage(context, name) {
    return apiCall(context, 'delete', '/api/v1/image', { name });
}

test.describe('media delete API restrictions (tasks 03/04/05)', () => {
    let handle;

    test.beforeAll(() => {
        handle = fixture.setup();
    });

    test.afterAll(() => {
        fixture.teardown(handle);
    });

    test('contributor cannot delete filerestrictions.yaml (403, file intact)', async ({ playwright }) => {
        const context = await fixture.sessionContext(playwright, fixture.contributor);
        try {
            const response = await deleteFile(context, 'filerestrictions.yaml');
            expect(response.status()).toBe(403);
            expect(fixture.fileExists('filerestrictions.yaml'), 'restriction registry must survive').toBe(true);
        } finally {
            await context.dispose();
        }
    });

    test("contributor cannot delete another user's file (IDOR, 403)", async ({ playwright }) => {
        const context = await fixture.sessionContext(playwright, fixture.contributor);
        try {
            const response = await deleteFile(context, fixture.FILE_NAME);
            expect(response.status()).toBe(403);
            expect(fixture.fileExists(fixture.FILE_NAME), 'file must survive').toBe(true);
        } finally {
            await context.dispose();
        }
    });

    test("contributor cannot delete another user's image (IDOR, 403)", async ({ playwright }) => {
        const context = await fixture.sessionContext(playwright, fixture.contributor);
        try {
            const response = await deleteImage(context, fixture.IMAGE_NAME);
            expect(response.status()).toBe(403);
            expect(fixture.imageVariantsExist().length, 'all image variants must survive').toBe(3);
        } finally {
            await context.dispose();
        }
    });

    test('editor cannot delete filerestrictions.yaml (403, file intact)', async ({ playwright }) => {
        const baseURL = process.env.TYPEMILL_BASE_URL || 'http://localhost/';
        const context = await playwright.request.newContext({
            baseURL,
            extraHTTPHeaders: fixture.apiHeaders(fixture.editor),
        });
        try {
            const response = await deleteFile(context, 'filerestrictions.yaml');
            expect(response.status()).toBe(403);
            expect(fixture.fileExists('filerestrictions.yaml')).toBe(true);
        } finally {
            await context.dispose();
        }
    });

    test('editor cannot delete reserved names (403)', async ({ playwright }) => {
        const baseURL = process.env.TYPEMILL_BASE_URL || 'http://localhost/';
        const context = await playwright.request.newContext({
            baseURL,
            extraHTTPHeaders: fixture.apiHeaders(fixture.editor),
        });
        try {
            for (const name of ['.', '..', '.htaccess', 'evil.yaml', 'sub/filerestrictions.yaml']) {
                const response = await deleteFile(context, name);
                expect(response.status(), `name ${name} must be rejected`).toBe(403);
            }
            const imageResponse = await deleteImage(context, '.htaccess');
            expect(imageResponse.status()).toBe(403);
            expect(fixture.fileExists('filerestrictions.yaml')).toBe(true);
        } finally {
            await context.dispose();
        }
    });

    test('deleting a nonexistent file does not return 200', async ({ playwright }) => {
        const baseURL = process.env.TYPEMILL_BASE_URL || 'http://localhost/';
        const context = await playwright.request.newContext({
            baseURL,
            extraHTTPHeaders: fixture.apiHeaders(fixture.editor),
        });
        try {
            const response = await deleteFile(context, 'zz-pw-no-such-file.bin');
            expect([403, 404, 500]).toContain(response.status());
            const body = await response.json();
            expect(body.message).toBeTruthy();
        } finally {
            await context.dispose();
        }
    });

    test('download restriction from filerestrictions.yaml is still enforced', async ({ playwright }) => {
        const baseURL = process.env.TYPEMILL_BASE_URL || 'http://localhost/';
        const editor = await playwright.request.newContext({
            baseURL,
            extraHTTPHeaders: fixture.apiHeaders(fixture.editor),
        });
        try {
            const restrict = await apiCall(editor, 'post', '/api/v1/filerestrictions', {
                filename: `media/files/${fixture.RESTRICTED_NAME}`,
                role: 'member',
            });
            expect(restrict.status()).toBe(200);

            const anonymous = await playwright.request.newContext({ baseURL });
            try {
                const anonResponse = await anonymous.get(credentials.url(`/media/files/${fixture.RESTRICTED_NAME}`));
                expect(anonResponse.status()).toBe(403);
            } finally {
                await anonymous.dispose();
            }

            const contributor = await fixture.sessionContext(playwright, fixture.contributor);
            try {
                const contribResponse = await contributor.get(credentials.url(`/media/files/${fixture.RESTRICTED_NAME}`));
                expect(contribResponse.status()).toBe(403);
            } finally {
                await contributor.dispose();
            }
        } finally {
            await apiCall(editor, 'post', '/api/v1/filerestrictions', {
                filename: `media/files/${fixture.RESTRICTED_NAME}`,
                role: 'all',
            });
            await editor.dispose();
        }
    });

    test('editor can delete a regular file (200, removed)', async ({ playwright }) => {
        const baseURL = process.env.TYPEMILL_BASE_URL || 'http://localhost/';
        const context = await playwright.request.newContext({
            baseURL,
            extraHTTPHeaders: fixture.apiHeaders(fixture.editor),
        });
        try {
            const response = await deleteFile(context, fixture.FILE_NAME);
            expect(response.status()).toBe(200);
            expect(fixture.fileExists(fixture.FILE_NAME), 'file must be gone').toBe(false);
        } finally {
            await context.dispose();
        }
    });

    test('editor can delete an image (200, all variants removed)', async ({ playwright }) => {
        const baseURL = process.env.TYPEMILL_BASE_URL || 'http://localhost/';
        const context = await playwright.request.newContext({
            baseURL,
            extraHTTPHeaders: fixture.apiHeaders(fixture.editor),
        });
        try {
            const response = await deleteImage(context, fixture.IMAGE_NAME);
            expect(response.status()).toBe(200);
            expect(fixture.imageVariantsExist().length, 'all variants must be gone').toBe(0);
        } finally {
            await context.dispose();
        }
    });
});
