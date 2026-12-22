/**
 * Fixture helper for the API page-restriction bypass tests
 * (tasks/10-version-2-29-2/02-api-page-restriction-bypass.md).
 *
 * Creates top-level content and a restricted folder under /content:
 *
 *   - `zz-pw-restricted.*`  → own `allowedrole: manager` (the bypass target:
 *                             full body incl. the block below the `---`
 *                             content break must not leak to content:read roles)
 *   - `zz-pw-useronly.*`    → own `alloweduser: editor`
 *   - `zz-pw-open.*`        → no restriction (false-positive guard)
 *   - `zz-pw-access/`        → folder with `allowedrole: manager`
 *       - `index.*`
 *       - `child.*`         → no own restriction (breadcrumb test)
 *
 * Enables `pageaccess` + `hiderestrictedpageslive` (idempotently, collapsing
 * duplicate keys) and clears the navigation cache. Settings are snapshotted
 * on setup and restored on teardown, so the install stays byte-identical.
 */

const fs = require('fs');
const path = require('path');
const credentials = require('./credentials');
const { backupSettings, restoreSettings, REPO_ROOT, SETTINGS_FILE } = require('./instance');

const FOLDER_SLUG = 'zz-pw-access';
const FOLDER_URL = '/' + FOLDER_SLUG;

const RESTRICTED_PAGE = {
    file: 'zz-pw-restricted',
    title: 'ZZ PW Restricted',
    allowedrole: 'manager',
    body: 'Top part of the restricted fixture page.\n\n---\n\nZZ-PW-SECRET-MARKER below the content break.',
};

const USERONLY_PAGE = {
    file: 'zz-pw-useronly',
    title: 'ZZ PW Useronly',
    alloweduser: 'editor',
    body: 'Page restricted to the single user "editor".',
};

const OPEN_PAGE = {
    file: 'zz-pw-open',
    title: 'ZZ PW Open',
    body: 'Unrestricted fixture page, must stay readable for everyone.',
};

const CHILD_PAGE = {
    file: 'child',
    title: 'ZZ PW Child',
    body: 'Child page with no own restriction inside a manager-restricted folder.',
};

const SECRET_MARKER = 'ZZ-PW-SECRET-MARKER';

const FIXTURE_DIR = path.join(REPO_ROOT, 'content', FOLDER_SLUG);
const ROOT_PAGES = [RESTRICTED_PAGE, USERONLY_PAGE, OPEN_PAGE];

function basicAuthHeader(user) {
    return {
        Authorization: 'Basic ' + Buffer.from(`${user.username}:${user.password}`).toString('base64'),
    };
}

function removeFixture() {
    if (fs.existsSync(FIXTURE_DIR)) {
        fs.rmSync(FIXTURE_DIR, { recursive: true, force: true });
    }
    for (const page of ROOT_PAGES) {
        for (const ext of ['md', 'yaml']) {
            const file = path.join(REPO_ROOT, 'content', `${page.file}.${ext}`);
            if (fs.existsSync(file)) {
                fs.rmSync(file, { force: true });
            }
        }
    }
}

function writePage(dir, page, meta) {
    fs.writeFileSync(path.join(dir, `${page.file}.md`),
        `# ${page.title}\n\n${page.body}\n`);

    const yaml =
        `meta:
    navtitle: ${page.title}
    title: ${page.title}
    description: ${page.body.slice(0, 60).replace(/\n/g, ' ')}
    owner: typemill
    author: ''
    allowedrole: '${meta.allowedrole || ''}'
    alloweduser: '${meta.alloweduser || ''}'
    hide: false
    noindex: false
`;
    fs.writeFileSync(path.join(dir, `${page.file}.yaml`), yaml);
}

function writeFixture() {
    fs.mkdirSync(FIXTURE_DIR, { recursive: true });

    writePage(FIXTURE_DIR, { file: 'index', title: 'ZZ PW Access Folder', body: 'Index of the restricted fixture folder.' },
        { allowedrole: 'manager' });
    writePage(FIXTURE_DIR, CHILD_PAGE, { allowedrole: '', alloweduser: '' });

    writePage(path.join(REPO_ROOT, 'content'), RESTRICTED_PAGE, { allowedrole: RESTRICTED_PAGE.allowedrole });
    writePage(path.join(REPO_ROOT, 'content'), USERONLY_PAGE, { alloweduser: USERONLY_PAGE.alloweduser });
    writePage(path.join(REPO_ROOT, 'content'), OPEN_PAGE, {});
}

/**
 * Set `pageaccess` / `hiderestrictedpageslive` to the given boolean values.
 * Idempotent: duplicate keys from prior runs are collapsed so the file stays
 * parseable by Symfony Yaml.
 */
function setFlags({ pageaccess, hiderestrictedpageslive }) {
    let yaml = fs.readFileSync(SETTINGS_FILE, 'utf8');
    const collapsed = yaml
        .split('\n')
        .reduce((acc, line) => {
            if (/^pageaccess:/.test(line)) {
                if (acc.hasPageaccess === undefined) acc.hasPageaccess = `pageaccess: ${pageaccess}\n`;
                return acc;
            }
            if (/^hiderestrictedpageslive:/.test(line)) {
                if (acc.hasHiderestricted === undefined) acc.hasHiderestricted = `hiderestrictedpageslive: ${hiderestrictedpageslive}\n`;
                return acc;
            }
            acc.result.push(line);
            return acc;
        }, { result: [], hasPageaccess: undefined, hasHiderestricted: undefined });

    const additions = [];
    if (collapsed.hasPageaccess === undefined) additions.push(`pageaccess: ${pageaccess}\n`);
    else collapsed.result.push(collapsed.hasPageaccess);
    if (collapsed.hasHiderestricted === undefined) additions.push(`hiderestrictedpageslive: ${hiderestrictedpageslive}\n`);
    else collapsed.result.push(collapsed.hasHiderestricted);

    fs.writeFileSync(SETTINGS_FILE, collapsed.result.join('\n') + (additions.length > 0 ? '\n# test-only flags\n' + additions.join('') : ''));
}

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

async function setup(playwright) {
    removeFixture();
    writeFixture();
    const snapshot = backupSettings();
    setFlags({ pageaccess: true, hiderestrictedpageslive: true });
    await clearNavigation(playwright);
    return { snapshot };
}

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
    RESTRICTED_PAGE,
    USERONLY_PAGE,
    OPEN_PAGE,
    CHILD_PAGE,
    SECRET_MARKER,
    basicAuthHeader,
    setFlags,
    clearNavigation,
    setup,
    teardown,
};
