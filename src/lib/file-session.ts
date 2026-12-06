// ============================================================
// Private files (documents, finance receipts, signatures) are served only to signed-in staff.
// Web 2 shows them in <img>/<iframe>/new tabs, which cannot send the Authorization header, so
// after login web 2 asks for a cookie (POST /api/auth/file-session). web 2 and this API share the
// site fityatulhaq.org, so the browser sends the cookie with those requests.
// Calls made with fetch may send the normal Bearer token instead.
// ============================================================
import jwt from 'jsonwebtoken';
import { Request, Response } from 'express';
import { prisma } from './prisma';

/** Folders that need a staff login. Everything else (website, images, committees, projects) stays public. */
export const PRIVATE_FOLDERS = new Set(['documents', 'finance', 'signatures']);

const COOKIE = 'fh_files';
const TTL_SECONDS = 24 * 60 * 60; // same as the login token
const secret = () => `${process.env.JWT_SECRET}:files`;
const secure = () => process.env.NODE_ENV === 'production' || (process.env.FILES_BASE_URL || '').startsWith('https://');

function cookieValue(req: Request, name: string): string | null {
    for (const part of String(req.headers.cookie || '').split(';')) {
        const i = part.indexOf('=');
        if (i > 0 && part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
    }
    return null;
}

function setCookie(res: Response, value: string, maxAge: number) {
    res.append('Set-Cookie', `${COOKIE}=${encodeURIComponent(value)}; Path=/files; Max-Age=${maxAge}; HttpOnly; SameSite=Lax${secure() ? '; Secure' : ''}`);
}

export function issueFileCookie(res: Response, user: { id: string; tokenVersion: number }) {
    setCookie(res, jwt.sign({ sub: user.id, v: user.tokenVersion, typ: 'files' }, secret(), { expiresIn: TTL_SECONDS }), TTL_SECONDS);
}

export function clearFileCookie(res: Response) {
    setCookie(res, '', 0);
}

/** Is this request from a staff member whose login is still valid (cookie or Bearer token)? */
export async function staffCanReadFiles(req: Request): Promise<boolean> {
    let userId: string | null = null, version = 0;
    try {
        const c = cookieValue(req, COOKIE);
        if (c) {
            const p = jwt.verify(c, secret()) as { sub: string; v: number; typ: string };
            if (p.typ === 'files') { userId = p.sub; version = p.v ?? 0; }
        }
    } catch { /* expired / tampered cookie → try the header */ }
    if (!userId) {
        const bearer = req.headers.authorization?.split(' ')[1];
        if (bearer) {
            try {
                const p = jwt.verify(bearer, process.env.JWT_SECRET as string) as { userId: string; v?: number };
                userId = p.userId; version = p.v ?? 0;
            } catch { return false; }
        }
    }
    if (!userId) return false;
    const u = await prisma.user.findUnique({ where: { id: userId }, select: { tokenVersion: true } });
    return !!u && u.tokenVersion === version;
}
