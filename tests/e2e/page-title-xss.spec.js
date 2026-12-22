/**
 * Browser-level regression test for stored XSS in the page title
 * (tasks/10-version-2-29-2/03-stored-xss-in-page-title.md).
 *
 * A published page whose stored title contains `<img src=x onerror=...>`
 * (wrapped in backticks, i.e. content that passed validation before the fix)
 * must not execute any script when viewed: the core strips tags from the
 * extracted title before the theme renders it into the h1 (Twig autoescape is
 * off, so the h1 is the executing sink).
 *
 * The fixture page is written directly into content/ (simulating pre-fix
 * stored content, which the API now rejects) and removed in afterAll.
 *
 * Cleanup gotcha: creating a page via POST /api/v1/article renumbers ALL root
 * content files with sequential order prefixes (Storage::moveContentFile), so
 * the fixture written as `99-<slug>.*` may be renamed to e.g. `03-<slug>.*`.
 * removeFixture() therefore matches any order prefix, and beforeAll clears
 * leftovers from earlier runs.
 */

const { test, expect } = require('@playwright/test');
const fs = require('fs');
const path = require('path');
const credentials = require('../fixtures/credentials');
const { REPO_ROOT } = require('../fixtures/instance');
const { sessionApiContext } = require('../fixtures/auth');

const SLUG = 'xss-legacy-e2e';
const PAGE_URL = '/' + SLUG;
const PAYLOAD_TITLE = '# `<img src=x onerror=alert(document.domain)>`';

const API_HEADERS = { 'X-Session-Auth': 'true', Accept: 'application/json' };

let fixtureFiles = [];

function writeFixture() {
    const md = path.join(REPO_ROOT, 'content', '99-' + SLUG + '.md');
    const yaml = path.join(REPO_ROOT, 'content', '99-' + SLUG + '.yaml');
    fs.writeFileSync(md, PAYLOAD_TITLE + '\n\nLegacy body.\n');
    fs.writeFileSync(yaml, [
        'meta:',
        '    pageid: xsslegacye2e',
        "    navtitle: '" + SLUG + "'",
        "    title: '" + SLUG + "'",
        '    owner: ' + credentials.admin.username,
        '    hide: false',
        '    noindex: false',
        '',
    ].join('\n'));
    fixtureFiles = [md, yaml];
}

function removeFixture() {
    for (const file of fixtureFiles) {
        try { fs.unlinkSync(file); } catch { /* already gone */ }
    }
    fixtureFiles = [];
    // The core may have renumbered the fixture (e.g. 99- -> 03-) when another
    // page was created via the API, so also remove any *-SLUG.* file.
    const contentDir = path.join(REPO_ROOT, 'content');
    const pattern = new RegExp('(^|-)' + SLUG + '\\.(md|txt|yaml)$');
    for (const name of fs.readdirSync(contentDir)) {
        if (pattern.test(name)) {
            try { fs.unlinkSync(path.join(contentDir, name)); } catch { /* already gone */ }
        }
    }
}

async function clearNavigation(playwright) {
    const context = await sessionApiContext(playwright);
    try {
        const response = await context.delete(credentials.url('/api/v1/clearnavigation'), { headers: API_HEADERS });
        expect(response.status()).toBe(200);
    } finally {
        await context.dispose();
    }
}

test.describe('page title XSS does not execute in the browser (task 10-03)', () => {
    test.beforeAll(async ({ playwright }) => {
        removeFixture(); // clear leftovers from earlier (broken) runs
        writeFixture();
        await clearNavigation(playwright);
    });

    test.afterAll(async ({ playwright }) => {
        removeFixture();
        await clearNavigation(playwright);
    });

    test('published page with legacy payload title fires no dialog and injects no img', async ({ page }) => {
        const dialogs = [];
        page.on('dialog', (dialog) => {
            dialogs.push(dialog.message());
            dialog.dismiss();
        });

        const response = await page.goto(credentials.url(PAGE_URL));
        expect(response.status()).toBe(200);

        const heading = page.locator('h1').first();
        await expect(heading).toBeVisible();

        // the title was stripped of tags: only the literal backticks remain
        expect((await heading.innerText()).trim()).toBe('``');
        // no live <img> element was created inside the h1
        expect(await page.locator('h1 img').count()).toBe(0);
        // no alert() fired
        expect(dialogs).toEqual([]);
    });
});
