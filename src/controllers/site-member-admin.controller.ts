// ============================================================
// สมาชิกเว็บไซต์หลัก — staff review in เว็บ 2 (/api/site/members/*)
// Every decision is emailed to the applicant.
// ============================================================
import { Response } from 'express';
import { prisma } from '../lib/prisma';
import { AuthRequest } from '../middleware/auth.middleware';
import { issueToken } from '../lib/member-auth';
import { mail } from '../lib/site-mail';
import { readSettings } from './site.controller';

const str = (v: unknown, max = 1000) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const STATUSES = ['unverified', 'pending', 'approved', 'rejected', 'suspended', 'cancelled'];
const fail = (res: Response, err: unknown, msg: string) => {
    console.error(msg, err);
    return res.status(500).json({ error: msg });
};
const listSelect = {
    id: true, email: true, name: true, province: true, birthdate: true, status: true,
    createdAt: true, submittedAt: true, reviewedAt: true, reviewedBy: true, lastLoginAt: true,
} as const;

export const listMembers = async (req: AuthRequest, res: Response) => {
    try {
        const where: any = {};
        const status = str(req.query.status);
        const q = str(req.query.q, 100);
        if (STATUSES.includes(status)) where.status = status;
        if (q) where.OR = [{ name: { contains: q, mode: 'insensitive' } }, { email: { contains: q, mode: 'insensitive' } }];
        const [items, counts] = await Promise.all([
            prisma.siteMember.findMany({ where, orderBy: [{ submittedAt: { sort: 'desc', nulls: 'last' } }, { createdAt: 'desc' }], take: 500, select: listSelect }),
            prisma.siteMember.groupBy({ by: ['status'], _count: true }),
        ]);
        res.json({ items, counts: Object.fromEntries(counts.map(c => [c.status, c._count])) });
    } catch (e) { fail(res, e, 'โหลดรายชื่อสมาชิกไม่สำเร็จ'); }
};

export const getMember = async (req: AuthRequest, res: Response) => {
    try {
        const m = await prisma.siteMember.findUnique({ where: { id: String(req.params.id) } });
        if (!m) return res.status(404).json({ error: 'ไม่พบสมาชิก' });
        const [emails, threads, comments] = await Promise.all([
            prisma.siteEmailLog.findMany({ where: { memberId: m.id }, orderBy: { createdAt: 'desc' }, take: 30, select: { id: true, subject: true, kind: true, status: true, createdAt: true } }),
            prisma.siteThread.count({ where: { memberId: m.id } }),
            prisma.siteComment.count({ where: { memberId: m.id } }),
        ]);
        const { passwordHash: _p, tokenVersion: _v, ...safe } = m;
        res.json({ ...safe, emails, threads, comments });
    } catch (e) { fail(res, e, 'โหลดข้อมูลสมาชิกไม่สำเร็จ'); }
};

/** Change status and email the applicant. `from` lists the statuses this action is allowed from. */
async function decide(req: AuthRequest, res: Response, opts: { from: string[]; to: string; needReason?: boolean; send: (m: any, reason: string) => Promise<unknown> }) {
    const m = await prisma.siteMember.findUnique({ where: { id: String(req.params.id) } });
    if (!m) return res.status(404).json({ error: 'ไม่พบสมาชิก' });
    if (!opts.from.includes(m.status)) return res.status(400).json({ error: 'สถานะปัจจุบันทำรายการนี้ไม่ได้' });
    const reason = str(req.body.reason);
    if (opts.needReason && !reason) return res.status(400).json({ error: 'กรุณาระบุเหตุผล (ผู้สมัครจะเห็นข้อความนี้ในอีเมล)' });
    const updated = await prisma.siteMember.update({
        where: { id: m.id },
        data: {
            status: opts.to, reviewedAt: new Date(), reviewedBy: req.user?.username ?? null,
            reviewNote: opts.needReason ? reason : null,
            ...(opts.to === 'suspended' || opts.to === 'cancelled' ? { tokenVersion: { increment: 1 } } : {}), // sign out everywhere
        },
    });
    // keep the register record (เว็บ 2 → ข้อมูลสมาชิก) in step
    const registerStatus = opts.to === 'approved' ? 'อนุมัติ' : opts.to === 'rejected' ? 'ไม่อนุมัติ' : opts.to === 'cancelled' ? 'ยกเลิก' : null;
    if (updated.memberId && registerStatus) await prisma.member.update({ where: { id: updated.memberId }, data: { status: registerStatus } });
    const emailStatus = await opts.send(updated, reason);
    res.json({ status: updated.status, emailStatus });
}

export const approveMember = (req: AuthRequest, res: Response) =>
    decide(req, res, { from: ['pending', 'rejected'], to: 'approved', send: async m => { const r = (await readSettings()).membership; return mail.approved(m, r.approvedMessage, r.feeGraceDays ?? 7); } })
        .catch(e => fail(res, e, 'อนุมัติไม่สำเร็จ'));

export const rejectMember = (req: AuthRequest, res: Response) =>
    decide(req, res, { from: ['pending'], to: 'rejected', needReason: true, send: (m, r) => mail.rejected(m, r) })
        .catch(e => fail(res, e, 'บันทึกผลไม่สำเร็จ'));

export const suspendMember = (req: AuthRequest, res: Response) =>
    decide(req, res, { from: ['approved', 'pending'], to: 'suspended', needReason: true, send: (m, r) => mail.suspended(m, r) })
        .catch(e => fail(res, e, 'ระงับบัญชีไม่สำเร็จ'));

// POST /api/site/members/:id/cancel — ยกเลิกการเป็นสมาชิก (เหตุผลไม่บังคับ; ส่งอีเมลแจ้ง)
export const cancelMember = (req: AuthRequest, res: Response) =>
    decide(req, res, { from: ['approved', 'pending', 'suspended'], to: 'cancelled', send: (m, r) => mail.cancelled(m, r, true) })
        .catch(e => fail(res, e, 'ยกเลิกสมาชิกไม่สำเร็จ'));

export const reactivateMember = (req: AuthRequest, res: Response) =>
    decide(req, res, { from: ['suspended', 'cancelled'], to: 'approved', send: m => mail.reactivated(m) })
        .catch(e => fail(res, e, 'ยกเลิกการระงับไม่สำเร็จ'));

export const updateAdminNote = async (req: AuthRequest, res: Response) => {
    try {
        const m = await prisma.siteMember.update({ where: { id: String(req.params.id) }, data: { adminNote: str(req.body.adminNote, 2000) || null } });
        res.json({ adminNote: m.adminNote });
    } catch (e) { fail(res, e, 'บันทึกไม่สำเร็จ'); }
};

export const resendVerificationAdmin = async (req: AuthRequest, res: Response) => {
    try {
        const m = await prisma.siteMember.findUnique({ where: { id: String(req.params.id) } });
        if (!m || m.status !== 'unverified') return res.status(400).json({ error: 'ส่งได้เฉพาะบัญชีที่ยังไม่ยืนยันอีเมล' });
        res.json({ emailStatus: await mail.verify(m, await issueToken(m.id, 'verify', 48 * 60)) });
    } catch (e) { fail(res, e, 'ส่งอีเมลไม่สำเร็จ'); }
};

export const deleteMember = async (req: AuthRequest, res: Response) => {
    try {
        await prisma.siteMember.delete({ where: { id: String(req.params.id) } });
        res.json({ ok: true });
    } catch (e) { fail(res, e, 'ลบบัญชีไม่สำเร็จ'); }
};

// ─── Email log ───────────────────────────────────────────────
export const listEmails = async (req: AuthRequest, res: Response) => {
    try {
        const q = str(req.query.q, 100);
        const where = q ? { OR: [{ to: { contains: q, mode: 'insensitive' as const } }, { subject: { contains: q, mode: 'insensitive' as const } }] } : {};
        res.json(await prisma.siteEmailLog.findMany({ where, orderBy: { createdAt: 'desc' }, take: 200, select: { id: true, to: true, subject: true, kind: true, status: true, error: true, memberId: true, createdAt: true } }));
    } catch (e) { fail(res, e, 'โหลดประวัติอีเมลไม่สำเร็จ'); }
};

export const getEmail = async (req: AuthRequest, res: Response) => {
    try {
        const e = await prisma.siteEmailLog.findUnique({ where: { id: String(req.params.id) } });
        if (!e) return res.status(404).json({ error: 'ไม่พบอีเมล' });
        res.json(e);
    } catch (e) { fail(res, e, 'โหลดอีเมลไม่สำเร็จ'); }
};
