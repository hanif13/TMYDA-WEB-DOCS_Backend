// Live updates for the public website (เว็บ 1).
// When anything shown on web 1 is changed in web 2 (news, announcements, banners, content, settings,
// registry documents, committee, webboard posts), web 1 must show it at once:
//   1. web 1's server cache is cleared  → POST {PUBLIC_SITE_URL}/api/revalidate (secret: PROXY_SHARED_SECRET)
//   2. every open web 1 page is told    → Server-Sent Events on GET /api/public/live; the page re-renders itself
// Changes inside one short window are sent as one update.
import type { NextFunction, Request, Response } from 'express';

const SITE_URL = (process.env.SITE_REVALIDATE_URL || `${(process.env.PUBLIC_SITE_URL || 'http://localhost:3100').replace(/\/$/, '')}/api/revalidate`);
const SECRET = process.env.PROXY_SHARED_SECRET || '';
const MAX_CLIENTS = 5000;

let version = String(Date.now());
const clients = new Set<Response>();
let timer: NodeJS.Timeout | null = null;

/** Clears web 1's cache. In production web 1 only accepts the call with the shared secret. */
async function revalidateSite() {
    if (!SECRET && process.env.NODE_ENV === 'production') return;
    try {
        const res = await fetch(SITE_URL, { method: 'POST', headers: { 'x-revalidate-secret': SECRET }, signal: AbortSignal.timeout(8000) });
        if (!res.ok) console.warn(`[site-live] revalidate ${SITE_URL} → ${res.status}`);
    } catch (e) {
        console.warn(`[site-live] revalidate ${SITE_URL} failed:`, e instanceof Error ? e.message : e);
    }
}

function broadcast() {
    const msg = `data: ${JSON.stringify({ v: version })}\n\n`;
    for (const res of clients) res.write(msg);
}

/** Call after a change that web 1 shows. */
export function siteChanged() {
    if (timer) clearTimeout(timer);
    timer = setTimeout(async () => {
        timer = null;
        version = String(Date.now());   // web 1 keys its cache by this version, so its next render is fresh
        broadcast();
        await revalidateSite();         // also clear web 1's cache (old entries) when the shared secret is set
    }, 400);
}

// Admin writes that change what web 1 shows (GET/HEAD/OPTIONS never do).
const WATCHED = /^\/api\/(site|documents|committee)(\/|$)|^\/api\/member\/threads(\/|$)/;
export function watchSiteChanges(req: Request, res: Response, next: NextFunction) {
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && WATCHED.test(req.path)) {
        res.on('finish', () => { if (res.statusCode < 400) siteChanged(); });
    }
    next();
}

/** GET /api/public/version — the current content version; web 1 adds it to its cached requests, so a change
 * in web 2 means fresh data at once even if the cache-clearing call above did not reach web 1. */
export function liveVersion(_req: Request, res: Response) {
    res.set('Cache-Control', 'no-store');
    res.json({ v: version });
}

/** GET /api/public/live — one event per change; the first message carries the current version. */
export function liveStream(req: Request, res: Response) {
    if (clients.size >= MAX_CLIENTS) { res.status(503).end(); return; }
    res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
        'Access-Control-Allow-Origin': '*',   // public and read-only; carries no data, only "something changed"
    });
    res.write(`retry: 3000\ndata: ${JSON.stringify({ v: version })}\n\n`);
    clients.add(res);
    const ping = setInterval(() => res.write(': ping\n\n'), 25_000);   // keeps proxies from closing an idle stream
    req.on('close', () => { clearInterval(ping); clients.delete(res); });
}
