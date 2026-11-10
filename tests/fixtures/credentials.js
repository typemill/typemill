/**
 * Shared credentials for the local Typemill test instance.
 *
 * All standard test users share the password `password` (see
 * `settings/users/*.yaml`). The admin user is `trendschau` because that is the
 * role granted in every legacy suite. Override via env vars when running
 * against a different instance.
 */
module.exports = {
    admin: {
        username: process.env.TYPEMILL_TEST_USER || 'trendschau',
        password: process.env.TYPEMILL_TEST_PASSWORD || 'password',
    },
};

/**
 * The install subpath under which Typemill is mounted. Most local dev
 * setups use `/typemill`. Override with `TYPEMILL_SUBPATH` for other setups.
 */
module.exports.SUBPATH = process.env.TYPEMILL_SUBPATH || '/typemill';

/**
 * Build an absolute URL inside the install. Centralises the subpath knowledge
 * so specs never hardcode `/typemill/...`.
 */
module.exports.url = function url(path = '') {
    const sub = module.exports.SUBPATH;
    if (!path) return sub;
    if (path.startsWith('/')) return sub + path;
    return sub + '/' + path;
};
