/**
 * Regression tests for the open redirect via `outlink` referencetype
 * (see tasks/10-planned/08-redirect-via-outlink.md, CWE-601).
 *
 * Two layers are covered:
 *
 *   1. Write path — `POST /api/v1/meta` must reject dangerous `reference`
 *      values (javascript:, data:, obfuscated variants) with HTTP 400 via the
 *      Valitron `safeReference` rule, while accepting internal paths and
 *      absolute http(s) urls.
 *   2. Read path — `ControllerWebFrontend` must never issue a redirect whose
 *      `Location` has a non-http(s) scheme, even when a dangerous value was
 *      persisted directly in the page YAML (bypassing the API). Invalid
 *      outlinks render the page normally (HTTP 200, no Location header).
 *
 * The mutated page is an existing published page; its YAML file is backed up
 * in `beforeAll` and restored byte-identical in `afterAll`.
 *
 * HTTP-level tests (api project, no browser spin-up).
 */

const { test, expect } = require('@playwright/test');
const fs = require('fs');
const path = require('path');
const credentials = require('../fixtures/credentials');

const BASE_URL = process.env.TYPEMILL_BASE_URL || 'http://localhost/';
const ORIGIN = new URL(BASE_URL).origin;

const PAGE_URL = '/getting-started/create-your-first-page';
const CONTENT_DIR = path.resolve(__dirname, '../../content');

// values the write path must reject. Protocol-relative //host and internal
// paths are allowed at write time (the field is shared with redirect301/302,
// where the controller neutralises them) but are blocked as outlink targets
// on the read path — see READ_PATH_REFERENCES.
const DANGEROUS_REFERENCES = [
    'javascript:alert(document.domain)',
    'JaVaScRiPt:alert(1)',
    'java\tscript:alert(1)',
    ' javascript:alert(1)',
    'data:text/html,<script>alert(1)</script>',
    'vbscript:msgbox(1)',
];

// values that must never produce an outlink redirect on the read path,
// including protocol-relative and internal/relative paths (invalid as outlink target)
const READ_PATH_REFERENCES = [
    ...DANGEROUS_REFERENCES,
    '//evil.com/phishing',
    '/internal/relative/path',
];

function findPageYaml() {
    // page files carry an order prefix (e.g. 00-create-your-first-page.yaml)
    const needle = /create-your-first-page\.yaml$/;
    const stack = [CONTENT_DIR];
    while (stack.length) {
        const dir = stack.pop();
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
            const full = path.join(dir, entry.name);
            if (entry.isDirectory()) stack.push(full);
            else if (needle.test(entry.name)) return full;
        }
    }
    throw new Error(`page yaml for ${PAGE_URL} not found under ${CONTENT_DIR}`);
}

let pageYamlFile;
let yamlBackup;

/** Replace reference/referencetype lines directly in the page YAML (bypasses the API). */
function writeMetaToYaml(reference, referencetype) {
    let yaml = fs.readFileSync(pageYamlFile, 'utf8');
    const refLine = `reference: ${JSON.stringify(reference)}`;
    const typeLine = `referencetype: ${referencetype}`;
    if (/^\s*reference:/m.test(yaml)) {
        yaml = yaml.replace(/^(\s*)reference:.*$/m, `$1${refLine}`);
    } else {
        yaml = yaml.replace(/^(meta:\s*)$/m, `$1\n    ${refLine}`);
    }
    if (/^\s*referencetype:/m.test(yaml)) {
        yaml = yaml.replace(/^(\s*)referencetype:.*$/m, `$1${typeLine}`);
    } else {
        yaml = yaml.replace(/^(meta:\s*)$/m, `$1\n    ${typeLine}`);
    }
    fs.writeFileSync(pageYamlFile, yaml);
}

async function postMeta(context, data) {
    return context.post(credentials.url('/api/v1/meta'), {
        headers: { 'X-Session-Auth': 'true', 'Content-Type': 'application/json' },
        data: { url: PAGE_URL, tab: 'meta', data },
    });
}

/** Anonymous visitor GET, never following redirects. */
async function anonymousGet(context) {
    return context.get(credentials.url(PAGE_URL), { maxRedirects: 0 });
}

test.describe('outlink redirect (CWE-601 open redirect regression)', () => {
    let apiContext;
    let anonContext;

    test.beforeAll(async ({ playwright }) => {
        pageYamlFile = findPageYaml();
        yamlBackup = fs.readFileSync(pageYamlFile);

        apiContext = await playwright.request.newContext({
            baseURL: BASE_URL,
            extraHTTPHeaders: {
                // explicit header: Playwright's httpCredentials only answers a
                // WWW-Authenticate challenge, which Typemill never sends
                Authorization: 'Basic ' + Buffer.from(`${credentials.admin.username}:${credentials.admin.password}`).toString('base64'),
                'X-Session-Auth': 'true',
            },
        });
        anonContext = await playwright.request.newContext({ baseURL: BASE_URL });
    });

    test.afterAll(async () => {
        fs.writeFileSync(pageYamlFile, yamlBackup);
        await apiContext.dispose();
        await anonContext.dispose();
    });

    test('write path: meta API rejects javascript: outlink with 400', async () => {
        const response = await postMeta(apiContext, {
            referencetype: 'outlink',
            reference: 'javascript:alert(document.domain)',
        });
        expect(response.status()).toBe(400);
        const body = await response.json();
        expect(body.errors).toHaveProperty('meta');
        expect(body.errors.meta).toHaveProperty('reference');

        // and the page does not redirect visitors
        const page = await anonymousGet(anonContext);
        expect(page.status()).toBe(200);
        expect(page.headers()['location'] || '').not.toMatch(/^javascript:/i);
    });

    test('write path: meta API rejects obfuscated and non-http(s) references', async () => {
        for (const reference of DANGEROUS_REFERENCES) {
            const response = await postMeta(apiContext, { referencetype: 'outlink', reference });
            expect(response.status(), `reference ${JSON.stringify(reference)} must be rejected`).toBe(400);
            const body = await response.json();
            expect(body.errors?.meta).toHaveProperty('reference');
        }
    });

    test('write path: meta API accepts absolute http(s) outlink and frontend redirects (feature preserved)', async () => {
        const response = await postMeta(apiContext, {
            referencetype: 'outlink',
            reference: 'https://example.org/phishing',
        });
        expect(response.status()).toBe(200);

        const page = await anonymousGet(anonContext);
        expect(page.status()).toBe(301);
        expect(page.headers()['location']).toBe('https://example.org/phishing');
    });

    test('read path: dangerous outlinks persisted directly in the YAML never redirect', async () => {
        for (const reference of READ_PATH_REFERENCES) {
            writeMetaToYaml(reference, 'outlink');
            const page = await anonymousGet(anonContext);
            const location = page.headers()['location'] || '';
            expect(page.status(), `reference ${JSON.stringify(reference)} must render the page`).toBe(200);
            expect(location, `reference ${JSON.stringify(reference)} must not redirect`).toBe('');
        }
    });

    test('read path: empty outlink does not redirect', async () => {
        writeMetaToYaml('', 'outlink');
        const page = await anonymousGet(anonContext);
        expect(page.status()).toBe(200);
        expect(page.headers()['location'] || '').toBe('');
    });

    test('regression: redirect301 with protocol-relative reference stays on the own domain', async () => {
        const response = await postMeta(apiContext, {
            referencetype: 'redirect301',
            reference: '//evil.com/x',
        });
        expect(response.status()).toBe(200);

        const page = await anonymousGet(anonContext);
        expect(page.status()).toBe(301);
        const location = page.headers()['location'] || '';
        expect(location.startsWith(ORIGIN + '/')).toBe(true);
        expect(location).not.toMatch(/^\/\//);
    });

    test('regression: internal redirect301 to a relative path still works', async () => {
        const response = await postMeta(apiContext, {
            referencetype: 'redirect301',
            reference: '/getting-started/edit-your-page',
        });
        expect(response.status()).toBe(200);

        const page = await anonymousGet(anonContext);
        expect(page.status()).toBe(301);
        expect(page.headers()['location']).toBe(`${ORIGIN}${credentials.url('/getting-started/edit-your-page')}`);
    });
});
