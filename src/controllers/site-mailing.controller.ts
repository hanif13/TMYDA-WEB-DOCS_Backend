// ============================================================
// อีเมลข่าวสารถึงสมาชิกเว็บไซต์ — written in web 2, sent to the chosen members.
// Draft → (test email) → send. Sending runs in the background one email at a time; every
// email is recorded in SiteEmailLog with the mailing id. Members who unsubscribed are skipped.
// ============================================================
import { Request, Response } from 'express';
import { prisma } from '../lib/prisma';
import { AuthRequest } from '../middleware/auth.middleware';
import { layout, memberFromUnsubscribeToken, sendMemberEmail } from '../lib/site-mail';

const str = (v: unknown, max = 5000) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const fail = (res: Response, err: unknown, msg: string) => { console.error(msg, err); return res.status(500).json({ error: msg }); };
const AUDIENCES = ['approved', 'verified'] as const;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
/** Pause between emails so the mail server is not flooded. */
const GAP_MS = Number(process.env.MAILING_GAP_MS || 400);

function fields(body: any) {
    const subject = str(body.subject, 200), title = str(body.title, 200), text = str(body.body, 20000);
    const buttonLabel = str(body.buttonLabel, 60) || null, buttonUrl = str(body.buttonUrl, 500) || null;
    const audience = AUDIENCES.includes(body.audience) ? body.audience : 'approved';
    const provinces: string[] = Array.isArray(body.provinces) ? body.provinces.map((p: unknown) => str(p, 80)).filter(Boolean).slice(0, 80) : [];
    const errors: string[] = [];
    if (!subject) errors.push('กรุณากรอกหัวเรื่องอีเมล');
    if (!text) errors.push('กรุณากรอกเนื้อหา');
    if (buttonUrl && !/^https?:\/\//i.test(buttonUrl)) errors.push('ลิงก์ปุ่มต้องขึ้นต้นด้วย http:// หรือ https://');
    if (!!buttonLabel !== !!buttonUrl) errors.push('ใส่ทั้งข้อความปุ่มและลิงก์ หรือเว้นว่างทั้งคู่');
    return { errors, data: { subject, title: title || subject, body: text, buttonLabel, buttonUrl, audience, provinces } };
}

/** Members who will receive it: approved (or approved + pending), email verified, not unsubscribed. */
function audienceWhere(audience: string, provinces: string[]) {
    return {
        status: audience === 'verified' ? { in: ['approved', 'pending'] } : 'approved',
        emailVerifiedAt: { not: null },
        emailOptOut: false,
        ...(provinces.length ? { province: { in: provinces } } : {}),
    };
}
const paragraphsOf = (body: string) => body.split(/\n\s*\n/).map(p => p.trim()).filter(Boolean);
const button = (m: { buttonLabel: string | null; buttonUrl: string | null }) => (m.buttonLabel && m.buttonUrl ? { label: m.buttonLabel, url: m.buttonUrl } : undefined);
const greet = (name: string) => `เรียน คุณ${name}`;

// GET /api/site/mailings
export const listMailings = async (_req: AuthRequest, res: Response) => {
    try { res.json(await prisma.siteMailing.findMany({ orderBy: { createdAt: 'desc' }, take: 100 })); }
    catch (e) { fail(res, e, 'โหลดรายการอีเมลไม่สำเร็จ'); }
};

// GET /api/site/mailings/meta → provinces of members + how many unsubscribed
export const mailingMeta = async (_req: AuthRequest, res: Response) => {
    try {
        const rows = await prisma.siteMember.groupBy({ by: ['province'], where: { status: { in: ['approved', 'pending'] }, emailVerifiedAt: { not: null } }, _count: true });
        const optedOut = await prisma.siteMember.count({ where: { emailOptOut: true } });
        res.json({ provinces: rows.filter(r => r.province).map(r => ({ name: r.province!, count: r._count })).sort((a, b) => b.count - a.count), optedOut });
    } catch (e) { fail(res, e, 'โหลดข้อมูลสมาชิกไม่สำเร็จ'); }
};

// POST /api/site/mailings/count  { audience, provinces }
export const audienceCount = async (req: AuthRequest, res: Response) => {
    try {
        const { data } = fields({ ...req.body, subject: 'x', body: 'x' });
        res.json({ count: await prisma.siteMember.count({ where: audienceWhere(data.audience, data.provinces) as any }) });
    } catch (e) { fail(res, e, 'นับผู้รับไม่สำเร็จ'); }
};

// POST /api/site/mailings/preview  { ...fields } → html (as a member named "ตัวอย่าง" would see it)
export const previewMailing = async (req: AuthRequest, res: Response) => {
    const { data } = fields(req.body ?? {});
    const html = layout(data.title || 'หัวข้ออีเมล', [greet('ตัวอย่าง สมาชิก'), ...paragraphsOf(data.body || 'เนื้อหาอีเมล')], button(data), undefined, '#');
    res.type('html').send(html);
};

// GET /api/site/mailings/:id  (with the per-recipient log)
export const getMailing = async (req: AuthRequest, res: Response) => {
    try {
        const m = await prisma.siteMailing.findUnique({ where: { id: String(req.params.id) } });
        if (!m) return res.status(404).json({ error: 'ไม่พบอีเมลนี้' });
        const log = await prisma.siteEmailLog.findMany({ where: { mailingId: m.id }, select: { id: true, to: true, status: true, error: true, createdAt: true }, orderBy: { createdAt: 'asc' } });
        res.json({ ...m, log });
    } catch (e) { fail(res, e, 'โหลดอีเมลไม่สำเร็จ'); }
};

// POST /api/site/mailings (draft)
export const createMailing = async (req: AuthRequest, res: Response) => {
    const { errors, data } = fields(req.body ?? {});
    if (errors.length) return res.status(400).json({ error: errors.join(' · ') });
    try { res.status(201).json(await prisma.siteMailing.create({ data: { ...data, createdBy: req.user?.username ?? null } })); }
    catch (e) { fail(res, e, 'บันทึกฉบับร่างไม่สำเร็จ'); }
};

// PUT /api/site/mailings/:id (draft only)
export const updateMailing = async (req: AuthRequest, res: Response) => {
    const { errors, data } = fields(req.body ?? {});
    if (errors.length) return res.status(400).json({ error: errors.join(' · ') });
    try {
        const r = await prisma.siteMailing.updateMany({ where: { id: String(req.params.id), status: 'draft' }, data });
        if (!r.count) return res.status(409).json({ error: 'แก้ไขได้เฉพาะฉบับร่าง (อีเมลที่ส่งแล้วแก้ไม่ได้)' });
        res.json(await prisma.siteMailing.findUnique({ where: { id: String(req.params.id) } }));
    } catch (e) { fail(res, e, 'บันทึกฉบับร่างไม่สำเร็จ'); }
};

// DELETE /api/site/mailings/:id (draft only)
export const deleteMailing = async (req: AuthRequest, res: Response) => {
    try {
        const r = await prisma.siteMailing.deleteMany({ where: { id: String(req.params.id), status: 'draft' } });
        if (!r.count) return res.status(409).json({ error: 'ลบได้เฉพาะฉบับร่าง' });
        res.json({ ok: true });
    } catch (e) { fail(res, e, 'ลบไม่สำเร็จ'); }
};

// POST /api/site/mailings/:id/test  { to } — one email to the given address, marked [ทดสอบ]
export const testMailing = async (req: AuthRequest, res: Response) => {
    try {
        const to = str(req.body?.to, 200);
        if (!EMAIL_RE.test(to)) return res.status(400).json({ error: 'กรุณาระบุอีเมลที่จะรับฉบับทดสอบ' });
        const m = await prisma.siteMailing.findUnique({ where: { id: String(req.params.id) } });
        if (!m) return res.status(404).json({ error: 'ไม่พบอีเมลนี้' });
        const status = await sendMemberEmail({
            to, kind: 'mailing-test', subject: `[ทดสอบ] ${m.subject}`, title: m.title,
            paragraphs: [greet('ตัวอย่าง สมาชิก'), ...paragraphsOf(m.body)], button: button(m),
        });
        res.json({ ok: true, status });
    } catch (e) { fail(res, e, 'ส่งฉบับทดสอบไม่สำเร็จ'); }
};

// POST /api/site/mailings/:id/send — starts sending in the background; poll GET /:id for progress
export const sendMailing = async (req: AuthRequest, res: Response) => {
    try {
        const id = String(req.params.id);
        const m = await prisma.siteMailing.findUnique({ where: { id } });
        if (!m) return res.status(404).json({ error: 'ไม่พบอีเมลนี้' });
        const members = await prisma.siteMember.findMany({ where: audienceWhere(m.audience, m.provinces) as any, select: { id: true, email: true, name: true } });
        if (!members.length) return res.status(400).json({ error: 'ไม่มีสมาชิกที่ตรงกับกลุ่มผู้รับ' });
        // claim it, so a double click cannot send twice
        const claimed = await prisma.siteMailing.updateMany({
            where: { id, status: 'draft' },
            data: { status: 'sending', total: members.length, sent: 0, failed: 0, sentBy: req.user?.username ?? null, sentAt: new Date() },
        });
        if (!claimed.count) return res.status(409).json({ error: 'อีเมลนี้ส่งไปแล้ว' });
        res.json({ ok: true, total: members.length });

        void (async () => {
            for (const mem of members) {
                // re-check: the member may have unsubscribed while this was running
                const still = await prisma.siteMember.findUnique({ where: { id: mem.id }, select: { emailOptOut: true } });
                if (still?.emailOptOut) continue;
                const status = await sendMemberEmail({
                    to: mem.email, memberId: mem.id, mailingId: id, kind: 'mailing', subject: m.subject, title: m.title,
                    paragraphs: [greet(mem.name), ...paragraphsOf(m.body)], button: button(m),
                }).catch(() => 'failed');
                await prisma.siteMailing.update({ where: { id }, data: status === 'failed' ? { failed: { increment: 1 } } : { sent: { increment: 1 } } });
                if (GAP_MS) await new Promise(r => setTimeout(r, GAP_MS));
            }
            await prisma.siteMailing.update({ where: { id }, data: { status: 'sent' } });
        })().catch(e => console.error('[mailing] send loop failed:', e));
    } catch (e) { fail(res, e, 'เริ่มส่งอีเมลไม่สำเร็จ'); }
};

// ─── Member side ─────────────────────────────────────────────
// POST /api/member/unsubscribe  { token } — from the link in a news email (no login)
export const unsubscribe = async (req: Request, res: Response) => {
    try {
        const id = memberFromUnsubscribeToken(String(req.body?.token ?? ''));
        if (!id) return res.status(400).json({ error: 'ลิงก์ไม่ถูกต้องหรือหมดอายุ' });
        const resubscribe = req.body?.resubscribe === true;
        const m = await prisma.siteMember.update({ where: { id }, data: { emailOptOut: !resubscribe } }).catch(() => null);
        if (!m) return res.status(404).json({ error: 'ไม่พบบัญชีสมาชิก' });
        res.json({ ok: true, emailOptOut: m.emailOptOut, email: m.email.replace(/^(.).*(@.*)$/, '$1***$2') });
    } catch (e) { fail(res, e, 'บันทึกไม่สำเร็จ'); }
};
