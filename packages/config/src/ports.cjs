/** Shared by application code and launch scripts that run before TypeScript is built. */
const PORTS = Object.freeze({
    WEB: 3000,
    API: 52416,
    POSTGRES: 5432,
    REDIS: 6379,
});

/** @param {string | undefined} value */
function parsePort(value) {
    const text = value?.trim() ?? '';
    if (!/^\d+$/.test(text)) return undefined;
    const port = Number(text);
    return port > 0 && port <= 65535 ? port : undefined;
}

/**
 * Prefer the configured web port, then the port written in the app URL.
 * Match the authority so a numeric URL path does not become the listen port.
 * @param {string | undefined} configured
 * @param {string | undefined} appUrl
 */
function resolveWebPort(configured, appUrl) {
    const portInUrl = /^https?:\/\/[^/?#]*:(\d+)(?:[/?#]|$)/i.exec(appUrl?.trim() ?? '')?.[1];
    return parsePort(configured) ?? parsePort(portInUrl) ?? PORTS.WEB;
}

module.exports = { PORTS, resolveWebPort };
