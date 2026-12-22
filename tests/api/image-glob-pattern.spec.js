/**
 * API tests for glob metacharacter injection in the image endpoints
 * (tasks/10-version-2-29-2/00-glob-pattern-on-images.md).
 *
 * PUT /api/v1/image (mycontent:create, contributor) and DELETE
 * /api/v1/image (content:delete, editor) must reject image names
 * containing glob metacharacters (* ? [ ] { }) instead of interpolating
 * them into glob() patterns in Storage::publishImage()/deleteImage().
 *
 * Fixture images are seeded directly into the live instance's media
 * folders (same pattern as mediaDeleteFixture.js) and removed in
 * afterAll. tmp files follow the "<folder>+<filename>" naming
 * convention that publishImage() expects.
 */

const { test, expect } = require('@playwright/test');
const fs = require('fs');
const path = require('path');
const credentials = require('../fixtures/credentials');
const { REPO_ROOT } = require('../fixtures/instance');
const fixture = require('../fixtures/mediaDeleteFixture');

const TMP = path.join(REPO_ROOT, 'media', 'tmp');
const LIVE = path.join(REPO_ROOT, 'media', 'live');
const ORIGINAL = path.join(REPO_ROOT, 'media', 'original');
const THUMBS = path.join(REPO_ROOT, 'media', 'thumbs');
const CUSTOM = path.join(REPO_ROOT, 'media', 'custom');

const SOURCE_IMAGE = path.join(REPO_ROOT, 'media', 'live', 'chatgpt-typemill-dummy-wide.webp');

const TMP_VICTIMS = ['original+zz-pw-glob-a.webp', 'original+zz-pw-glob-b.webp'];
const KEEP = 'zz-pw-glob-keep.webp';
const KEEP_VARIANTS = [
    path.join(LIVE, KEEP),
    path.join(THUMBS, KEEP),
    path.join(ORIGINAL, KEEP),
    path.join(CUSTOM, 'zz-pw-glob-keep-100.webp'),
];
const WILDCARDS = ['*.webp', '?.webp', '[a-z].webp', 'zz-pw-glob{1}.webp'];

function seed() {
    for (const name of TMP_VICTIMS) {
        fs.copyFileSync(SOURCE_IMAGE, path.join(TMP, name));
    }
    for (const target of KEEP_VARIANTS) {
        fs.copyFileSync(SOURCE_IMAGE, target);
    }
}

function cleanup() {
    for (const name of TMP_VICTIMS) {
        fs.rmSync(path.join(TMP, name), { force: true });
    }
    for (const target of KEEP_VARIANTS) {
        fs.rmSync(target, { force: true });
    }
    for (const folder of [LIVE, ORIGINAL]) {
        fs.rmSync(path.join(folder, 'zz-pw-glob-a.webp'), { force: true });
    }
}

function tmpList() {
    return fs.readdirSync(TMP).filter((f) => f.includes('zz-pw-glob-')).sort();
}

async function apiCall(context, method, apiPath, body) {
    return context[method](credentials.url(apiPath), {
        headers: {
            'X-Session-Auth': 'true',
            'Content-Type': 'application/json',
        },
        data: JSON.stringify(body || {}),
    });
}

test.describe.configure({ mode: 'serial' });

test.describe('glob metacharacters in image API (task 00-glob-pattern-on-images)', () => {
    test.beforeAll(() => {
        cleanup();
        seed();
    });

    test.afterAll(() => {
        cleanup();
    });

    test('contributor cannot publish every tmp image with a wildcard (PUT /api/v1/image)', async ({ playwright }) => {
        const context = await fixture.sessionContext(playwright, fixture.contributor);
        try {
            for (const imgfile of WILDCARDS) {
                const response = await apiCall(context, 'put', '/api/v1/image', { imgfile, noresize: true });
                expect(response.status(), `imgfile "${imgfile}" must be rejected`).toBe(500);
                const body = await response.json();
                expect(body.message, `imgfile "${imgfile}" must return an error message`).toBeTruthy();
            }
            expect(tmpList(), 'tmp images must be untouched').toEqual([...TMP_VICTIMS].sort());
            for (const victim of ['zz-pw-glob-a.webp', 'zz-pw-glob-b.webp']) {
                expect(fs.existsSync(path.join(LIVE, victim)), `${victim} must not appear in live/`).toBe(false);
                expect(fs.existsSync(path.join(ORIGINAL, victim)), `${victim} must not appear in original/`).toBe(false);
            }
        } finally {
            await context.dispose();
        }
    });

    test('contributor can still publish a single tmp image (control)', async ({ playwright }) => {
        const context = await fixture.sessionContext(playwright, fixture.contributor);
        try {
            const response = await apiCall(context, 'put', '/api/v1/image', { imgfile: 'zz-pw-glob-a.webp', noresize: true });
            expect(response.status()).toBe(200);
            const body = await response.json();
            expect(body.path).toBe('media/live/zz-pw-glob-a.webp');
            expect(fs.existsSync(path.join(LIVE, 'zz-pw-glob-a.webp')), 'live rendition must exist').toBe(true);
            expect(fs.existsSync(path.join(ORIGINAL, 'zz-pw-glob-a.webp')), 'original must exist').toBe(true);
            expect(tmpList(), 'only the other tmp victim may remain').toEqual(['original+zz-pw-glob-b.webp']);
        } finally {
            await context.dispose();
        }
    });

    test('editor cannot delete all originals/custom renditions with a wildcard (DELETE /api/v1/image)', async ({ playwright }) => {
        const baseURL = process.env.TYPEMILL_BASE_URL || 'http://localhost/';
        const context = await playwright.request.newContext({
            baseURL,
            extraHTTPHeaders: fixture.apiHeaders(fixture.editor),
        });
        try {
            for (const name of [...WILDCARDS, '*']) {
                const response = await apiCall(context, 'delete', '/api/v1/image', { name });
                expect(response.status(), `name "${name}" must be rejected`).toBe(500);
                const body = await response.json();
                expect(body.message, `name "${name}" must return an error message`).toBeTruthy();
            }
            for (const target of KEEP_VARIANTS) {
                expect(fs.existsSync(target), `${target} must survive`).toBe(true);
            }
            expect(fs.existsSync(SOURCE_IMAGE), 'unrelated live images must survive').toBe(true);
        } finally {
            await context.dispose();
        }
    });

    test('editor can still delete a single image incl. custom rendition (control)', async ({ playwright }) => {
        const baseURL = process.env.TYPEMILL_BASE_URL || 'http://localhost/';
        const context = await playwright.request.newContext({
            baseURL,
            extraHTTPHeaders: fixture.apiHeaders(fixture.editor),
        });
        try {
            const response = await apiCall(context, 'delete', '/api/v1/image', { name: KEEP });
            expect(response.status()).toBe(200);
            for (const target of KEEP_VARIANTS) {
                expect(fs.existsSync(target), `${target} must be gone`).toBe(false);
            }
        } finally {
            await context.dispose();
        }
    });
});
