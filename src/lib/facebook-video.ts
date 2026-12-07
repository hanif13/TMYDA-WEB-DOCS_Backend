// ============================================================
// Facebook "share" links (facebook.com/share/v/…, /share/r/…, fb.watch/…) only redirect to the real
// video, and Facebook's embed player cannot open them ("วิดีโอไม่พร้อมใช้งาน" on web 1). When web 2
// saves a video link, store the real address instead:
//   share/v, fb.watch → https://www.facebook.com/watch/?v=<id>   (normal 16:9 video)
//   share/r           → https://www.facebook.com/reel/<id>       (vertical reel)
// Web 1 does the same when showing older links. Any failure keeps the link as typed.
// ============================================================
import { NextFunction, Request, Response } from 'express';

const SHARE = /^https:\/\/(?:www\.|m\.|web\.)?facebook\.com\/share\/(v|r)\/[A-Za-z0-9_-]+\/?(?:[?#].*)?$/i;
const FB_WATCH = /^https:\/\/fb\.watch\/[A-Za-z0-9_-]+\/?(?:[?#].*)?$/i;
const VIDEO_KEY = /^(videoUrl|youtubeUrl)$/;

export const isFacebookShareLink = (url: string) => SHARE.test(url) || FB_WATCH.test(url);

function videoId(url: string): string | null {
    try {
        const u = new URL(url);
        const fromPath = u.pathname.match(/\/(?:reel|reels|videos)\/(\d{5,25})/)?.[1];
        const v = u.searchParams.get('v');
        return fromPath ?? (v && /^\d{5,25}$/.test(v) ? v : null);
    } catch {
        return null;
    }
}

export async function realFacebookUrl(url: string): Promise<string> {
    const link = url.trim();
    if (!isFacebookShareLink(link)) return url;
    try {
        // Facebook answers the redirect only to its own link-preview client
        const res = await fetch(link, { redirect: 'follow', headers: { 'User-Agent': 'facebookexternalhit/1.1' }, signal: AbortSignal.timeout(6000) });
        void res.body?.cancel();
        const id = videoId(res.url);
        if (!id) return url;
        return SHARE.exec(link)?.[1]?.toLowerCase() === 'r' ? `https://www.facebook.com/reel/${id}` : `https://www.facebook.com/watch/?v=${id}`;
    } catch {
        return url;
    }
}

/** Middleware for admin writes: replace share links in videoUrl / youtubeUrl fields (any depth). */
export async function resolveFacebookLinks(req: Request, _res: Response, next: NextFunction) {
    if (req.method === 'GET' || !req.body || typeof req.body !== 'object') return next();
    const jobs: Promise<void>[] = [];
    const walk = (o: any, depth: number) => {
        if (!o || typeof o !== 'object' || depth > 6) return;
        for (const [k, v] of Object.entries(o)) {
            if (VIDEO_KEY.test(k) && typeof v === 'string' && isFacebookShareLink(v.trim())) jobs.push(realFacebookUrl(v).then(r => { o[k] = r; }));
            else if (v && typeof v === 'object') walk(v, depth + 1);
        }
    };
    walk(req.body, 0);
    if (jobs.length) await Promise.all(jobs);
    next();
}
