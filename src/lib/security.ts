// ============================================================
// Shared security helpers: client IP behind Cloudflare/Railway, rate limiters,
// staff login lockout and the password rule.
// ============================================================
import { Request } from 'express';
import rateLimit, { Options } from 'express-rate-limit';

/**
 * The visitor's IP. api-docs.fityatulhaq.org is proxied by Cloudflare, which sets
 * CF-Connecting-IP (and overwrites any value a client sends); otherwise use the socket address.
 * Without this every request looks like it comes from the proxy and all visitors share one limit.
 */
export function clientIp(req: Request): string {
    const cf = req.headers['cf-connecting-ip'];
    if (typeof cf === 'string' && cf.length <= 64) return cf;
    return req.socket.remoteAddress || 'unknown';
}

/** express-rate-limit keyed on the real client IP (plus an optional extra key, e.g. the account). */
export function limiter(opts: { windowMs: number; max: number; message?: string; extraKey?: (req: Request) => string; skipSuccessfulRequests?: boolean }) {
    const o: Partial<Options> = {
        windowMs: opts.windowMs,
        limit: opts.max,
        standardHeaders: true,
        legacyHeaders: false,
        skipSuccessfulRequests: opts.skipSuccessfulRequests ?? false,
        keyGenerator: req => `${clientIp(req)}|${opts.extraKey?.(req) ?? ''}`,
        // the key does not use req.ip, so the proxy-header checks do not apply
        validate: { xForwardedForHeader: false, trustProxy: false, keyGeneratorIpFallback: false },
        message: { error: opts.message ?? 'ทำรายการบ่อยเกินไป กรุณารอสักครู่แล้วลองใหม่' },
    };
    return rateLimit(o);
}

// ─── Staff (เว็บ 2) login lockout ─────────────────────────────
// 5 wrong passwords for one username → that username is locked for 15 minutes.
// In memory: the backend runs as a single instance; a restart simply clears the counters.
const LOCK_AFTER = 5;
const LOCK_MS = 15 * 60_000;
const failures = new Map<string, { count: number; until: number }>();

export function staffLockedFor(username: string): number {
    const f = failures.get(username.toLowerCase());
    if (!f || f.until <= Date.now()) return 0;
    return Math.ceil((f.until - Date.now()) / 60_000);
}
export function staffLoginFailed(username: string) {
    const key = username.toLowerCase();
    const f = failures.get(key);
    const count = (f && f.until <= Date.now() && f.count >= LOCK_AFTER ? 0 : f?.count ?? 0) + 1;
    failures.set(key, { count, until: count >= LOCK_AFTER ? Date.now() + LOCK_MS : 0 });
    if (failures.size > 10_000) failures.clear(); // never grows without bound
}
export function staffLoginSucceeded(username: string) {
    failures.delete(username.toLowerCase());
}

// ─── Password rule (staff accounts) ───────────────────────────
/** null = acceptable; otherwise the reason (Thai). Same rule as website members: 8+ chars, letters and digits. */
export function passwordProblem(pw: unknown): string | null {
    if (typeof pw !== 'string' || pw.length < 8) return 'รหัสผ่านต้องมีอย่างน้อย 8 ตัวอักษร';
    if (pw.length > 128) return 'รหัสผ่านยาวเกินไป (ไม่เกิน 128 ตัวอักษร)';
    if (!/[A-Za-z]/.test(pw) || !/\d/.test(pw)) return 'รหัสผ่านต้องมีทั้งตัวอักษรและตัวเลข';
    return null;
}
