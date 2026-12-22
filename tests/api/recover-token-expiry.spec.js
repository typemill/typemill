/**
 * Regression tests for "recovery link validity reduced from 24h to 1h"
 * (tasks/10-version-2-29-2/01-no-rate-limiting-password-recover.md, scope v3 item 1:
 * DateInterval('P1D') -> DateInterval('PT1H') in ControllerWebRecover).
 *
 * A reset link must open the form when recoverdate is younger than 1 hour and
 * be rejected (token + date cleared server-side, password untouched) when older.
 *
 * HTTP-level (api project). The token is seeded directly into the user yaml as
 * sha256(rawToken) at rest, so no SMTP server is needed; only `recoverpw` must
 * be enabled for the /tm/reset routes to exist.
 *
 * settings/settings.yaml and settings/users/* are snapshotted via
 * backupSettings/restoreSettings, so the install is byte-identical afterwards.
 */

const { test, expect } = require('@playwright/test');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const credentials = require('../fixtures/credentials');
const { backupSettings, restoreSettings, REPO_ROOT, SETTINGS_FILE, USERS_DIR } = require('../fixtures/instance');

const BASE_URL = process.env.TYPEMILL_BASE_URL || 'http://localhost/';
const TIMER_FILE = path.join(REPO_ROOT, 'cache', 'timer.yaml');
const NEW_PASSWORD = 'NewTestPassword123';

function setSetting(yaml, key, value) {
    const re = new RegExp('^' + key + ':.*$', 'm');
    if (re.test(yaml)) {
        return yaml.replace(re, `${key}: ${value}`);
    }
    return yaml + `\n${key}: ${value}\n`;
}

function userFile() {
    return path.join(USERS_DIR, credentials.admin.username + '.yaml');
}

function readYamlValue(file, key) {
    const match = fs.readFileSync(file, 'utf8').match(new RegExp('^' + key + ':\\s*(.+)$', 'm'));
    return match ? match[1].trim() : null;
}

function removeYamlKeys(file, keys) {
    let yaml = fs.readFileSync(file, 'utf8');
    for (const key of keys) {
        yaml = yaml.replace(new RegExp('^' + key + ':.*$\\n?', 'm'), '');
    }
    fs.writeFileSync(file, yaml);
}

// seed the user yaml like the controller would: sha256(rawToken) at rest + recoverdate
function seedToken(ageMinutes) {
    const rawToken = crypto.randomBytes(32).toString('hex');
    const stored = crypto.createHash('sha256').update(rawToken).digest('hex');
    const date = new Date(Date.now() - ageMinutes * 60 * 1000).toISOString().slice(0, 19).replace('T', ' ');
    removeYamlKeys(userFile(), ['recovertoken', 'recoverdate']);
    // quote the date: unquoted, Symfony YAML parses it as a unix timestamp int
    fs.appendFileSync(userFile(), `recovertoken: ${stored}\nrecoverdate: '${date}'\n`);
    return rawToken;
}

function resetUrl(token) {
    return new URL(
        credentials.url('/tm/reset') + '?username=' + encodeURIComponent(credentials.admin.username) + '&recovertoken=' + token,
        BASE_URL
    ).href;
}

// cache/ is setgid typemill but server-created files are umask 644, so the
// test user cannot truncate them: unlink first, then recreate group-writable
function writeTimerFile(yaml) {
    fs.rmSync(TIMER_FILE, { force: true });
    fs.writeFileSync(TIMER_FILE, yaml, { mode: 0o664 });
}

// cache/ is disposable; drop our rate-limit keys so other specs cannot throttle us
function clearRateLimitTimers() {
    if (!fs.existsSync(TIMER_FILE)) return;
    const yaml = fs.readFileSync(TIMER_FILE, 'utf8')
        .split('\n')
        .filter((line) => !/^(recoverip_|recovermail_|resetip_)/.test(line))
        .join('\n');
    writeTimerFile(yaml);
}

test.describe('recovery link expires after 1 hour (task 10-01, scope v3 item 1)', () => {
    let backup;

    test.beforeAll(() => {
        backup = backupSettings();
        let yaml = fs.readFileSync(SETTINGS_FILE, 'utf8');
        yaml = setSetting(yaml, 'recoverpw', 'true');
        fs.writeFileSync(SETTINGS_FILE, yaml);
        clearRateLimitTimers();
    });

    test.afterAll(() => {
        restoreSettings(backup);
    });

    test('link younger than 1 hour (30min) opens the reset form', async ({ playwright }) => {
        const context = await playwright.request.newContext({ baseURL: BASE_URL });
        try {
            const rawToken = seedToken(30);
            const res = await context.get(resetUrl(rawToken));
            expect(res.status()).toBe(200);
            expect(await res.text()).toContain('name="recovertoken"');
        } finally {
            removeYamlKeys(userFile(), ['recovertoken', 'recoverdate']);
            await context.dispose();
        }
    });

    test('link older than 1 hour (2h) is rejected on GET and token+date are cleared', async ({ playwright }) => {
        const context = await playwright.request.newContext({ baseURL: BASE_URL });
        try {
            const rawToken = seedToken(120);
            const res = await context.get(resetUrl(rawToken), { maxRedirects: 0 });
            expect(res.status()).toBe(302);
            expect(res.headers()['location'] || '').toContain('/tm/login');

            const yaml = fs.readFileSync(userFile(), 'utf8');
            expect(yaml).not.toMatch(/^recovertoken:/m);
            expect(yaml).not.toMatch(/^recoverdate:/m);
        } finally {
            removeYamlKeys(userFile(), ['recovertoken', 'recoverdate']);
            await context.dispose();
        }
    });

    test('POST /tm/reset with a link older than 1 hour does not change the password', async ({ playwright }) => {
        const context = await playwright.request.newContext({ baseURL: BASE_URL });
        try {
            clearRateLimitTimers(); // do not let the per-IP throttle mask the expiry branch
            const rawToken = seedToken(120);
            const passwordBefore = readYamlValue(userFile(), 'password');

            const formUrl = resetUrl(rawToken);
            const post = await context.post(formUrl, {
                headers: { Referer: formUrl },
                form: {
                    username: credentials.admin.username,
                    recovertoken: rawToken,
                    password: NEW_PASSWORD,
                    passwordrepeat: NEW_PASSWORD,
                },
                maxRedirects: 0,
            });
            expect(post.status()).toBe(302);
            expect(post.headers()['location'] || '').toContain('/tm/login');

            expect(readYamlValue(userFile(), 'password')).toBe(passwordBefore);
            const yaml = fs.readFileSync(userFile(), 'utf8');
            expect(yaml).not.toMatch(/^recovertoken:/m);
            expect(yaml).not.toMatch(/^recoverdate:/m);
        } finally {
            removeYamlKeys(userFile(), ['recovertoken', 'recoverdate']);
            await context.dispose();
        }
    });
});
