/**
 * Regression tests for "recovery token stored in plaintext at rest"
 * (tasks/09-version-2-29-1/07-plaintext-recovery-token-at-rest.md).
 *
 * The user YAML must only ever contain sha256(rawToken); the raw token lives
 * solely in the emailed reset link. The three tests below cover:
 *   1. hash-at-rest on issuing (and that the stored value is NOT a usable token)
 *   2. end-to-end happy path with the emailed raw token
 *   3. legacy plaintext tokens are invalidated (migration behaviour)
 *
 * HTTP-level (api project). Mail cannot actually be delivered in the test
 * environment (no sendmail), and the controller only persists the token after
 * a successful send — so these tests run a minimal fake SMTP server on
 * 127.0.0.1 and point `mailsmtp`/`mailhost`/`mailport` at it. The fake server
 * also captures the outgoing message, which is how the raw token from the
 * emailed link is obtained.
 *
 * `settings/settings.yaml` and `settings/users/*` are snapshotted via
 * backupSettings/restoreSettings, so the install (including the admin
 * password changed in test 2) is byte-identical afterwards.
 */

const { test, expect } = require('@playwright/test');
const fs = require('fs');
const path = require('path');
const net = require('net');
const crypto = require('crypto');
const credentials = require('../fixtures/credentials');
const { backupSettings, restoreSettings, SETTINGS_DIR, SETTINGS_FILE, USERS_DIR } = require('../fixtures/instance');

const BASE_URL = process.env.TYPEMILL_BASE_URL || 'http://localhost/';
const NEW_PASSWORD = 'NewTestPassword123';
const TIMER_FILE = path.join(require('../fixtures/instance').REPO_ROOT, 'cache', 'timer.yaml');

// cache/ is setgid typemill but server-created files are umask 644, so the
// test user cannot truncate them: unlink first, then recreate group-writable
function writeTimerFile(yaml) {
    fs.rmSync(TIMER_FILE, { force: true });
    fs.writeFileSync(TIMER_FILE, yaml, { mode: 0o664 });
}

// cache/ is disposable: drop the rate-limit keys (task 10-01) so repeated
// recovery requests in this spec are not throttled between tests
function clearRateLimitTimers() {
    if (!fs.existsSync(TIMER_FILE)) return;
    const yaml = fs.readFileSync(TIMER_FILE, 'utf8')
        .split('\n')
        .filter((line) => !/^(recoverip_|recovermail_|resetip_)/.test(line))
        .join('\n');
    writeTimerFile(yaml);
}

function setSetting(yaml, key, value) {
    const re = new RegExp('^' + key + ':.*$', 'm');
    if (re.test(yaml)) {
        return yaml.replace(re, `${key}: ${value}`);
    }
    return yaml + `\n${key}: ${value}\n`;
}

function enableRecoverWithFakeSmtp(port) {
    let yaml = fs.readFileSync(SETTINGS_FILE, 'utf8');
    const origin = new URL(BASE_URL).origin;
    yaml = setSetting(yaml, 'recoverpw', 'true');
    yaml = setSetting(yaml, 'fqdn', origin);
    yaml = setSetting(yaml, 'mailfrom', 'typemill-test@example.invalid');
    yaml = setSetting(yaml, 'mailsmtp', 'true');
    yaml = setSetting(yaml, 'mailhost', '127.0.0.1');
    yaml = setSetting(yaml, 'mailport', String(port));
    fs.writeFileSync(SETTINGS_FILE, yaml);
}

/**
 * Minimal SMTP server that accepts everything and records DATA payloads.
 * Returns { server, port, messages } where messages is an array of raw
 * RFC822 payloads in arrival order.
 */
function startFakeSmtp() {
    const messages = [];
    const server = net.createServer((socket) => {
        let buffer = '';
        let inData = false;
        let dataBuf = '';
        socket.write('220 fake-smtp ESMTP ready\r\n');
        socket.on('data', (chunk) => {
            buffer += chunk.toString('utf8');
            let idx;
            while ((idx = buffer.indexOf('\r\n')) !== -1) {
                const line = buffer.slice(0, idx);
                buffer = buffer.slice(idx + 2);
                if (inData) {
                    if (line === '.') {
                        inData = false;
                        messages.push(dataBuf);
                        dataBuf = '';
                        socket.write('250 OK queued\r\n');
                    } else {
                        dataBuf += line + '\r\n';
                    }
                    continue;
                }
                const cmd = line.split(/[ :]/)[0].toUpperCase();
                if (cmd === 'EHLO' || cmd === 'HELO') {
                    socket.write('250-localhost\r\n250 8BITMIME\r\n');
                } else if (cmd === 'DATA') {
                    inData = true;
                    socket.write('354 End data with <CR><LF>.<CR><LF>\r\n');
                } else if (cmd === 'QUIT') {
                    socket.write('221 Bye\r\n');
                    socket.end();
                } else {
                    socket.write('250 OK\r\n');
                }
            }
        });
        socket.on('error', () => {});
    });
    return new Promise((resolve) => {
        server.listen(0, '127.0.0.1', () => {
            resolve({ server, port: server.address().port, messages });
        });
    });
}

function registeredEmail() {
    const userFile = path.join(USERS_DIR, credentials.admin.username + '.yaml');
    const yaml = fs.readFileSync(userFile, 'utf8');
    const match = yaml.match(/^email:\s*(.+)$/m);
    if (!match) {
        throw new Error(`no email found in ${userFile}`);
    }
    return match[1].trim();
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

async function postRecover(context, email) {
    // SecurityMiddleware requires an absolute Referer on non-/api/ POSTs.
    const url = new URL(credentials.url('/tm/recover'), BASE_URL).href;
    return context.post(url, {
        headers: { Referer: url },
        form: { email },
    });
}

async function waitForRawToken(smtp, messageCountBefore) {
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
        if (smtp.messages.length > messageCountBefore) {
            const body = smtp.messages[smtp.messages.length - 1];
            const match = body.match(/recovertoken=([a-f0-9]{64})/);
            if (match) {
                return match[1];
            }
        }
        await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error('no recovery email with a token arrived at the fake SMTP server');
}

function resetUrl(username, token) {
    return new URL(
        credentials.url('/tm/reset') + '?username=' + encodeURIComponent(username) + '&recovertoken=' + token,
        BASE_URL
    ).href;
}

function scanDirFor(dir, needle) {
    for (const entry of fs.readdirSync(dir)) {
        const full = path.join(dir, entry);
        const stat = fs.statSync(full);
        if (stat.isDirectory()) {
            if (scanDirFor(full, needle)) return true;
        } else if (fs.readFileSync(full, 'utf8').includes(needle)) {
            return true;
        }
    }
    return false;
}

test.describe('recovery token hash at rest (task 09-07)', () => {
    let backup;
    let smtp;
    let email;

    test.beforeAll(async () => {
        backup = backupSettings();
        smtp = await startFakeSmtp();
        enableRecoverWithFakeSmtp(smtp.port);
        email = registeredEmail();
    });

    test.afterAll(async () => {
        restoreSettings(backup);
        await new Promise((r) => smtp.server.close(r));
    });

    test.beforeEach(() => {
        clearRateLimitTimers();
    });

    test('issuing stores only sha256(token) and the stored value is not a usable token', async ({ playwright }) => {
        const context = await playwright.request.newContext({ baseURL: BASE_URL });
        try {
            const before = smtp.messages.length;
            const response = await postRecover(context, email);
            expect(response.status()).toBe(200);

            const rawToken = await waitForRawToken(smtp, before);

            const stored = readYamlValue(userFile(), 'recovertoken');
            expect(stored).toMatch(/^[a-f0-9]{64}$/);
            expect(stored).not.toBe(rawToken);
            expect(crypto.createHash('sha256').update(rawToken).digest('hex')).toBe(stored);

            // the raw token must not exist anywhere at rest under settings/
            expect(scanDirFor(SETTINGS_DIR, rawToken)).toBe(false);

            // regression core: with plaintext storage the stored value WOULD be
            // accepted as the token; now it must be rejected
            const res = await context.get(resetUrl(credentials.admin.username, stored), { maxRedirects: 0 });
            expect(res.status()).toBe(302);
            expect(res.headers()['location'] || '').toContain('/tm/login');
        } finally {
            await context.dispose();
        }
    });

    test('end-to-end: emailed raw token opens the form, resets the password, and is consumed', async ({ playwright }) => {
        const context = await playwright.request.newContext({ baseURL: BASE_URL });
        try {
            const before = smtp.messages.length;
            await postRecover(context, email);
            const rawToken = await waitForRawToken(smtp, before);

            // GET reset form with the raw token from the email link
            const formUrl = resetUrl(credentials.admin.username, rawToken);
            const form = await context.get(formUrl);
            expect(form.status()).toBe(200);
            expect(await form.text()).toContain('name="recovertoken"');

            // POST the new password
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

            // login with the new password must succeed (failure redirects back to /tm/login)
            const loginUrl = new URL(credentials.url('/tm/login'), BASE_URL).href;
            const login = await context.post(loginUrl, {
                headers: { Referer: loginUrl },
                form: { username: credentials.admin.username, password: NEW_PASSWORD },
                maxRedirects: 0,
            });
            expect(login.status()).toBe(302);
            expect(login.headers()['location'] || '').not.toContain('/tm/login');

            // token and date are cleared from the user yaml
            const yaml = fs.readFileSync(userFile(), 'utf8');
            expect(yaml).not.toMatch(/^recovertoken:/m);
            expect(yaml).not.toMatch(/^recoverdate:/m);
        } finally {
            await context.dispose();
        }
    });

    test('legacy plaintext token in the user yaml is rejected (migration)', async ({ playwright }) => {
        const context = await playwright.request.newContext({ baseURL: BASE_URL });
        try {
            // simulate a token stored by the old (plaintext) code
            const legacyToken = crypto.randomBytes(32).toString('hex');
            removeYamlKeys(userFile(), ['recovertoken', 'recoverdate']);
            const now = new Date().toISOString().slice(0, 19).replace('T', ' ');
            fs.appendFileSync(userFile(), `recovertoken: ${legacyToken}\nrecoverdate: ${now}\n`);

            const passwordBefore = readYamlValue(userFile(), 'password');

            const res = await context.get(resetUrl(credentials.admin.username, legacyToken), { maxRedirects: 0 });
            expect(res.status()).toBe(302);
            expect(res.headers()['location'] || '').toContain('/tm/login');

            const formUrl = resetUrl(credentials.admin.username, legacyToken);
            const post = await context.post(formUrl, {
                headers: { Referer: formUrl },
                form: {
                    username: credentials.admin.username,
                    recovertoken: legacyToken,
                    password: NEW_PASSWORD,
                    passwordrepeat: NEW_PASSWORD,
                },
                maxRedirects: 0,
            });
            expect(post.status()).toBe(302);
            expect(post.headers()['location'] || '').toContain('/tm/login');

            // password must be untouched
            expect(readYamlValue(userFile(), 'password')).toBe(passwordBefore);
        } finally {
            removeYamlKeys(userFile(), ['recovertoken', 'recoverdate']);
            await context.dispose();
        }
    });
});
