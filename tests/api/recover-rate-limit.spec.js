/**
 * Regression tests for "no rate limiting on password-recovery endpoints"
 * (tasks/10-version-2-29-2/01-no-rate-limiting-password-recover.md, scope v3 item 5).
 *
 * POST /tm/recover is throttled per IP (1/min) and per email (1/hour) via
 * Storage::timeoutIsOver() with sha256 keys in cache/timer.yaml; throttled
 * requests get the identical generic response and send no mail / rotate no
 * token. POST /tm/reset is throttled per IP (1/min). timeoutIsOver() prunes
 * entries older than 24h and caps the file at 10000 entries.
 *
 * HTTP-level (api project). A fake SMTP server on 127.0.0.1 captures the
 * recovery mails so "no mail sent" can be asserted. cache/timer.yaml is
 * disposable cache and is manipulated directly to simulate elapsed time.
 *
 * settings/settings.yaml and settings/users/* are snapshotted via
 * backupSettings/restoreSettings, so the install is byte-identical afterwards.
 */

const { test, expect } = require('@playwright/test');
const fs = require('fs');
const path = require('path');
const net = require('net');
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

// minimal SMTP server that accepts everything and records DATA payloads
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
    const yaml = fs.readFileSync(userFile(), 'utf8');
    const match = yaml.match(/^email:\s*(.+)$/m);
    if (!match) throw new Error('no email found in ' + userFile());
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

async function postRecover(context, email) {
    // SecurityMiddleware requires an absolute Referer on non-/api/ POSTs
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
            if (match) return match[1];
        }
        await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error('no recovery email with a token arrived at the fake SMTP server');
}

async function settle(ms) {
    await new Promise((r) => setTimeout(r, ms));
}

// cache/ is setgid typemill but server-created files are umask 644, so the
// test user cannot truncate them: unlink first, then recreate group-writable
// (664) so the webserver (www-data, group typemill) can write it again
function writeTimerFile(yaml) {
    fs.rmSync(TIMER_FILE, { force: true });
    fs.writeFileSync(TIMER_FILE, yaml, { mode: 0o664 });
}

// cache/ is disposable: drop our rate-limit keys so other specs cannot throttle us
function clearRateLimitTimers() {
    if (!fs.existsSync(TIMER_FILE)) return;
    const yaml = fs.readFileSync(TIMER_FILE, 'utf8')
        .split('\n')
        .filter((line) => !/^(recoverip_|recovermail_|resetip_)/.test(line))
        .join('\n');
    writeTimerFile(yaml);
}

// simulate that the timers with the given key prefix have expired
function ageTimerKeys(prefix) {
    if (!fs.existsSync(TIMER_FILE)) return;
    const old = Math.floor(Date.now() / 1000) - 90000;
    const yaml = fs.readFileSync(TIMER_FILE, 'utf8')
        .split('\n')
        .map((line) => (line.startsWith(prefix) ? line.replace(/:\s*\d+\s*$/, ': ' + old) : line))
        .join('\n');
    writeTimerFile(yaml);
}

test.describe('rate limiting on password recovery (task 10-01, scope v3 item 5)', () => {
    let backup;
    let smtp;
    let email;

    test.beforeAll(async () => {
        backup = backupSettings();
        smtp = await startFakeSmtp();
        enableRecoverWithFakeSmtp(smtp.port);
        email = registeredEmail();
        clearRateLimitTimers();
    });

    test.afterAll(async () => {
        restoreSettings(backup);
        await new Promise((r) => smtp.server.close(r));
    });

    test('per-IP: immediate second POST /tm/recover sends no mail and does not rotate the token', async ({ playwright }) => {
        const context = await playwright.request.newContext({ baseURL: BASE_URL });
        try {
            clearRateLimitTimers();

            const before = smtp.messages.length;
            const first = await postRecover(context, email);
            expect(first.status()).toBe(200);
            expect(await first.text()).toContain('Check your inbox');
            await waitForRawToken(smtp, before);

            const dateAfterFirst = readYamlValue(userFile(), 'recoverdate');
            const tokenAfterFirst = readYamlValue(userFile(), 'recovertoken');

            const second = await postRecover(context, email);
            expect(second.status()).toBe(200);
            // identical generic response, no token leak
            const body = await second.text();
            expect(body).toContain('Check your inbox');
            expect(body).not.toContain('recovertoken=');

            await settle(400);
            expect(smtp.messages.length).toBe(before + 1); // no second mail
            expect(readYamlValue(userFile(), 'recoverdate')).toBe(dateAfterFirst);
            expect(readYamlValue(userFile(), 'recovertoken')).toBe(tokenAfterFirst);
        } finally {
            await context.dispose();
        }
    });

    test('per-email: same email blocked within the hour even when the IP timer is aged', async ({ playwright }) => {
        const context = await playwright.request.newContext({ baseURL: BASE_URL });
        try {
            clearRateLimitTimers();
            const before = smtp.messages.length;
            await postRecover(context, email); // sets both timers, sends one mail
            await waitForRawToken(smtp, before);
            const dateAfterFirst = readYamlValue(userFile(), 'recoverdate');

            ageTimerKeys('recoverip_'); // IP would be allowed again ...
            const before2 = smtp.messages.length;
            const res = await postRecover(context, email); // ... but the email timer still blocks
            expect(res.status()).toBe(200);
            expect(await res.text()).toContain('Check your inbox');

            await settle(400);
            expect(smtp.messages.length).toBe(before2);
            expect(readYamlValue(userFile(), 'recoverdate')).toBe(dateAfterFirst);
        } finally {
            await context.dispose();
        }
    });

    test('request is allowed again once both timers have expired', async ({ playwright }) => {
        const context = await playwright.request.newContext({ baseURL: BASE_URL });
        try {
            clearRateLimitTimers();
            const before = smtp.messages.length;
            await postRecover(context, email);
            await waitForRawToken(smtp, before);

            ageTimerKeys('recoverip_');
            ageTimerKeys('recovermail_');

            const before2 = smtp.messages.length;
            const res = await postRecover(context, email);
            expect(res.status()).toBe(200);
            await waitForRawToken(smtp, before2); // a new mail was sent
        } finally {
            await context.dispose();
        }
    });

    test('unknown email: identical generic response, throttled as well', async ({ playwright }) => {
        const context = await playwright.request.newContext({ baseURL: BASE_URL });
        try {
            clearRateLimitTimers();
            const unknown = 'nobody-' + Date.now() + '@example.invalid';

            const before = smtp.messages.length;
            const first = await postRecover(context, unknown);
            expect(first.status()).toBe(200);
            const firstBody = await first.text();
            expect(firstBody).toContain('Check your inbox');

            const second = await postRecover(context, unknown);
            expect(second.status()).toBe(200);
            const secondBody = await second.text();
            expect(secondBody).toContain('Check your inbox');

            await settle(400);
            expect(smtp.messages.length).toBe(before); // no mail for unknown address at all

            // generic responses must not differ between registered and unregistered emails
            const generic = await postRecover(context, email).catch(() => null);
            if (generic) {
                expect(await generic.text()).toContain('Check your inbox');
            }
        } finally {
            await context.dispose();
        }
    });

    test('per-IP throttle on POST /tm/reset: second attempt within 60s cannot change the password', async ({ playwright }) => {
        const context = await playwright.request.newContext({ baseURL: BASE_URL });
        try {
            clearRateLimitTimers();

            // first (allowed) reset with a valid, fresh token changes the password
            let rawToken = seedToken(30);
            let formUrl = resetUrl(rawToken);
            const passwordBefore = readYamlValue(userFile(), 'password');
            let post = await context.post(formUrl, {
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
            const passwordAfterFirst = readYamlValue(userFile(), 'password');
            expect(passwordAfterFirst).not.toBe(passwordBefore);

            // second attempt within 60s from the same IP is throttled before the token check
            rawToken = seedToken(30);
            formUrl = resetUrl(rawToken);
            post = await context.post(formUrl, {
                headers: { Referer: formUrl },
                form: {
                    username: credentials.admin.username,
                    recovertoken: rawToken,
                    password: 'OtherPassword456',
                    passwordrepeat: 'OtherPassword456',
                },
                maxRedirects: 0,
            });
            expect(post.status()).toBe(302);
            expect(post.headers()['location'] || '').toContain('/tm/login');
            expect(readYamlValue(userFile(), 'password')).toBe(passwordAfterFirst); // unchanged
        } finally {
            removeYamlKeys(userFile(), ['recovertoken', 'recoverdate']);
            await context.dispose();
        }
    });

    test('timer.yaml is pruned and capped when flooded with stale entries', async ({ playwright }) => {
        const context = await playwright.request.newContext({ baseURL: BASE_URL });
        try {
            // flood the timer file with 10005 entries older than the 24h prune horizon
            const stale = Math.floor(Date.now() / 1000) - 90000;
            const lines = [];
            for (let i = 0; i < 10005; i++) lines.push(`flood_${i}: ${stale}`);
            writeTimerFile(lines.join('\n') + '\n');

            const before = smtp.messages.length;
            const res = await postRecover(context, email);
            expect(res.status()).toBe(200);
            await waitForRawToken(smtp, before); // the request itself was still allowed

            const yaml = fs.readFileSync(TIMER_FILE, 'utf8');
            const entryCount = yaml.split('\n').filter((l) => /:\s*\d+\s*$/.test(l)).length;
            expect(yaml).toContain('recoverip_');
            expect(yaml).not.toContain('flood_0:');
            expect(entryCount).toBeLessThanOrEqual(10001); // 10000 cap + the new entry
        } finally {
            await context.dispose();
        }
    });
});
