"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.safeRedirectUrl = safeRedirectUrl;
exports.navigateToClient = navigateToClient;
exports.safeExternalHref = safeExternalHref;
const LOOPBACK_HOSTS = new Set(['127.0.0.1', '[::1]', 'localhost']);
function parseAbsolute(raw) {
    if (typeof raw !== 'string' || !raw)
        return null;
    if (/[\u0000-\u0020\u007f]/.test(raw))
        return null;
    try {
        return new URL(raw);
    }
    catch {
        return null;
    }
}
function safeRedirectUrl(raw) {
    const url = parseAbsolute(raw);
    if (!url || url.username || url.password)
        return null;
    if (url.protocol === 'https:')
        return url.toString();
    if (url.protocol === 'http:' && LOOPBACK_HOSTS.has(url.hostname))
        return url.toString();
    return null;
}
function navigateToClient(raw) {
    const target = safeRedirectUrl(raw);
    if (!target)
        throw new Error('Refusing to redirect: the address is not an allowed redirect URI');
    window.location.href = target;
}
function safeExternalHref(raw) {
    const url = parseAbsolute(raw);
    if (!url || url.protocol !== 'https:' || url.username || url.password)
        return null;
    return url.toString();
}
//# sourceMappingURL=safeUrl.js.map