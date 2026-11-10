/**
 * Global Playwright setup.
 *
 * Fail fast with a clear message if the live Typemill instance is not
 * reachable. This is preferred over letting every individual test fail with
 * an opaque connection error.
 *
 * Configured via `globalSetup` in `playwright.config.js`.
 */

const http = require('http');
const https = require('https');
const { URL } = require('url');

const BASE_URL = process.env.TYPEMILL_BASE_URL || 'http://localhost/';
const SUBPATH = process.env.TYPEMILL_SUBPATH || '/typemill';

async function pingBaseUrl() {
    // Probe the install's `/api/v1/navigation` endpoint. We don't care
    // about the response body — only that the server is reachable and
    // routes through Slim rather than returning Apache's default 404 page.
    const probe = new URL(SUBPATH + '/api/v1/navigation', BASE_URL).toString();

    await new Promise((resolve, reject) => {
        const transport = probe.startsWith('https') ? https : http;
        const req = transport.get(probe, { timeout: 10_000 }, (res) => {
            // Drain the response to avoid leaking sockets.
            res.resume();
            resolve(res);
        });
        req.on('timeout', () => {
            req.destroy(new Error(`Timeout connecting to ${probe}`));
        });
        req.on('error', reject);
    });
}

module.exports = async () => {
    try {
        await pingBaseUrl();
    } catch (error) {
        throw new Error(
            `Could not reach the live Typemill instance at ${BASE_URL}` +
            `${SUBPATH}/api/v1/navigation.\n` +
            `Set TYPEMILL_BASE_URL (and TYPEMILL_SUBPATH if the install is not mounted at /typemill) and try again.\n` +
            `Underlying error: ${error && error.message ? error.message : error}`,
        );
    }
};
