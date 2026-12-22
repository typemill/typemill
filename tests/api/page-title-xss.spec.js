/**
 * Regression tests for stored XSS in the page title
 * (tasks/10-version-2-29-2/03-stored-xss-in-page-title.md).
 *
 * The first line of a page's markdown is used as the h1 title and rendered by
 * the theme with Twig autoescape off. `markdownSecure` used to strip inline
 * code spans before its strip_tags() comparison, so a payload wrapped in
 * backticks passed validation while the stored title kept the raw markup.
 *
 * Fix under test:
 *   - Validation: articleUpdate/articlePublish validate the first markdown
 *     line (and the `title` field) with the strict `noHTML` rule — no code-span
 *     stripping — so HTML in backticks in a title is rejected (400).
 *   - Output: ControllerWebFrontend and Content::getTitle() strip_tags() the
 *     extracted title, so content stored before the fix cannot inject markup.
 *
 * HTTP-level tests (api project): drive the article lifecycle via the session
 * API, then assert against the published frontend HTML (unauthenticated GET).
 *
 * The legacy-content test writes a page file directly into content/ (the
 * directory is group-writable for the test user; files created through the API
 * are owned by www-data and not writable) and triggers a navigation rebuild via
 * DELETE /api/v1/clearnavigation. The fixture files are removed in afterAll.
 *
 * Cleanup gotcha: creating a page via POST /api/v1/article makes the core
 * renumber ALL root content files with sequential order prefixes
 * (Storage::moveContentFile), so the fixture written as `99-<slug>.*` is
 * renamed to e.g. `03-<slug>.*`. Removing only the original path silently
 * no-ops and leaves the page behind. removeLegacyFixture() therefore matches
 * any order prefix, and beforeAll clears leftovers from earlier runs.
 */

const { test, expect } = require('@playwright/test');
const fs = require('fs');
const path = require('path');
const credentials = require('../fixtures/credentials');
const { REPO_ROOT } = require('../fixtures/instance');
const { sessionApiContext } = require('../fixtures/auth');

const BASE_URL = process.env.TYPEMILL_BASE_URL || 'http://localhost/';

const PAGE_SLUG = 'xss-title-test';
const PAGE_URL = '/' + PAGE_SLUG;
const LEGACY_SLUG = 'xss-legacy-test';
const LEGACY_URL = '/' + LEGACY_SLUG;

const PAYLOAD_TITLE = '# `<img src=x onerror=alert(document.domain)>`';
const LEGIT_TITLE = '# Use `code` in the title';

const API_HEADERS = { 'Content-Type': 'application/json', 'X-Session-Auth': 'true', Accept: 'application/json' };

async function adminSession(playwright) {
    return sessionApiContext(playwright);
}

async function apiCreatePage(context) {
    const response = await context.post(credentials.url('/api/v1/article'), {
        headers: API_HEADERS,
        data: JSON.stringify({ url: '/', folder_id: 'root', item_name: PAGE_SLUG, type: 'file' }),
    });
    expect(response.status()).toBe(200);
}

async function apiDeletePage(context, url) {
    // item_id is the keyPath from the draft navigation; fall back to empty
    // (the endpoint also accepts url alone on current versions).
    let itemId = '';
    const nav = await context.get(credentials.url('/api/v1/navigation?draft=true'), { headers: API_HEADERS });
    if (nav.status() === 200) {
        const body = await nav.text();
        const m = body.match(new RegExp('"originalName":"[^"]*' + url.replace('/', '') + '[^}]*"keyPath":"([^"]+)"'));
        if (m) itemId = m[1];
    }
    const response = await context.delete(credentials.url('/api/v1/article'), {
        headers: API_HEADERS,
        data: JSON.stringify({ url, item_id: itemId }),
    });
    expect([200, 404]).toContain(response.status());
}

async function clearNavigation(context) {
    const response = await context.delete(credentials.url('/api/v1/clearnavigation'), { headers: API_HEADERS });
    expect(response.status()).toBe(200);
}

/** Write a legacy page file directly (simulating content stored before the fix). */
function writeLegacyFixture() {
    const md = path.join(REPO_ROOT, 'content', '99-' + LEGACY_SLUG + '.md');
    const yaml = path.join(REPO_ROOT, 'content', '99-' + LEGACY_SLUG + '.yaml');
    fs.writeFileSync(md, PAYLOAD_TITLE + '\n\nLegacy body with `<b>code</b>` sample.\n');
    fs.writeFileSync(yaml, [
        'meta:',
        '    pageid: xsslegacytest',
        "    navtitle: '" + LEGACY_SLUG + "'",
        "    title: '" + LEGACY_SLUG + "'",
        "    owner: " + credentials.admin.username,
        '    hide: false',
        '    noindex: false',
        '',
    ].join('\n'));
    return { md, yaml };
}

function removeLegacyFixture(files) {
    for (const file of Object.values(files)) {
        try { fs.unlinkSync(file); } catch { /* already gone */ }
    }
    // The core may have renumbered the fixture (e.g. 99- -> 03-) when another
    // page was created via the API, so also remove any *-LEGACY_SLUG.* file.
    const contentDir = path.join(REPO_ROOT, 'content');
    const pattern = new RegExp('(^|-)' + LEGACY_SLUG + '\\.(md|txt|yaml)$');
    for (const name of fs.readdirSync(contentDir)) {
        if (pattern.test(name)) {
            try { fs.unlinkSync(path.join(contentDir, name)); } catch { /* already gone */ }
        }
    }
}

test.describe('stored XSS in page title (task 10-03)', () => {
    test.beforeAll(async ({ playwright }) => {
        removeLegacyFixture({}); // clear leftovers from earlier (broken) runs
        legacyFiles = writeLegacyFixture();
        const context = await adminSession(playwright);
        try {
            await apiCreatePage(context);
        } finally {
            await context.dispose();
        }
    });

    test.afterAll(async ({ playwright }) => {
        const context = await adminSession(playwright);
        try {
            await apiDeletePage(context, PAGE_URL);
            removeLegacyFixture(legacyFiles);
            await clearNavigation(context);
        } finally {
            await context.dispose();
        }
    });

    test('payload hidden in backticks in markdown first line is rejected', async ({ playwright }) => {
        const context = await adminSession(playwright);
        try {
            const response = await context.put(credentials.url('/api/v1/draft'), {
                headers: API_HEADERS,
                data: JSON.stringify({ url: PAGE_URL, markdown: PAYLOAD_TITLE + '\n\nBody with `<b>code</b>` sample.' }),
            });
            expect(response.status()).toBe(400);
            const body = await response.json();
            expect(body.errors).toHaveProperty('titleline');
        } finally {
            await context.dispose();
        }
    });

    test('payload hidden in backticks in the title field is rejected', async ({ playwright }) => {
        const context = await adminSession(playwright);
        try {
            const response = await context.post(credentials.url('/api/v1/draft/publish'), {
                headers: API_HEADERS,
                data: JSON.stringify({ url: PAGE_URL, title: PAYLOAD_TITLE, body: 'Body' }),
            });
            expect(response.status()).toBe(400);
            const body = await response.json();
            expect(body.errors).toHaveProperty('title');
        } finally {
            await context.dispose();
        }
    });

    test('raw HTML without backticks in the first line is still rejected', async ({ playwright }) => {
        const context = await adminSession(playwright);
        try {
            const response = await context.put(credentials.url('/api/v1/draft'), {
                headers: API_HEADERS,
                data: JSON.stringify({ url: PAGE_URL, markdown: '# <img src=x onerror=alert(1)>\n\nBody' }),
            });
            expect(response.status()).toBe(400);
        } finally {
            await context.dispose();
        }
    });

    test('legit title with inline code is accepted and renders unmodified in the h1', async ({ playwright }) => {
        const context = await adminSession(playwright);
        try {
            const draft = await context.put(credentials.url('/api/v1/draft'), {
                headers: API_HEADERS,
                data: JSON.stringify({ url: PAGE_URL, markdown: LEGIT_TITLE + '\n\nBody with `<b>code</b>` sample.' }),
            });
            expect(draft.status()).toBe(200);

            const publish = await context.post(credentials.url('/api/v1/draft/publish'), {
                headers: API_HEADERS,
                data: JSON.stringify({ url: PAGE_URL, title: LEGIT_TITLE, body: 'Body with `<b>code</b>` sample.' }),
            });
            expect(publish.status()).toBe(200);
        } finally {
            await context.dispose();
        }

        // unauthenticated frontend view
        const guest = await playwright.request.newContext({ baseURL: BASE_URL });
        try {
            const response = await guest.get(credentials.url(PAGE_URL));
            expect(response.status()).toBe(200);
            const html = await response.text();
            expect(html).toContain('<h1>Use `code` in the title</h1>');
            // body code sample is escaped by safe-mode Parsedown
            expect(html).toContain('<code>&lt;b&gt;code&lt;/b&gt;</code>');
        } finally {
            await guest.dispose();
        }
    });

    test('legacy stored payload (written before the fix) renders without live markup', async ({ playwright }) => {
        const context = await adminSession(playwright);
        try {
            await clearNavigation(context);
        } finally {
            await context.dispose();
        }

        const guest = await playwright.request.newContext({ baseURL: BASE_URL });
        try {
            const response = await guest.get(credentials.url(LEGACY_URL));
            expect(response.status()).toBe(200);
            const html = await response.text();
            // the h1 title is stripped of tags by the core fix: only the backticks remain
            expect(html).toContain('<h1>``</h1>');
            // no live markup anywhere in the page
            expect(html).not.toContain('<img src=x');
            expect(html).not.toContain('onerror=alert');
        } finally {
            await guest.dispose();
        }
    });
});

// assigned in beforeAll so afterAll can always clean up
let legacyFiles = {};
