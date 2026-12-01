/**
 * Fixture helper for the media-delete API tests
 * (tasks/10-planned/03-delete-file-restrictions.md, 04-delete-user-images.md,
 * 05-delete-user-media.md).
 *
 * Creates temporary media assets on the live instance:
 *
 *   - `media/files/zz-pw-test-file.txt`      → deletable fixture file
 *   - `media/files/zz-pw-restricted.txt`     → used for the download-restriction test
 *   - `media/{live,thumbs,original}/zz-pw-test-image.webp` → copies of an
 *     existing image, so DELETE /api/v1/image can be tested without
 *     touching the demo assets
 *
 * `media/files/filerestrictions.yaml` is snapshotted on setup and restored
 * on teardown, because the download-restriction test writes to it via the
 * editor API (POST /api/v1/filerestrictions).
 *
 * Users: all passwords are `password`. `contributor` has no `apiaccess`, so
 * it is authenticated via a session login (POST /tm/login); `editor` has
 * `apiaccess: true` and is authenticated via HTTP Basic auth.
 */

const fs = require('fs');
const path = require('path');
const credentials = require('./credentials');
const { REPO_ROOT } = require('./instance');

const FILE_NAME = 'zz-pw-test-file.txt';
const RESTRICTED_NAME = 'zz-pw-restricted.txt';
const IMAGE_NAME = 'zz-pw-test-image.webp';
const RESTRICTIONS_FILE = path.join(REPO_ROOT, 'media', 'files', 'filerestrictions.yaml');

const MEDIA_FILES = path.join(REPO_ROOT, 'media', 'files');
const IMAGE_VARIANTS = ['live', 'thumbs', 'original'].map((folder) =>
    path.join(REPO_ROOT, 'media', folder, IMAGE_NAME));

const SOURCE_IMAGE = path.join(REPO_ROOT, 'media', 'live', 'chatgpt-typemill-dummy-wide.webp');

const contributor = { username: 'contributor', password: 'password' };
const editor = { username: 'editor', password: 'password' };

function basicAuthHeader(user) {
    return {
        Authorization: 'Basic ' + Buffer.from(`${user.username}:${user.password}`).toString('base64'),
    };
}

function apiHeaders(user) {
    return {
        ...basicAuthHeader(user),
        'X-Session-Auth': 'true',
        'Content-Type': 'application/json',
    };
}

/**
 * Session login (the path the advisories use). The contributor user has no
 * `apiaccess`, so HTTP Basic auth is not available for it. The returned
 * request context carries the `typemill-session` cookie; API calls still
 * need the `X-Session-Auth: true` header.
 */
async function sessionContext(playwright, user) {
    const baseURL = process.env.TYPEMILL_BASE_URL || 'http://localhost/';
    const context = await playwright.request.newContext({ baseURL });
    const loginUrl = new URL(credentials.url('/tm/login'), baseURL).toString();
    const response = await context.post(loginUrl, {
        headers: { Referer: loginUrl },
        form: { username: user.username, password: user.password },
    });
    if (new URL(response.url()).pathname.includes('/tm/login')) {
        throw new Error(`session login failed for ${user.username}`);
    }
    return context;
}

function fileExists(name) {
    return fs.existsSync(path.join(MEDIA_FILES, name));
}

function imageVariantsExist() {
    return IMAGE_VARIANTS.filter((p) => fs.existsSync(p));
}

function writeFixture() {
    fs.writeFileSync(path.join(MEDIA_FILES, FILE_NAME), 'fixture file for delete tests\n');
    fs.writeFileSync(path.join(MEDIA_FILES, RESTRICTED_NAME), 'fixture file for download-restriction tests\n');
    for (const target of IMAGE_VARIANTS) {
        fs.copyFileSync(SOURCE_IMAGE, target);
    }
}

function removeFixture() {
    for (const name of [FILE_NAME, RESTRICTED_NAME]) {
        fs.rmSync(path.join(MEDIA_FILES, name), { force: true });
    }
    for (const target of IMAGE_VARIANTS) {
        fs.rmSync(target, { force: true });
    }
}

function setup() {
    removeFixture();
    writeFixture();
    const restrictionsSnapshot = fs.existsSync(RESTRICTIONS_FILE)
        ? fs.readFileSync(RESTRICTIONS_FILE)
        : null;
    return { restrictionsSnapshot };
}

function teardown(handle) {
    removeFixture();
    if (!handle) {
        return;
    }
    if (handle.restrictionsSnapshot === null) {
        fs.rmSync(RESTRICTIONS_FILE, { force: true });
    } else {
        fs.writeFileSync(RESTRICTIONS_FILE, handle.restrictionsSnapshot);
    }
}

module.exports = {
    FILE_NAME,
    RESTRICTED_NAME,
    IMAGE_NAME,
    contributor,
    editor,
    basicAuthHeader,
    apiHeaders,
    sessionContext,
    fileExists,
    imageVariantsExist,
    setup,
    teardown,
};
