// ============================================================
// Sessions for website members (สมาชิกเว็บไซต์หลัก).
// Signed with a secret different from the staff JWT, so a member token
// can never be used against the admin API and vice versa.
// ============================================================
import crypto from 'crypto';
import jwt from 'jsonwebtoken';
import { NextFunction, Request, Response } from 'express';
import { prisma } from './prisma';

const secret = () => process.env.MEMBER_JWT_SECRET || `${process.env.JWT_SECRET}:site-member`;
const TYP = 'site-member';

export type MemberRequest = Request & { member?: Awaited<ReturnType<typeof prisma.siteMember.findUnique>> & {} };

export function signMemberToken(m: { id: string; tokenVersion: number }) {
    return jwt.sign({ sub: m.id, v: m.tokenVersion, typ: TYP }, secret(), { expiresIn: '1d' });
}

/** Requires a valid session of an approved member. Old sessions (after a password change or cancellation) are rejected. */
export async function memberAuth(req: MemberRequest, res: Response, next: NextFunction) {
    const token = req.headers.authorization?.split(' ')[1];
    if (!token) return res.status(401).json({ error: 'กรุณาเข้าสู่ระบบ' });
    try {
        const p = jwt.verify(token, secret()) as { sub: string; v: number; typ: string };
        if (p.typ !== TYP) throw new Error('wrong token type');
        const m = await prisma.siteMember.findUnique({ where: { id: p.sub } });
        // only approved members have a session (pending / rejected / cancelled / suspended accounts cannot sign in)
        if (!m || m.tokenVersion !== p.v || m.status !== 'approved') {
            return res.status(401).json({ error: 'กรุณาเข้าสู่ระบบใหม่' });
        }
        // Accounts made by the member team start with the phone number as password: until it is
        // changed the session can only read the profile and set a new password.
        if (m.mustChangePassword && !(req.method === 'GET' && req.path === '/me') && !(req.method === 'POST' && req.path === '/me/password')) {
            return res.status(403).json({ code: 'must-change-password', error: 'กรุณาตั้งรหัสผ่านใหม่ในหน้าโปรไฟล์ก่อนใช้งาน' });
        }
        req.member = m;
        next();
    } catch {
        return res.status(401).json({ error: 'กรุณาเข้าสู่ระบบใหม่' });
    }
}

/** For actions only approved members may do (post, comment). */
export function requireApproved(req: MemberRequest, res: Response, next: NextFunction) {
    if (req.member?.status !== 'approved') return res.status(403).json({ error: 'ใช้ได้เฉพาะสมาชิกที่ได้รับการอนุมัติแล้ว' });
    next();
}

// ─── One-time links (verify email / reset password) ──────────
const hash = (t: string) => crypto.createHash('sha256').update(t).digest('hex');

/** Create a new link token (older unused tokens of the same type stop working). Returns the raw token for the email. */
export async function issueToken(memberId: string, type: 'verify' | 'reset', minutes: number) {
    await prisma.siteMemberToken.deleteMany({ where: { memberId, type, usedAt: null } });
    const raw = crypto.randomBytes(32).toString('base64url');
    await prisma.siteMemberToken.create({ data: { memberId, type, tokenHash: hash(raw), expiresAt: new Date(Date.now() + minutes * 60_000) } });
    return raw;
}

/** Mark a token used and return its member id, or null when invalid/expired/used. */
export async function consumeToken(raw: unknown, type: 'verify' | 'reset') {
    if (typeof raw !== 'string' || raw.length < 20 || raw.length > 100) return null;
    const t = await prisma.siteMemberToken.findUnique({ where: { tokenHash: hash(raw) } });
    if (!t || t.type !== type || t.usedAt || t.expiresAt < new Date()) return null;
    const { count } = await prisma.siteMemberToken.updateMany({ where: { id: t.id, usedAt: null }, data: { usedAt: new Date() } });
    return count === 1 ? t.memberId : null;
}

/** Stable anonymous label for the Youth Care board, e.g. "ผู้ใช้นิรนาม#A12F". */
export const anonymousName = (memberId: string) => `ผู้ใช้นิรนาม#${hash(`anon:${memberId}`).slice(0, 4).toUpperCase()}`;
