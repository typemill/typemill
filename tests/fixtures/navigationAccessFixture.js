/**
 * Fixture helper for the user-access /navigation tests
 * (tasks/09-planned/03-user-access-core-api.md, findings C-01 and C-07).
 *
 * Creates a top-level folder `/content/navi-access-test/` with:
 *
 *   - `index.yaml`  → folder restriction (`allowedrole: manager`)
 *   - `plain.md/yaml`   → no own restriction
 *   - `secret.md/yaml`  → own `allowedrole: administrator`
 *
 * Unlike `restrictionFixture` this fixture deliberately does NOT enable
 * `pageaccess` / `hiderestrictedpageslive`: the public `/api/v1/navigation`
 * endpoint must filter restricted entries for low-privilege users regardless
 * of that toggle ("always filter", option a in the task).
 *
 * Settings and user yamls are snapshotted on setup and restored on teardown
 * (the folderaccess test mutates `settings/users/apitest.yaml`). The
 * navigation cache is cleared via the admin API so new content is picked up.
 */

const fs = require('fs');
const path = require('path');
const credentials = require('./credentials');
const { backupSettings, restoreSettings, REPO_ROOT, USERS_DIR } = require('./instance');

const FOLDER_SLUG = 'navi-access-test';
const FOLDER_URL = '/' + FOLDER_SLUG;
const FIXTURE_DIR = path.join(REPO_ROOT, 'content', FOLDER_SLUG);

const PLAIN_PAGE = {
    file: 'plain',
    title: 'Navi Access Plain Page',
    body: 'Page without own restriction inside a role-restricted folder.',
};

const SECRET_PAGE = {
    file: 'secret',
    title: 'Navi Access Secret Page',
    allowedrole: 'administrator',
    body: 'Page with its own administrator restriction.',
};

function basicAuthHeader(user) {
    return {
        Authorization: 'Basic ' + Buffer.from(`${user.username}:${user.password}`).toString('base64'),
    };
}

function removeFixture() {
    if (fs.existsSync(FIXTURE_DIR)) {
        fs.rmSync(FIXTURE_DIR, { recursive: true, force: true });
    }
}

function writePage(dir, page, meta) {
    fs.writeFileSync(path.join(dir, `${page.file}.md`),
        `# ${page.title}\n\n${page.body}\n`);

    const yaml =
        `meta:
    navtitle: ${page.title}
    title: ${page.title}
    description: ${page.body.slice(0, 60)}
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

    fs.writeFileSync(path.join(FIXTURE_DIR, 'index.md'),
        `# ${FOLDER_SLUG}\n\nIndex page of the navi-access-test folder.\n`);

    fs.writeFileSync(path.join(FIXTURE_DIR, 'index.yaml'),
        `meta:
    navtitle: Navi Access Test
    title: Navi Access Test Folder
    description: Folder used by the user-access navigation tests
    owner: typemill
    author: ''
    allowedrole: manager
    alloweduser: ''
    hide: false
    noindex: false
`);

    writePage(FIXTURE_DIR, PLAIN_PAGE, { allowedrole: '', alloweduser: '' });
    writePage(FIXTURE_DIR, SECRET_PAGE, { allowedrole: SECRET_PAGE.allowedrole, alloweduser: '' });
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
 * Temporarily set (or clear with null) the `folderaccess` value of a user
 * yaml. NOTE: folderaccess uses URL segments without the numeric content
 * prefix (e.g. 'news', not '02-news'). The original file is restored by
 * `teardown` via the settings snapshot.
 */
function setFolderAccess(username, folderaccess) {
    const file = path.join(USERS_DIR, `${username}.yaml`);
    const lines = fs.readFileSync(file, 'utf8').split('\n').filter((l) => !/^folderaccess:/.test(l));
    if (folderaccess) {
        lines.push(`folderaccess: '${folderaccess}'`);
    }
    fs.writeFileSync(file, lines.join('\n'));
}

async function setup(playwright) {
    removeFixture();
    writeFixture();
    const snapshot = backupSettings();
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
    PLAIN_PAGE,
    SECRET_PAGE,
    basicAuthHeader,
    setFolderAccess,
    setup,
    teardown,
};
