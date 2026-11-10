/**
 * Instance-level helpers for tests that mutate the live Typemill installation.
 *
 * Settings-mutating e2e tests must call `backupSettings()` in `beforeAll`
 * and `restoreSettings()` in `afterAll` so the installation is left
 * byte-identical even when a test fails mid-flight.
 *
 * The destructive `resetSetup` task from the old Cypress suite is intentionally
 * NOT ported here. It deletes `settings/users/` and `settings/settings.yaml`
 * from the live instance and is unsafe to run against a real installation.
 */

const fs = require('fs');
const path = require('path');
const os = require('os');

const REPO_ROOT = path.resolve(__dirname, '..', '..');

const SETTINGS_DIR = path.join(REPO_ROOT, 'settings');
const SETTINGS_FILE = path.join(SETTINGS_DIR, 'settings.yaml');
const USERS_DIR = path.join(SETTINGS_DIR, 'users');

/**
 * Snapshot `settings/settings.yaml` and `settings/users/*` into a temporary
 * directory. Returns the directory path so the caller can pass it back to
 * `restoreSettings`.
 */
function backupSettings() {
    const backupDir = fs.mkdtempSync(path.join(os.tmpdir(), 'typemill-test-backup-'));

    if (fs.existsSync(SETTINGS_FILE)) {
        fs.copyFileSync(SETTINGS_FILE, path.join(backupDir, 'settings.yaml'));
    }

    if (fs.existsSync(USERS_DIR)) {
        const usersBackup = path.join(backupDir, 'users');
        fs.mkdirSync(usersBackup, { recursive: true });
        for (const entry of fs.readdirSync(USERS_DIR)) {
            const src = path.join(USERS_DIR, entry);
            const dest = path.join(usersBackup, entry);
            const stat = fs.statSync(src);
            if (stat.isFile()) {
                fs.copyFileSync(src, dest);
            } else if (stat.isDirectory()) {
                copyDirSync(src, dest);
            }
        }
    }

    return backupDir;
}

/**
 * Restore the snapshot created by `backupSettings` and clean it up.
 */
function restoreSettings(backupDir) {
    if (!backupDir || !fs.existsSync(backupDir)) {
        return;
    }

    const settingsBackup = path.join(backupDir, 'settings.yaml');
    if (fs.existsSync(settingsBackup)) {
        fs.copyFileSync(settingsBackup, SETTINGS_FILE);
    }

    const usersBackup = path.join(backupDir, 'users');
    if (fs.existsSync(usersBackup)) {
        // Start from a clean slate - drop anything a test might have added.
        if (fs.existsSync(USERS_DIR)) {
            for (const entry of fs.readdirSync(USERS_DIR)) {
                fs.rmSync(path.join(USERS_DIR, entry), { recursive: true, force: true });
            }
        } else {
            fs.mkdirSync(USERS_DIR, { recursive: true });
        }
        for (const entry of fs.readdirSync(usersBackup)) {
            const src = path.join(usersBackup, entry);
            const dest = path.join(USERS_DIR, entry);
            const stat = fs.statSync(src);
            if (stat.isFile()) {
                fs.copyFileSync(src, dest);
            } else if (stat.isDirectory()) {
                copyDirSync(src, dest);
            }
        }
    }

    fs.rmSync(backupDir, { recursive: true, force: true });
}

function copyDirSync(src, dest) {
    fs.mkdirSync(dest, { recursive: true });
    for (const entry of fs.readdirSync(src)) {
        const srcEntry = path.join(src, entry);
        const destEntry = path.join(dest, entry);
        const stat = fs.statSync(srcEntry);
        if (stat.isDirectory()) {
            copyDirSync(srcEntry, destEntry);
        } else if (stat.isFile()) {
            fs.copyFileSync(srcEntry, destEntry);
        }
    }
}

module.exports = {
    REPO_ROOT,
    SETTINGS_DIR,
    SETTINGS_FILE,
    USERS_DIR,
    backupSettings,
    restoreSettings,
};
