/**
 * Fixture helper for folder-restriction tests.
 *
 * Creates a small folder under `/content/restriction-test/` with two pages
 * that exercise the folder-restriction rules:
 *
 *   - `index.yaml`         → folder restriction (`allowedrole: manager`)
 *   - `plain.yaml`         → no own restriction (blocked by the folder context)
 *   - `restricted.yaml`    → own `allowedrole: administrator` (cumulative:
 *                            both the folder and the page restriction must
 *                            be satisfied)
 *
 * The fixture writes content and settings directly to the live installation
 * and clears the navigation cache via the admin API so the changes take
 * effect immediately. The original settings file is snapshotted on entry and
 * restored on exit so the test does not leak state.
 */

const fs = require('fs');
const path = require('path');
const credentials = require('./credentials');
const { backupSettings, restoreSettings, SETTINGS_FILE } = require('./instance');

const REPO_ROOT = path.resolve(__dirname, '..', '..');
const FIXTURE_DIR = path.join(REPO_ROOT, 'content', 'restriction-test');

const FOLDER_SLUG = 'restriction-test';
const FOLDER_URL = '/' + FOLDER_SLUG;

const FOLDER_YAML = `meta:
    navtitle: Restriction Test
    title: Restriction Test Folder
    description: Folder used by restriction-folder tests
    owner: typemill
    author: ''
    allowedrole: manager
    alloweduser: ''
    hide: false
    noindex: false
`;

const PLAIN_PAGE = {
    file: 'plain',
    title: 'Plain Page',
    body: 'Body of a page that has no own restriction. It is only blocked because it sits inside a restricted folder.',
};

const RESTRICTED_PAGE = {
    file: 'restricted',
    title: 'Restricted Page',
    allowedrole: 'administrator',
    body: 'Body of a page that adds its own administrator restriction inside the restricted folder.',
};

/**
 * A hidden top-level page: hidden must stay reachable via direct URL
 * ("unlisted", not "forbidden") and must never be caught by the
 * restriction 404 logic. Lives at the content root so it is independent
 * of whatever restrictions the live content happens to have.
 */
const HIDDEN_PAGE = {
    file: 'hidden-fixture',
    title: 'Hidden Fixture',
    body: 'Body of a hidden page that must stay reachable for anonymous visitors.',
};

function basicAuthHeader(user) {
    return {
        Authorization: 'Basic ' + Buffer.from(`${user.username}:${user.password}`).toString('base64'),
    };
}

/**
 * Remove the fixture folder if it exists. Cleared both inside the fixture
 * scope (so we never leave a stale folder) and on entry to a test (so an
 * aborted previous run cannot poison a retry).
 */
function removeFixture() {
    if (fs.existsSync(FIXTURE_DIR)) {
        fs.rmSync(FIXTURE_DIR, { recursive: true, force: true });
    }
    for (const ext of ['md', 'yaml']) {
        const hiddenFile = path.join(REPO_ROOT, 'content', `${HIDDEN_PAGE.file}.${ext}`);
        if (fs.existsSync(hiddenFile)) {
            fs.rmSync(hiddenFile, { force: true });
        }
    }
}

function writeFixture() {
    fs.mkdirSync(FIXTURE_DIR, { recursive: true });

    fs.writeFileSync(path.join(FIXTURE_DIR, 'index.md'),
        `# ${FOLDER_SLUG}\n\nIndex page of the restriction-test folder.\n`);

    fs.writeFileSync(path.join(FIXTURE_DIR, 'index.yaml'), FOLDER_YAML);

    writePage(PLAIN_PAGE, { allowedrole: '', alloweduser: '' });
    writePage(RESTRICTED_PAGE, { allowedrole: RESTRICTED_PAGE.allowedrole, alloweduser: '' });

    writePage(HIDDEN_PAGE, { allowedrole: '', alloweduser: '', hide: true, root: true });
}

function writePage(page, meta) {
    const dir = meta.root ? path.join(REPO_ROOT, 'content') : FIXTURE_DIR;

    fs.writeFileSync(path.join(dir, `${page.file}.md`),
        `# ${page.title}\n\n${page.body}\n`);

    const yaml =
        `meta:
    navtitle: ${page.title}
    title: ${page.title}
    description: ${page.body.slice(0, 60)}
    owner: typemill
    author: ''
    allowedrole: '${meta.allowedrole}'
    alloweduser: '${meta.alloweduser}'
    hide: ${meta.hide ? 'true' : 'false'}
    noindex: false
`;
    fs.writeFileSync(path.join(dir, `${page.file}.yaml`), yaml);
}

/**
 * Enable the pageaccess + hiderestrictedpageslive settings the test depends
 * on. Falls back to direct file mutation so the change is visible even when
 * the PHP-FPM worker would otherwise cache the previous `$settings` array
 * across requests.
 *
 * Idempotent: any duplicate `pageaccess:` or `hiderestrictedpageslive:`
 * keys that may exist from prior runs are collapsed to a single one. This
 * matters because duplicate keys throw a YAML parse error that crashes the
 * whole frontend - the test must leave the file in a state Symfony Yaml
 * can read.
 */
function enablePageAccess() {
    let yaml = fs.readFileSync(SETTINGS_FILE, 'utf8');
    const collapsed = yaml
        .split('\n')
        .reduce((acc, line) => {
            if (/^pageaccess:/.test(line)) {
                if (!acc.hasPageaccess) acc.hasPageaccess = 'pageaccess: true\n';
                return acc;
            }
            if (/^hiderestrictedpageslive:/.test(line)) {
                if (!acc.hasHiderestricted) acc.hasHiderestricted = 'hiderestrictedpageslive: true\n';
                return acc;
            }
            acc.result.push(line);
            return acc;
        }, { result: [], hasPageaccess: null, hasHiderestricted: null });

    const rebuilt = collapsed.result.join('\n');
    const additions = [];
    if (!collapsed.hasPageaccess) additions.push('pageaccess: true\n');
    if (!collapsed.hasHiderestricted) additions.push('hiderestrictedpageslive: true\n');
    fs.writeFileSync(SETTINGS_FILE, rebuilt + (additions.length > 0 ? '\n# test-only: enable page restriction\n' + additions.join('') : ''));
}

/**
 * Force the navigation cache to rebuild so newly-added /content entries are
 * reflected in the next request.
 */
async function clearNavigation(playwright) {
    const baseURL = process.env.TYPEMILL_BASE_URL || 'http://localhost/';
    const context = await playwright.request.newContext({ baseURL });
    try {
        await context.delete(credentials.url('/api/v1/clearnavigation'), {
            headers: {
                ...basicAuthHeader(credentials.admin),
                'X-Session-Auth': 'true',
                'Content-Type': 'application/json',
            },
            data: '{}',
        });
    } finally {
        await context.dispose();
    }
}

/**
 * Bring up the fixture, take a settings snapshot, enable the required flags
 * and clear the navigation cache. Returns an object the caller must hand to
 * {@link teardown} so the state is restored cleanly.
 */
async function setup(playwright) {
    removeFixture();
    writeFixture();

    const snapshot = backupSettings();
    enablePageAccess();
    await clearNavigation(playwright);

    return { snapshot };
}

/**
 * Reverse of {@link setup}: restore the original settings, drop the fixture
 * folder, and clear the navigation cache so the next test starts clean.
 */
async function teardown(handle, playwright) {
    try {
        if (handle && handle.snapshot) {
            restoreSettings(handle.snapshot);
        }
    } finally {
        removeFixture();
        await clearNavigation(playwright);
    }
}

module.exports = {
    FOLDER_SLUG,
    FOLDER_URL,
    PLAIN_PAGE,
    RESTRICTED_PAGE,
    HIDDEN_PAGE,
    basicAuthHeader,
    setup,
    teardown,
};
