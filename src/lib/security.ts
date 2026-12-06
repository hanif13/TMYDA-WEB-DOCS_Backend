// ============================================================
// Shared security helpers: client IP behind Cloudflare/Railway, rate limiters,
// staff login lockout and the password rule.
// ============================================================
import crypto from 'crypto';
import { Request } from 'express';
import rateLimit, { Options } from 'express-rate-limit';

/**
 * Web 1 (member actions) and web 2 (staff login) call this API from their own servers on Vercel,
 * so Cloudflare only sees Vercel's address and every visitor would share one limit. Those servers
 * pass the visitor's address in X-Proxy-Client-IP together with PROXY_SHARED_SECRET; the header is
 * believed only when the secret matches (the same value must be set on Railway and both Vercel projects).
 */
const proxySecret = process.env.PROXY_SHARED_SECRET || '';
/** true once the websites pass the visitor's address (until then they all share Vercel's). */
export const proxyConfigured = proxySecret.length >= 16;
function proxiedIp(req: Request): string | null {
    if (!proxyConfigured) return null;
    const s = req.headers['x-proxy-secret'], ip = req.headers['x-proxy-client-ip'];
    if (typeof s !== 'string' || typeof ip !== 'string' || !ip || ip.length > 64) return null;
    const a = crypto.createHash('sha256').update(s).digest(), b = crypto.createHash('sha256').update(proxySecret).digest();
    return crypto.timingSafeEqual(a, b) ? ip.trim() : null;
}

/**
 * The visitor's IP. api-docs.fityatulhaq.org is proxied by Cloudflare, which sets
 * CF-Connecting-IP (and overwrites any value a client sends); otherwise use the socket address.
 * Without this every request looks like it comes from the proxy and all visitors share one limit.
 */
export function clientIp(req: Request): string {
    const proxied = proxiedIp(req);
    if (proxied) return proxied;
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

/**
 * One cap for everybody together (not per visitor). Used on the routes that send email, so a
 * script cycling through addresses cannot use up the daily mail quota (Apps Script ≈ 100/day).
 */
export function globalLimiter(opts: { windowMs: number; max: number; message?: string }) {
    return rateLimit({
        windowMs: opts.windowMs,
        limit: opts.max,
        standardHeaders: true,
        legacyHeaders: false,
        keyGenerator: () => 'all',
        validate: { xForwardedForHeader: false, trustProxy: false, keyGeneratorIpFallback: false },
        message: { error: opts.message ?? 'ขณะนี้มีผู้ใช้งานจำนวนมาก กรุณาลองใหม่ภายหลัง' },
    });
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

// ─── Links typed by website admins ────────────────────────────
// Web 1 puts these into href/src. Only web links, mail, phone and LINE are accepted (no javascript:, data: …).
const LINK_KEY = /(url|urls|href|link|links|facebook|youtube|tiktok|instagram)$/i;
const SAFE_SCHEME = new Set(['http', 'https', 'mailto', 'tel', 'line']);

/** The first unsafe link inside a request body (any depth), or null. */
export function unsafeLink(body: unknown, depth = 0): string | null {
    if (depth > 8 || !body || typeof body !== 'object') return null;
    for (const [k, v] of Object.entries(body as Record<string, unknown>)) {
        const values = LINK_KEY.test(k) ? (Array.isArray(v) ? v : [v]) : [];
        for (const x of values) {
            if (typeof x !== 'string') continue;
            const s = x.replace(/[\u0000- \u007f-\u009f]/g, '');   // browsers ignore these inside a scheme
            const m = /^([a-z][a-z0-9+.-]*):/i.exec(s);
            if (m && !SAFE_SCHEME.has(m[1].toLowerCase())) return x.slice(0, 80);
        }
        const bad = typeof v === 'object' ? unsafeLink(v, depth + 1) : null;
        if (bad) return bad;
    }
    return null;
}

/** Express middleware: refuse writes that carry an unsafe link. */
export function rejectUnsafeLinks(req: Request, res: import('express').Response, next: import('express').NextFunction) {
    if (req.method === 'GET') return next();
    const bad = unsafeLink(req.body);
    if (bad) return res.status(400).json({ error: `ลิงก์ไม่ถูกต้อง: "${bad}" — ใช้ได้เฉพาะลิงก์ที่ขึ้นต้นด้วย https://, http://, mailto:, tel: หรือลิงก์ในเว็บ (/...)` });
    next();
}
