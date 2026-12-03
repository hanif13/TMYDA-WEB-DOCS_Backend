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
import { feeLock, FeeLockRules, membershipView, nextUnpaidMonth, validateFee, validateMemberForm } from '../lib/member-application';
import { uploadFile } from '../lib/file-storage';
import crypto from 'crypto';
import { notifySite } from '../lib/site-notify';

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
} & FeeLockRules;
const membership = async () => (await readSettings()).membership as Membership;

/**
 * The membership application (ใบสมัครสมาชิกฉบับเต็ม + ค่าบำรุง) against the current conditions.
 * Returns the register record (Member) and the login account fields (SiteMember).
 */
function validateApplication(body: any, rules: Membership, email: string): { error: string } | { member: any; account: any } {
    const r = validateMemberForm(body, email);
    if ('error' in r) return r;
    const m = r.data;
    if (rules.minAge && (m.age ?? 0) < rules.minAge) return { error: `ผู้สมัครต้องมีอายุอย่างน้อย ${rules.minAge} ปี` };
    if (body.rulesAccepted !== true) return { error: 'กรุณาอ่านและยอมรับข้อบังคับองค์กร' };
    const accepted: unknown[] = Array.isArray(body.accepted) ? body.accepted : [];
    if (rules.conditions.some((_, i) => accepted[i] !== true)) return { error: 'กรุณายอมรับเงื่อนไขการเป็นสมาชิกให้ครบทุกข้อ' };
    return {
        member: m,
        account: { name: m.fullName, phone: m.phoneNumber, province: m.workProvince, birthdate: m.birthDate, accepted: ['ข้อบังคับองค์กร', ...rules.conditions] },
    };
}

/** The register record + payments for a signed-in account. */
const withMember = (id: string) => prisma.siteMember.findUnique({ where: { id }, include: { member: { include: { payments: { orderBy: { paidAt: 'desc' } } } } } });

export function publicMember(m: any, rules: FeeLockRules = {}) {
    return {
        id: m.id, email: m.email, name: m.name, phone: m.phone, province: m.province,
        birthdate: m.birthdate, guardianName: m.guardianName, guardianPhone: m.guardianPhone,
        answers: m.answers, status: m.status, createdAt: m.createdAt, submittedAt: m.submittedAt, reviewedAt: m.reviewedAt,
        reviewNote: m.status === 'rejected' || m.status === 'suspended' ? m.reviewNote : null,
        emailOptOut: !!m.emailOptOut,
        mustChangePassword: !!m.mustChangePassword,
        membership: m.member ? { ...membershipView(m.member), ...(m.status === 'approved' ? feeLock(m.member, m.reviewedAt, rules) : {}) } : null,
    };
}

/** The signed-in account as the website sees it (with the fee lock worked out from the current rules). */
const view = async (id: string) => publicMember(await withMember(id), await membership());

/** Member-only content is open to approved members whose fee for this month is not overdue. */
export async function contentAccess(accountId: string): Promise<{ ok: true } | { ok: false; code: string; error: string }> {
    const m = await withMember(accountId);
    if (!m || m.status !== 'approved') return { ok: false, code: 'not_member', error: 'เนื้อหานี้สำหรับสมาชิกที่ได้รับการอนุมัติแล้ว' };
    const lock = feeLock(m.member, m.reviewedAt, await membership());
    if (lock.feeLocked) return { ok: false, code: 'fee_due', error: 'ค่าบำรุงเดือนนี้ค้างชำระเกินกำหนด กรุณาแจ้งชำระเพื่อปลดล็อกเนื้อหาสมาชิก' };
    return { ok: true };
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

        const r = validateApplication(req.body, await membership(), email);
        if ('error' in r) return res.status(400).json({ error: r.error });

        const existing = await prisma.siteMember.findUnique({ where: { email } });
        const reapply = existing && (existing.status === 'rejected' || existing.status === 'cancelled');
        if (existing && existing.status !== 'unverified' && !reapply) {
            // Tell the owner, at most once per 10 minutes; the response stays the same.
            const recent = await prisma.siteEmailLog.findFirst({ where: { memberId: existing.id, kind: 'already-registered', createdAt: { gt: new Date(Date.now() - 10 * 60_000) } } });
            if (!recent) await mail.alreadyRegistered(existing);
            return res.status(201).json(generic);
        }
        const passwordHash = await bcrypt.hash(password, 10);
        // One register record (ทะเบียนสมาชิก, เว็บ 2) per account; re-registering before verifying updates both.
        const m = await prisma.$transaction(async tx => {
            if (existing) {
                const memberId = existing.memberId
                    ? (await tx.member.update({ where: { id: existing.memberId }, data: { ...r.member, status: 'รอตรวจสอบ' } })).id
                    : (await tx.member.create({ data: { ...r.member, status: 'รอตรวจสอบ' } })).id;
                // a re-application starts over: verify the email again, then wait for approval
                return tx.siteMember.update({
                    where: { id: existing.id },
                    data: { ...r.account, passwordHash, memberId, status: 'unverified', reviewNote: null, reviewedAt: null, reviewedBy: null, tokenVersion: { increment: 1 } },
                });
            }
            const member = await tx.member.create({ data: { ...r.member, status: 'รอตรวจสอบ' } });
            return tx.siteMember.create({ data: { ...r.account, email, passwordHash, memberId: member.id } });
        });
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
        if (rules.autoApprove && updated.memberId) await prisma.member.update({ where: { id: updated.memberId }, data: { status: 'อนุมัติ' } });
        if (rules.autoApprove) await mail.approved(updated, rules.approvedMessage, rules.feeGraceDays ?? 7);
        else { await mail.received(updated); void notifySite.application(updated.name); }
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
        if (m.status === 'pending') return res.status(403).json({ code: 'pending', error: 'ใบสมัครของคุณอยู่ระหว่างการพิจารณา ทีมงานจะแจ้งทางอีเมลเมื่ออนุมัติแล้ว จากนั้นจึงเข้าสู่ระบบได้' });
        if (m.status === 'rejected') return res.status(403).json({ code: 'rejected', error: `ใบสมัครไม่ผ่านการพิจารณา${m.reviewNote ? `: ${m.reviewNote}` : ''} — สมัครใหม่ได้ที่หน้าสมัครสมาชิก` });
        if (m.status === 'cancelled') return res.status(403).json({ code: 'cancelled', error: 'บัญชีนี้ยกเลิกการเป็นสมาชิกแล้ว หากต้องการกลับมาเป็นสมาชิก สมัครใหม่ได้ที่หน้าสมัครสมาชิก' });
        if (m.status !== 'approved') return res.status(403).json({ code: m.status, error: 'บัญชีนี้ยังเข้าสู่ระบบไม่ได้' });
        const updated = await prisma.siteMember.update({ where: { id: m.id }, data: { failedLogins: 0, lockedUntil: null, lastLoginAt: new Date() } });
        res.json({ token: signMemberToken(updated), member: await view(updated.id) });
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
            data: { passwordHash: await bcrypt.hash(password, 10), tokenVersion: { increment: 1 }, failedLogins: 0, lockedUntil: null, mustChangePassword: false },
        });
        res.json({ ok: true });
    } catch (e) { fail(res, e, 'ตั้งรหัสผ่านไม่สำเร็จ'); }
};

// ─── Signed-in member ────────────────────────────────────────
/** Where members pay the fee: the membership account, or the donation account when none is set. */
async function feePaymentInfo() {
    const s = await readSettings();
    const m = (s.membership ?? {}) as any, d = (s.donation ?? {}) as any;
    const own = !!(m.feeAccountNo || m.feeQrUrl);
    return {
        bankName: own ? m.feeBankName : d.bankName, accountName: own ? m.feeAccountName : d.accountName,
        accountNo: own ? m.feeAccountNo : d.accountNo, qrUrl: own ? m.feeQrUrl : d.qrUrl, note: m.feeNote || '',
    };
}

export const me = async (req: MemberRequest, res: Response) => {
    try { res.json({ ...await view(req.member!.id), feePayment: await feePaymentInfo() }); } catch (e) { fail(res, e, 'โหลดข้อมูลไม่สำเร็จ'); }
};

/** สมาชิกแก้ข้อมูลใบสมัครของตนเองทั้งหมด (ยกเว้นอีเมลเข้าสู่ระบบ ค่าบำรุง และสถานะ) */
export const updateMyApplication = async (req: MemberRequest, res: Response) => {
    try {
        const acc = req.member!;
        if (!acc.memberId) return res.status(400).json({ error: 'บัญชีนี้ยังไม่เชื่อมกับทะเบียนสมาชิก กรุณาติดต่อกลุ่มงานสมาชิก' });
        const current = await prisma.member.findUnique({ where: { id: acc.memberId } });
        const r = validateMemberForm(req.body, current?.email ?? acc.email, { fee: false });
        if ('error' in r) return res.status(400).json({ error: r.error });
        const { memberType: _t, monthlyFee: _f, email: _e, ...data } = r.data;
        await prisma.member.update({ where: { id: acc.memberId }, data: data as any });
        await prisma.siteMember.update({
            where: { id: acc.id },
            data: {
                name: data.fullName, phone: data.phoneNumber, province: data.workProvince, birthdate: data.birthDate,
                ...(typeof req.body.emailOptOut === 'boolean' ? { emailOptOut: req.body.emailOptOut } : {}),
            },
        });
        res.json(await view(acc.id));
    } catch (e) { fail(res, e, 'บันทึกข้อมูลไม่สำเร็จ'); }
};

const SLIP_TYPES: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
export const SLIP_MAX_BYTES = 1024 * 1024; // the website compresses before upload; anything bigger is refused

/**
 * POST /api/member/me/payments (multipart: slip, amount, months)
 * The member pays and attaches the transfer slip; the payment waits for the member team to confirm.
 * It covers the first unpaid month(s), so this month's reminder goes away straight after upload.
 */
export const submitMyPayment = async (req: MemberRequest, res: Response) => {
    try {
        const acc = req.member!;
        if (acc.status !== 'approved' || !acc.memberId) return res.status(403).json({ error: 'แจ้งชำระได้เฉพาะสมาชิกที่ได้รับอนุมัติแล้ว' });
        const file = (req as any).file as Express.Multer.File | undefined;
        if (!file) return res.status(400).json({ error: 'กรุณาแนบสลิปการโอนเงิน' });
        const ext = SLIP_TYPES[file.mimetype];
        if (!ext) return res.status(400).json({ error: 'สลิปต้องเป็นไฟล์รูปภาพ (JPG, PNG หรือ WEBP)' });
        if (file.size > SLIP_MAX_BYTES) return res.status(400).json({ error: 'ไฟล์สลิปใหญ่เกิน 1 MB' });
        const amount = parseInt(String(req.body.amount), 10);
        const months = parseInt(String(req.body.months ?? 1), 10);
        if (!Number.isFinite(amount) || amount <= 0 || amount > 100000) return res.status(400).json({ error: 'จำนวนเงินไม่ถูกต้อง' });
        if (!Number.isFinite(months) || months < 1 || months > 24) return res.status(400).json({ error: 'จำนวนเดือนไม่ถูกต้อง (1–24 เดือน)' });
        const pending = await prisma.memberPayment.count({ where: { memberId: acc.memberId, status: 'pending' } });
        if (pending >= 3) return res.status(429).json({ error: 'มีรายการรอตรวจสอบหลายรายการแล้ว กรุณารอทีมงานตรวจสอบก่อน' });
        const payments = await prisma.memberPayment.findMany({ where: { memberId: acc.memberId } });
        const start = nextUnpaidMonth(payments);
        const path = `member-slips/${acc.memberId}/${Date.now()}-${crypto.randomBytes(6).toString('hex')}.${ext}`;
        await uploadFile(path, file.buffer, file.mimetype);
        await prisma.memberPayment.create({
            data: {
                memberId: acc.memberId, amount, months, periodStart: new Date(`${start}-01T00:00:00+07:00`), paidAt: new Date(),
                method: 'โอน (แจ้งผ่านเว็บไซต์)', note: String(req.body.note || '').trim().slice(0, 200) || null,
                status: 'pending', slipPath: path, recordedBy: 'สมาชิกแจ้งชำระ',
            },
        });
        void notifySite.payment(acc.name, amount, months);
        res.status(201).json(await view(acc.id));
    } catch (e) { fail(res, e, 'แจ้งชำระไม่สำเร็จ'); }
};

/** สมาชิกปรับจำนงค่าบำรุงรายเดือนเอง (ไม่ต่ำกว่าขั้นต่ำตามข้อบังคับ) */
export const updateMyFee = async (req: MemberRequest, res: Response) => {
    try {
        const memberId = req.member!.memberId;
        if (!memberId) return res.status(400).json({ error: 'บัญชีนี้ยังไม่เชื่อมกับทะเบียนสมาชิก กรุณาติดต่อกลุ่มงานสมาชิก' });
        const f = validateFee(req.body.memberType, req.body.monthlyFee);
        if ('error' in f) return res.status(400).json({ error: f.error });
        await prisma.member.update({ where: { id: memberId }, data: f });
        res.json(await view(req.member!.id));
    } catch (e) { fail(res, e, 'บันทึกค่าบำรุงไม่สำเร็จ'); }
};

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
        // keep the register record (เว็บ 2) in step with the member's own edits
        if (m.memberId) await prisma.member.update({ where: { id: m.memberId }, data: { fullName: name, ...(phone ? { phoneNumber: phone.replace(/[\s-]/g, '') } : {}), workProvince: province || null } });
        res.json(await view(m.id));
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
        const m = await prisma.siteMember.update({ where: { id: req.member!.id }, data: { passwordHash: await bcrypt.hash(next, 10), tokenVersion: { increment: 1 }, mustChangePassword: false } });
        res.json({ ok: true, token: signMemberToken(m) }); // other devices are signed out
    } catch (e) { fail(res, e, 'เปลี่ยนรหัสผ่านไม่สำเร็จ'); }
};

/** After a rejection: update the application and send it for review again. */
/** สมาชิกยกเลิกการเป็นสมาชิกด้วยตนเอง (ยืนยันด้วยรหัสผ่าน) — ออกจากระบบทุกอุปกรณ์ */
export const cancelMyMembership = async (req: MemberRequest, res: Response) => {
    try {
        const acc = req.member!;
        const password = typeof req.body.password === 'string' ? req.body.password.slice(0, 128) : '';
        if (!(await bcrypt.compare(password, acc.passwordHash))) return res.status(400).json({ error: 'รหัสผ่านไม่ถูกต้อง' });
        const reason = str(req.body.reason, 500);
        const m = await prisma.siteMember.update({
            where: { id: acc.id },
            data: { status: 'cancelled', reviewedAt: new Date(), reviewedBy: 'สมาชิกยกเลิกเอง', reviewNote: reason || null, tokenVersion: { increment: 1 } },
        });
        if (m.memberId) await prisma.member.update({ where: { id: m.memberId }, data: { status: 'ยกเลิก' } });
        await mail.cancelled(m, reason, false);
        void notifySite.cancelled(m.name, reason);
        res.json({ ok: true });
    } catch (e) { fail(res, e, 'ยกเลิกสมาชิกไม่สำเร็จ'); }
};

export const resubmit = async (req: MemberRequest, res: Response) => {
    try {
        if (req.member!.status !== 'rejected') return res.status(400).json({ error: 'ยื่นใบสมัครใหม่ได้เฉพาะใบสมัครที่ไม่ผ่านการพิจารณา' });
        const rules = await membership();
        const r = validateApplication(req.body, rules, req.member!.email);
        if ('error' in r) return res.status(400).json({ error: r.error });
        const now = new Date();
        const status = rules.autoApprove ? 'approved' : 'pending';
        const registerStatus = rules.autoApprove ? 'อนุมัติ' : 'รอตรวจสอบ';
        const memberId = req.member!.memberId
            ? (await prisma.member.update({ where: { id: req.member!.memberId }, data: { ...r.member, status: registerStatus } })).id
            : (await prisma.member.create({ data: { ...r.member, status: registerStatus } })).id;
        const m = await prisma.siteMember.update({
            where: { id: req.member!.id },
            data: { ...r.account, memberId, status, submittedAt: now, reviewNote: null, reviewedAt: rules.autoApprove ? now : null, reviewedBy: rules.autoApprove ? 'อนุมัติอัตโนมัติ' : null },
        });
        if (rules.autoApprove) await mail.approved(m, rules.approvedMessage, rules.feeGraceDays ?? 7);
        else { await mail.received(m); void notifySite.application(m.name, true); }
        res.json(await view(m.id));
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
        void notifySite.thread(t.title, t.authorName, yc);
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
        void notifySite.comment(thread.title, c.authorName);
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

// ─── Saved items (บันทึกไว้อ่าน) ─────────────────────────────
const BOOKMARK_KINDS = ['news', 'article', 'book', 'video', 'course', 'camp'];
const BOOKMARK_PATH = /^\/(news|news\/camps|knowledge\/[a-z-]+|about\/courses)\/[A-Za-z0-9._~%-]{1,200}$/;

export const listBookmarks = async (req: MemberRequest, res: Response) => {
    try {
        res.json(await prisma.siteBookmark.findMany({
            where: { memberId: req.member!.id }, orderBy: { createdAt: 'desc' }, take: 500,
            select: { path: true, kind: true, title: true, coverUrl: true, createdAt: true },
        }));
    } catch (e) { fail(res, e, 'โหลดรายการที่บันทึกไม่สำเร็จ'); }
};

/** POST { path, kind, title, coverUrl } — save; same path again just updates the title/picture. */
export const addBookmark = async (req: MemberRequest, res: Response) => {
    try {
        const path = str(req.body.path, 240), kind = str(req.body.kind, 20), title = str(req.body.title, 300);
        const cover = str(req.body.coverUrl, 1000);
        if (!BOOKMARK_PATH.test(path) || !BOOKMARK_KINDS.includes(kind) || !title) return res.status(400).json({ error: 'ข้อมูลไม่ถูกต้อง' });
        const memberId = req.member!.id;
        if ((await prisma.siteBookmark.count({ where: { memberId } })) >= 500) return res.status(400).json({ error: 'บันทึกได้สูงสุด 500 รายการ' });
        const coverUrl = /^https?:\/\//.test(cover) ? cover : null;
        await prisma.siteBookmark.upsert({
            where: { memberId_path: { memberId, path } },
            create: { memberId, path, kind, title, coverUrl },
            update: { title, coverUrl },
        });
        res.status(201).json({ ok: true });
    } catch (e) { fail(res, e, 'บันทึกไม่สำเร็จ'); }
};

/** DELETE ?path=/news/... */
export const removeBookmark = async (req: MemberRequest, res: Response) => {
    try {
        await prisma.siteBookmark.deleteMany({ where: { memberId: req.member!.id, path: str(req.query.path, 240) } });
        res.json({ ok: true });
    } catch (e) { fail(res, e, 'ลบไม่สำเร็จ'); }
};
