/**
 * API tests for DELETE /api/v1/multilang (`ControllerApiMultilang::deleteMultilang`).
 *
 * Regression coverage for task 09 (authorization mismatch / IDOR): the endpoint
 * used to authorize the user-supplied `url` but mutate the index entry for the
 * supplied `pageid`, so an editor with folderaccess could clear a translation
 * mapping pointing outside their scope by sending an unrelated in-scope url.
 * The fix binds the request to the canonical mapping stored in the index and
 * checks folder scope + update rights on the actual target before any write.
 *
 * Fixture (written directly into the live content folder, removed afterwards):
 *
 *   base project (en)                     fr project (_fr)
 *   /mltest/private/source   --P1-->      /fr/mltest/protected/victim  (translation_for: P1)
 *   /mltest/private/decoy    --P2-->      /fr/mltest/private/decoy     (translation_for: P2)
 *
 * The mappings are created through POST /api/v1/multilang (as the admin UI does).
 * The editor user gets `folderaccess: mltest/private, fr/mltest/private`, so the
 * decoy mapping is inside their scope while the victim mapping is not.
 *
 * Settings + users are snapshotted with backupSettings() and restored in
 * afterAll, so the live installation is left byte-identical.
 */

const fs = require('fs');
const path = require('path');
const { test, expect } = require('@playwright/test');
const credentials = require('../fixtures/credentials');
const { backupSettings, restoreSettings, SETTINGS_FILE, USERS_DIR, REPO_ROOT } = require('../fixtures/instance');

const BASE_URL = process.env.TYPEMILL_BASE_URL || 'http://localhost/';
const CONTENT_DIR = path.join(REPO_ROOT, 'content');
const BASE_DIR = path.join(CONTENT_DIR, 'mltest');
const FR_DIR = path.join(CONTENT_DIR, '_fr');

const PAGEID_SOURCE = 'aa11bb22cc33dd44';
const PAGEID_DECOY = 'ee55ff66aa77bb88';
const PAGEID_VICTIM = '1234abcd5678ef90';
const PAGEID_DECOY_FR = 'fedcba9876543210';

const EDITOR = { username: 'editor', password: 'password' };

function basicAuthHeader(user) {
    return {
        Authorization: 'Basic ' + Buffer.from(`${user.username}:${user.password}`).toString('base64'),
    };
}

function authHeaders(user) {
    return {
        ...basicAuthHeader(user),
        'X-Session-Auth': 'true',
        'Content-Type': 'application/json',
        Accept: 'application/json',
    };
}

async function withApi(playwright, fn) {
    const context = await playwright.request.newContext({ baseURL: BASE_URL });
    try {
        return await fn(context);
    } finally {
        await context.dispose();
    }
}

function metaYaml(title, extraLines = []) {
    return [
        'meta:',
        `    navtitle: ${title}`,
        `    title: ${title}`,
        `    description: ${title}`,
        '    owner: typemill',
        `    author: ''`,
        `    allowedrole: ''`,
        `    alloweduser: ''`,
        '    hide: false',
        '    noindex: false',
        ...extraLines,
    ].join('\n') + '\n';
}

function writeContent(rel, content) {
    const p = path.join(CONTENT_DIR, rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, content);
}

function writeFixture() {
    // base project folders and pages
    writeContent('mltest/index.md', '# mltest\n');
    writeContent('mltest/index.yaml', metaYaml('mltest'));
    writeContent('mltest/private/index.md', '# private\n');
    writeContent('mltest/private/index.yaml', metaYaml('private'));
    writeContent('mltest/private/source.md', '# Source\n');
    writeContent('mltest/private/source.yaml', metaYaml('Source', [`    pageid: ${PAGEID_SOURCE}`]));
    writeContent('mltest/private/decoy.md', '# Decoy\n');
    writeContent('mltest/private/decoy.yaml', metaYaml('Decoy', [`    pageid: ${PAGEID_DECOY}`]));
    writeContent('mltest/protected/index.md', '# protected\n');
    writeContent('mltest/protected/index.yaml', metaYaml('protected'));

    // fr project: language homepage, folder structure, and the two translation
    // pages at the urls the mappings point to (with translation_for set)
    writeContent('_fr/index.md', '# fr home\n');
    writeContent('_fr/index.yaml', metaYaml('fr home'));
    writeContent('_fr/mltest/index.md', '# fr mltest\n');
    writeContent('_fr/mltest/index.yaml', metaYaml('fr mltest'));
    writeContent('_fr/mltest/private/index.md', '# fr private\n');
    writeContent('_fr/mltest/private/index.yaml', metaYaml('fr private'));
    writeContent('_fr/mltest/protected/index.md', '# fr protected\n');
    writeContent('_fr/mltest/protected/index.yaml', metaYaml('fr protected'));
    writeContent('_fr/mltest/private/decoy.md', '# Decoy FR\n');
    writeContent('_fr/mltest/private/decoy.yaml', metaYaml('Decoy FR', [
        `    pageid: ${PAGEID_DECOY_FR}`,
        `    translation_for: ${PAGEID_DECOY}`,
    ]));
    writeContent('_fr/mltest/protected/victim.md', '# Victim FR\n');
    writeContent('_fr/mltest/protected/victim.yaml', metaYaml('Victim FR', [
        `    pageid: ${PAGEID_VICTIM}`,
        `    translation_for: ${PAGEID_SOURCE}`,
    ]));
}

function removeFixture() {
    for (const dir of [BASE_DIR, FR_DIR]) {
        if (fs.existsSync(dir)) {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    }
}

/**
 * Switch the live instance to multi-language mode. Existing top-level keys are
 * collapsed first so a duplicate key can never produce an unparseable yaml.
 */
function enableLanguagesMode() {
    const dropKeys = new Set(['projects', 'baseprojectid', 'baseprojectlabel', 'projectinstances']);
    const out = [];
    let skippingBlock = false;
    for (const line of fs.readFileSync(SETTINGS_FILE, 'utf8').split('\n')) {
        const m = line.match(/^([A-Za-z0-9_]+):/);
        if (m) {
            skippingBlock = dropKeys.has(m[1]);
            if (!skippingBlock) out.push(line);
        } else if (skippingBlock && /^\s+/.test(line)) {
            continue; // indented block of a removed key
        } else {
            skippingBlock = false;
            out.push(line);
        }
    }
    out.push('projects: languages');
    out.push('baseprojectid: en');
    out.push('baseprojectlabel: English');
    out.push('projectinstances:');
    out.push('    fr: French');
    fs.writeFileSync(SETTINGS_FILE, out.join('\n'));
}

function setEditorFolderAccess() {
    const file = path.join(USERS_DIR, 'editor.yaml');
    const lines = fs.readFileSync(file, 'utf8').split('\n').filter((l) => !/^folderaccess:/.test(l));
    lines.push('folderaccess: mltest/private, fr/mltest/private');
    fs.writeFileSync(file, lines.join('\n'));
}

async function clearCaches(playwright) {
    await withApi(playwright, async (context) => {
        await context.delete(credentials.url('/api/v1/clearnavigation'), { headers: authHeaders(credentials.admin), data: '{}' });
        await context.delete(credentials.url('/api/v1/clearmultilang'), { headers: authHeaders(credentials.admin), data: '{}' });
    });
}

async function createMultilang(playwright, body) {
    return withApi(playwright, async (context) => {
        const res = await context.post(credentials.url('/api/v1/multilang'), {
            headers: authHeaders(credentials.admin),
            data: body,
        });
        expect(res.status(), `createMultilang ${JSON.stringify(body)} should succeed`).toBe(200);
    });
}

async function fetchIndex(playwright) {
    return withApi(playwright, async (context) => {
        const res = await context.get(credentials.url('/api/v1/multilangindex'), {
            headers: authHeaders(credentials.admin),
            params: { url: '/' },
        });
        expect(res.status()).toBe(200);
        return (await res.json()).multilangIndex;
    });
}

function findEntry(index, baseUrl) {
    return Object.entries(index || {}).find(([, e]) => e && e.en === baseUrl);
}

async function deleteMultilang(playwright, user, body) {
    return withApi(playwright, async (context) => {
        const headers = user ? authHeaders(user) : { 'Content-Type': 'application/json', Accept: 'application/json' };
        return context.delete(credentials.url('/api/v1/multilang'), { headers, data: body });
    });
}

test.describe('DELETE /api/v1/multilang (task 09 IDOR fix)', () => {
    let snapshot;
    let source; // { pageid, frUrl } — in-scope base page mapped to the protected victim
    let decoy;  // { pageid, frUrl } — fully in-scope mapping

    test.beforeAll(async ({ playwright }) => {
        snapshot = backupSettings();
        enableLanguagesMode();
        setEditorFolderAccess();
        removeFixture();
        writeFixture();
        await clearCaches(playwright);

        // create the translation mappings the way the admin UI does; the paths
        // are lang-prefixed so they match the pre-written fr pages (existing-target
        // branch) and the index stores the canonical lang-prefixed urls
        await createMultilang(playwright, { pageid: PAGEID_SOURCE, lang: 'fr', path: '/fr/mltest/protected/victim' });
        await createMultilang(playwright, { pageid: PAGEID_DECOY, lang: 'fr', path: '/fr/mltest/private/decoy' });

        const index = await fetchIndex(playwright);
        const sourceEntry = findEntry(index, '/mltest/private/source');
        const decoyEntry = findEntry(index, '/mltest/private/decoy');
        expect(sourceEntry, 'expected a multilang index entry for /mltest/private/source').toBeDefined();
        expect(decoyEntry, 'expected a multilang index entry for /mltest/private/decoy').toBeDefined();
        expect(sourceEntry[1].fr, 'source page must be mapped to the fr victim page').toBeTruthy();
        expect(decoyEntry[1].fr, 'decoy page must be mapped to the fr decoy page').toBeTruthy();

        source = { pageid: sourceEntry[0], frUrl: sourceEntry[1].fr };
        decoy = { pageid: decoyEntry[0], frUrl: decoyEntry[1].fr };
    });

    test.afterAll(async ({ playwright }) => {
        try {
            if (snapshot) restoreSettings(snapshot);
        } finally {
            removeFixture();
            await clearCaches(playwright);
        }
    });

    test('editor cannot clear an out-of-scope translation mapping via an in-scope decoy url (IDOR regression)', async ({ playwright }) => {
        const res = await deleteMultilang(playwright, EDITOR, {
            pageid: source.pageid,
            lang: 'fr',
            url: decoy.frUrl, // unrelated but within the editor's folderaccess scope
        });
        expect(res.status()).toBe(403);

        const index = await fetchIndex(playwright);
        const entry = findEntry(index, '/mltest/private/source');
        expect(entry[1].fr, 'victim mapping must survive the decoy request').toBe(source.frUrl);

        const victimYaml = fs.readFileSync(path.join(FR_DIR, 'mltest/protected/victim.yaml'), 'utf8');
        expect(victimYaml).toContain(`translation_for: ${PAGEID_SOURCE}`);
        const decoyYaml = fs.readFileSync(path.join(FR_DIR, 'mltest/private/decoy.yaml'), 'utf8');
        expect(decoyYaml).toContain(`translation_for: ${PAGEID_DECOY}`);
    });

    test('editor supplying the protected target url directly gets 403 and nothing changes', async ({ playwright }) => {
        const res = await deleteMultilang(playwright, EDITOR, {
            pageid: source.pageid,
            lang: 'fr',
            url: source.frUrl,
        });
        expect(res.status()).toBe(403);

        const index = await fetchIndex(playwright);
        const entry = findEntry(index, '/mltest/private/source');
        expect(entry[1].fr).toBe(source.frUrl);
        const victimYaml = fs.readFileSync(path.join(FR_DIR, 'mltest/protected/victim.yaml'), 'utf8');
        expect(victimYaml).toContain(`translation_for: ${PAGEID_SOURCE}`);
    });

    test('editor can delete a fully in-scope translation mapping', async ({ playwright }) => {
        const res = await deleteMultilang(playwright, EDITOR, {
            pageid: decoy.pageid,
            lang: 'fr',
            url: decoy.frUrl,
        });
        expect(res.status()).toBe(200);

        const index = await fetchIndex(playwright);
        const entry = findEntry(index, '/mltest/private/decoy');
        expect(entry[1].fr, 'in-scope mapping must be cleared').toBe('');

        const decoyYaml = fs.readFileSync(path.join(FR_DIR, 'mltest/private/decoy.yaml'), 'utf8');
        expect(decoyYaml, 'translation_for of the fr decoy page must be cleared').not.toContain(PAGEID_DECOY);
    });

    test('admin without folder restriction can delete the protected mapping', async ({ playwright }) => {
        const res = await deleteMultilang(playwright, credentials.admin, {
            pageid: source.pageid,
            lang: 'fr',
            url: source.frUrl,
        });
        expect(res.status()).toBe(200);

        const index = await fetchIndex(playwright);
        const entry = findEntry(index, '/mltest/private/source');
        expect(entry[1].fr, 'admin delete must clear the mapping').toBe('');

        const victimYaml = fs.readFileSync(path.join(FR_DIR, 'mltest/protected/victim.yaml'), 'utf8');
        expect(victimYaml, 'translation_for of the victim page must be cleared').not.toContain(PAGEID_SOURCE);
    });

    // the 404 path rebuilds the multilang index from the filesystem, so it runs
    // after the mutation tests above
    test('unknown pageid returns 404', async ({ playwright }) => {
        const res = await deleteMultilang(playwright, credentials.admin, {
            pageid: 'deadbeefdeadbeef',
            lang: 'fr',
            url: source.frUrl,
        });
        expect(res.status()).toBe(404);
    });

    test('base language as lang is rejected with 400', async ({ playwright }) => {
        const res = await deleteMultilang(playwright, credentials.admin, {
            pageid: source.pageid,
            lang: 'en',
            url: source.frUrl,
        });
        expect(res.status()).toBe(400);
    });

    test('missing url parameter is rejected with 400', async ({ playwright }) => {
        const res = await deleteMultilang(playwright, credentials.admin, {
            pageid: source.pageid,
            lang: 'fr',
        });
        expect(res.status()).toBe(400);
    });

    test('unauthenticated request returns 401', async ({ playwright }) => {
        const res = await deleteMultilang(playwright, null, {
            pageid: source.pageid,
            lang: 'fr',
            url: source.frUrl,
        });
        expect(res.status()).toBe(401);
    });
});
