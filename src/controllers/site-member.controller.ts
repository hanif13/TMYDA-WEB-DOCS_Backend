// ============================================================
// สมาชิกเว็บไซต์หลัก — applicant / member side (/api/member/*)
// register → verify email → (auto-)approval by staff → login.
// Responses never reveal whether an email already has an account.
// ============================================================
import { Request, Response } from 'express';
import bcrypt from 'bcryptjs';
import { prisma } from '../lib/prisma';
import { readSettings } from './site.controller';
import { anonymousName, consumeToken, issueToken, MemberRequest, signMemberToken } from '../lib/member-auth';
import { mail } from '../lib/site-mail';

const str = (v: unknown, max = 300) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const LOCK_AFTER = 5;
const LOCK_MINUTES = 15;
const VERIFY_MINUTES = 48 * 60;
const RESET_MINUTES = 30;

const fail = (res: Response, err: unknown, msg: string) => {
    console.error(msg, err);
    return res.status(500).json({ error: msg });
};

type Membership = {
    autoApprove: boolean; minAge: number | null; guardianUnderAge: number | null;
    requirePhone: boolean; requireProvince: boolean; conditions: string[];
    questions: { label: string; help: string; required: boolean }[]; approvedMessage: string;
};
const membership = async () => (await readSettings()).membership as Membership;

function ageOn(birth: Date, now = new Date()) {
    let age = now.getFullYear() - birth.getFullYear();
    const m = now.getMonth() - birth.getMonth();
    if (m < 0 || (m === 0 && now.getDate() < birth.getDate())) age--;
    return age;
}

/**
 * Check the application details against the current membership conditions.
 * Used for new applications and re-submissions after a rejection.
 */
function validateApplication(body: any, rules: Membership): { error: string } | { data: any } {
    const name = str(body.name, 120);
    const phone = str(body.phone, 30);
    const province = str(body.province, 80);
    const birthRaw = str(body.birthdate, 10);
    const guardianName = str(body.guardianName, 120);
    const guardianPhone = str(body.guardianPhone, 30);
    if (!name) return { error: 'กรุณากรอกชื่อ-นามสกุล' };
    if (rules.requirePhone && !phone) return { error: 'กรุณากรอกเบอร์โทรศัพท์' };
    if (phone && !/^[0-9+\-\s]{8,20}$/.test(phone)) return { error: 'รูปแบบเบอร์โทรศัพท์ไม่ถูกต้อง' };
    if (rules.requireProvince && !province) return { error: 'กรุณาเลือกจังหวัด' };

    const needBirth = !!rules.minAge || !!rules.guardianUnderAge;
    const birthdate = /^\d{4}-\d{2}-\d{2}$/.test(birthRaw) ? new Date(`${birthRaw}T00:00:00Z`) : null;
    if (needBirth && !birthdate) return { error: 'กรุณากรอกวันเกิด' };
    if (birthdate) {
        const age = ageOn(birthdate);
        if (age < 0 || age > 120) return { error: 'วันเกิดไม่ถูกต้อง' };
        if (rules.minAge && age < rules.minAge) return { error: `ผู้สมัครต้องมีอายุอย่างน้อย ${rules.minAge} ปี` };
        if (rules.guardianUnderAge && age < rules.guardianUnderAge && (!guardianName || !guardianPhone)) {
            return { error: `ผู้สมัครอายุต่ำกว่า ${rules.guardianUnderAge} ปี กรุณากรอกชื่อและเบอร์โทรของผู้ปกครอง` };
        }
    }

    const accepted: unknown[] = Array.isArray(body.accepted) ? body.accepted : [];
    if (rules.conditions.some((_, i) => accepted[i] !== true)) return { error: 'กรุณายอมรับเงื่อนไขการเป็นสมาชิกให้ครบทุกข้อ' };

    const raw: unknown[] = Array.isArray(body.answers) ? body.answers : [];
    const answers = rules.questions.map((q, i) => ({ question: q.label, answer: str(raw[i], 2000) }));
    const missing = rules.questions.find((q, i) => q.required && !answers[i].answer);
    if (missing) return { error: `กรุณาตอบคำถาม: ${missing.label}` };

    return {
        data: {
            name, phone: phone || null, province: province || null, birthdate,
            guardianName: guardianName || null, guardianPhone: guardianPhone || null,
            answers, accepted: rules.conditions,
        },
    };
}

export function publicMember(m: any) {
    return {
        id: m.id, email: m.email, name: m.name, phone: m.phone, province: m.province,
        birthdate: m.birthdate, guardianName: m.guardianName, guardianPhone: m.guardianPhone,
        answers: m.answers, status: m.status, createdAt: m.createdAt, submittedAt: m.submittedAt, reviewedAt: m.reviewedAt,
        reviewNote: m.status === 'rejected' || m.status === 'suspended' ? m.reviewNote : null,
        emailOptOut: !!m.emailOptOut,
    };
}

const generic = { ok: true, message: 'หากข้อมูลถูกต้อง ระบบได้ส่งอีเมลถึงคุณแล้ว กรุณาตรวจสอบกล่องจดหมาย (รวมถึงโฟลเดอร์สแปม)' };

// ─── Register / verify ───────────────────────────────────────
export const register = async (req: Request, res: Response) => {
    try {
        const email = str(req.body.email, 200).toLowerCase();
        const password = typeof req.body.password === 'string' ? req.body.password : '';
        if (!EMAIL_RE.test(email)) return res.status(400).json({ error: 'รูปแบบอีเมลไม่ถูกต้อง' });
        if (password.length < 8 || password.length > 128) return res.status(400).json({ error: 'รหัสผ่านต้องมี 8–128 ตัวอักษร' });
        if (!/[A-Za-z]/.test(password) || !/\d/.test(password)) return res.status(400).json({ error: 'รหัสผ่านต้องมีทั้งตัวอักษรและตัวเลข' });

        const r = validateApplication(req.body, await membership());
        if ('error' in r) return res.status(400).json({ error: r.error });

        const existing = await prisma.siteMember.findUnique({ where: { email } });
        if (existing && existing.status !== 'unverified') {
            // Tell the owner, at most once per 10 minutes; the response stays the same.
            const recent = await prisma.siteEmailLog.findFirst({ where: { memberId: existing.id, kind: 'already-registered', createdAt: { gt: new Date(Date.now() - 10 * 60_000) } } });
            if (!recent) await mail.alreadyRegistered(existing);
            return res.status(201).json(generic);
        }
        const passwordHash = await bcrypt.hash(password, 10);
        const m = existing
            ? await prisma.siteMember.update({ where: { id: existing.id }, data: { ...r.data, passwordHash } })
            : await prisma.siteMember.create({ data: { ...r.data, email, passwordHash } });
        await mail.verify(m, await issueToken(m.id, 'verify', VERIFY_MINUTES));
        res.status(201).json(generic);
    } catch (e) { fail(res, e, 'สมัครสมาชิกไม่สำเร็จ กรุณาลองใหม่'); }
};

export const resendVerification = async (req: Request, res: Response) => {
    try {
        const email = str(req.body.email, 200).toLowerCase();
        const m = EMAIL_RE.test(email) ? await prisma.siteMember.findUnique({ where: { email } }) : null;
        if (m && m.status === 'unverified') await mail.verify(m, await issueToken(m.id, 'verify', VERIFY_MINUTES));
        res.json(generic);
    } catch (e) { fail(res, e, 'ส่งอีเมลไม่สำเร็จ'); }
};

export const verifyEmail = async (req: Request, res: Response) => {
    try {
        const id = await consumeToken(req.body.token, 'verify');
        if (!id) return res.status(400).json({ error: 'ลิงก์ยืนยันไม่ถูกต้องหรือหมดอายุแล้ว' });
        const m = await prisma.siteMember.findUnique({ where: { id } });
        if (!m) return res.status(400).json({ error: 'ไม่พบบัญชีนี้' });
        if (m.status !== 'unverified') return res.json({ status: m.status });
        const rules = await membership();
        const now = new Date();
        const status = rules.autoApprove ? 'approved' : 'pending';
        const updated = await prisma.siteMember.update({
            where: { id },
            data: { status, emailVerifiedAt: now, submittedAt: now, ...(rules.autoApprove ? { reviewedAt: now, reviewedBy: 'อนุมัติอัตโนมัติ' } : {}) },
        });
        if (rules.autoApprove) await mail.approved(updated, rules.approvedMessage);
        else await mail.received(updated);
        res.json({ status });
    } catch (e) { fail(res, e, 'ยืนยันอีเมลไม่สำเร็จ'); }
};

// ─── Login / password ────────────────────────────────────────
const DUMMY_HASH = bcrypt.hashSync('not-a-real-password', 10);

export const login = async (req: Request, res: Response) => {
    try {
        const email = str(req.body.email, 200).toLowerCase();
        const password = typeof req.body.password === 'string' ? req.body.password.slice(0, 128) : '';
        const m = email ? await prisma.siteMember.findUnique({ where: { email } }) : null;
        if (!m) {
            await bcrypt.compare(password, DUMMY_HASH); // same timing as a real check
            return res.status(401).json({ error: 'อีเมลหรือรหัสผ่านไม่ถูกต้อง' });
        }
        if (m.lockedUntil && m.lockedUntil > new Date()) {
            return res.status(429).json({ error: `เข้าสู่ระบบผิดหลายครั้ง กรุณารอ ${LOCK_MINUTES} นาที หรือตั้งรหัสผ่านใหม่` });
        }
        if (!(await bcrypt.compare(password, m.passwordHash))) {
            const failed = m.failedLogins + 1;
            await prisma.siteMember.update({
                where: { id: m.id },
                data: failed >= LOCK_AFTER ? { failedLogins: 0, lockedUntil: new Date(Date.now() + LOCK_MINUTES * 60_000) } : { failedLogins: failed },
            });
            return res.status(401).json({ error: 'อีเมลหรือรหัสผ่านไม่ถูกต้อง' });
        }
        if (m.status === 'unverified') return res.status(403).json({ code: 'unverified', error: 'กรุณายืนยันอีเมลก่อนเข้าสู่ระบบ' });
        if (m.status === 'suspended') return res.status(403).json({ code: 'suspended', error: `บัญชีนี้ถูกระงับ${m.reviewNote ? `: ${m.reviewNote}` : ''}` });
        const updated = await prisma.siteMember.update({ where: { id: m.id }, data: { failedLogins: 0, lockedUntil: null, lastLoginAt: new Date() } });
        res.json({ token: signMemberToken(updated), member: publicMember(updated) });
    } catch (e) { fail(res, e, 'เข้าสู่ระบบไม่สำเร็จ'); }
};

export const forgotPassword = async (req: Request, res: Response) => {
    try {
        const email = str(req.body.email, 200).toLowerCase();
        const m = EMAIL_RE.test(email) ? await prisma.siteMember.findUnique({ where: { email } }) : null;
        if (m && m.status !== 'unverified' && m.status !== 'suspended') await mail.reset(m, await issueToken(m.id, 'reset', RESET_MINUTES));
        res.json(generic);
    } catch (e) { fail(res, e, 'ส่งอีเมลไม่สำเร็จ'); }
};

export const resetPassword = async (req: Request, res: Response) => {
    try {
        const password = typeof req.body.password === 'string' ? req.body.password : '';
        if (password.length < 8 || password.length > 128 || !/[A-Za-z]/.test(password) || !/\d/.test(password)) {
            return res.status(400).json({ error: 'รหัสผ่านต้องมี 8 ตัวอักษรขึ้นไป และมีทั้งตัวอักษรและตัวเลข' });
        }
        const id = await consumeToken(req.body.token, 'reset');
        if (!id) return res.status(400).json({ error: 'ลิงก์ตั้งรหัสผ่านไม่ถูกต้องหรือหมดอายุแล้ว กรุณาขอลิงก์ใหม่' });
        await prisma.siteMember.update({
            where: { id },
            data: { passwordHash: await bcrypt.hash(password, 10), tokenVersion: { increment: 1 }, failedLogins: 0, lockedUntil: null },
        });
        res.json({ ok: true });
    } catch (e) { fail(res, e, 'ตั้งรหัสผ่านไม่สำเร็จ'); }
};

// ─── Signed-in member ────────────────────────────────────────
export const me = async (req: MemberRequest, res: Response) => res.json(publicMember(req.member));

export const updateMe = async (req: MemberRequest, res: Response) => {
    try {
        const name = str(req.body.name, 120);
        const phone = str(req.body.phone, 30);
        const province = str(req.body.province, 80);
        if (!name) return res.status(400).json({ error: 'กรุณากรอกชื่อ' });
        if (phone && !/^[0-9+\-\s]{8,20}$/.test(phone)) return res.status(400).json({ error: 'รูปแบบเบอร์โทรศัพท์ไม่ถูกต้อง' });
        const m = await prisma.siteMember.update({
            where: { id: req.member!.id },
            data: { name, phone: phone || null, province: province || null, ...(typeof req.body.emailOptOut === 'boolean' ? { emailOptOut: req.body.emailOptOut } : {}) },
        });
        res.json(publicMember(m));
    } catch (e) { fail(res, e, 'บันทึกข้อมูลไม่สำเร็จ'); }
};

export const changePassword = async (req: MemberRequest, res: Response) => {
    try {
        const current = typeof req.body.current === 'string' ? req.body.current : '';
        const next = typeof req.body.password === 'string' ? req.body.password : '';
        if (!(await bcrypt.compare(current, req.member!.passwordHash))) return res.status(400).json({ error: 'รหัสผ่านปัจจุบันไม่ถูกต้อง' });
        if (next.length < 8 || next.length > 128 || !/[A-Za-z]/.test(next) || !/\d/.test(next)) {
            return res.status(400).json({ error: 'รหัสผ่านใหม่ต้องมี 8 ตัวอักษรขึ้นไป และมีทั้งตัวอักษรและตัวเลข' });
        }
        const m = await prisma.siteMember.update({ where: { id: req.member!.id }, data: { passwordHash: await bcrypt.hash(next, 10), tokenVersion: { increment: 1 } } });
        res.json({ ok: true, token: signMemberToken(m) }); // other devices are signed out
    } catch (e) { fail(res, e, 'เปลี่ยนรหัสผ่านไม่สำเร็จ'); }
};

/** After a rejection: update the application and send it for review again. */
export const resubmit = async (req: MemberRequest, res: Response) => {
    try {
        if (req.member!.status !== 'rejected') return res.status(400).json({ error: 'ยื่นใบสมัครใหม่ได้เฉพาะใบสมัครที่ไม่ผ่านการพิจารณา' });
        const rules = await membership();
        const r = validateApplication(req.body, rules);
        if ('error' in r) return res.status(400).json({ error: r.error });
        const now = new Date();
        const status = rules.autoApprove ? 'approved' : 'pending';
        const m = await prisma.siteMember.update({
            where: { id: req.member!.id },
            data: { ...r.data, status, submittedAt: now, reviewNote: null, reviewedAt: rules.autoApprove ? now : null, reviewedBy: rules.autoApprove ? 'อนุมัติอัตโนมัติ' : null },
        });
        if (rules.autoApprove) await mail.approved(m, rules.approvedMessage); else await mail.received(m);
        res.json(publicMember(m));
    } catch (e) { fail(res, e, 'ส่งใบสมัครไม่สำเร็จ'); }
};

// ─── Webboard posts by members ───────────────────────────────
export const createThread = async (req: MemberRequest, res: Response) => {
    try {
        const m = req.member!;
        const board = str(req.body.board);
        if (board !== 'youth-care' && board !== 'general') return res.status(400).json({ error: 'ไม่พบกระดานนี้' });
        const title = str(req.body.title, 150);
        const body = str(req.body.body, 5000);
        const tag = str(req.body.tag, 50) || null;
        if (!title || !body) return res.status(400).json({ error: 'กรุณากรอกหัวข้อและรายละเอียด' });
        const lastHour = await prisma.siteThread.count({ where: { memberId: m.id, createdAt: { gt: new Date(Date.now() - 3600_000) } } });
        if (lastHour >= 5) return res.status(429).json({ error: 'ตั้งกระทู้ได้ไม่เกิน 5 กระทู้ต่อชั่วโมง' });
        const yc = board === 'youth-care';
        // Youth Care questions are always anonymous and wait for staff review; general threads go live (staff can hide).
        const t = await prisma.siteThread.create({
            data: { board, title, body, tag, memberId: m.id, authorName: yc ? anonymousName(m.id) : m.name, status: yc ? 'pending' : 'published' },
        });
        res.status(201).json({ id: t.id, board: t.board, status: t.status });
    } catch (e) { fail(res, e, 'ตั้งกระทู้ไม่สำเร็จ'); }
};

export const createComment = async (req: MemberRequest, res: Response) => {
    try {
        const m = req.member!;
        const thread = await prisma.siteThread.findUnique({ where: { id: String(req.params.id) } });
        if (!thread || thread.status !== 'published') return res.status(404).json({ error: 'ไม่พบกระทู้นี้' });
        const body = str(req.body.body, 3000);
        if (!body) return res.status(400).json({ error: 'กรุณาพิมพ์ความคิดเห็น' });
        const lastHour = await prisma.siteComment.count({ where: { memberId: m.id, createdAt: { gt: new Date(Date.now() - 3600_000) } } });
        if (lastHour >= 30) return res.status(429).json({ error: 'แสดงความคิดเห็นถี่เกินไป กรุณารอสักครู่' });
        const c = await prisma.siteComment.create({
            data: { threadId: thread.id, body, memberId: m.id, authorName: thread.board === 'youth-care' ? anonymousName(m.id) : m.name },
        });
        res.status(201).json({ id: c.id });
    } catch (e) { fail(res, e, 'ส่งความคิดเห็นไม่สำเร็จ'); }
};

export const myActivity = async (req: MemberRequest, res: Response) => {
    try {
        const id = req.member!.id;
        const [threads, comments] = await Promise.all([
            prisma.siteThread.findMany({
                where: { memberId: id }, orderBy: { createdAt: 'desc' }, take: 100,
                select: { id: true, board: true, title: true, tag: true, status: true, answered: true, createdAt: true, views: true, likes: true, _count: { select: { comments: { where: { isHidden: false } } } } },
            }),
            prisma.siteComment.findMany({
                where: { memberId: id }, orderBy: { createdAt: 'desc' }, take: 100,
                select: { id: true, body: true, isHidden: true, createdAt: true, thread: { select: { id: true, board: true, title: true, status: true } } },
            }),
        ]);
        res.json({ threads: threads.map(({ _count, ...t }) => ({ ...t, commentCount: _count.comments })), comments });
    } catch (e) { fail(res, e, 'โหลดกิจกรรมไม่สำเร็จ'); }
};
