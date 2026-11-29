// ============================================================
// เว็บ 2: edit the automatic member emails (lib/mail-templates.ts).
// GET    /api/site/email-templates          every kind: info, default text, saved text
// PUT    /api/site/email-templates/:kind    save one kind
// DELETE /api/site/email-templates/:kind    back to the default text
// POST   /api/site/email-templates/preview  { kind, template } → { subject, html }
// ============================================================
import { Response } from 'express';
import { AuthRequest } from '../middleware/auth.middleware';
import { prisma } from '../lib/prisma';
import { EMAIL_TEMPLATE_KEY, buildTemplateEmail, layout, savedTemplates } from '../lib/site-mail';
import { MailTemplate, TEMPLATE_DEFAULTS, TEMPLATE_INFO, TEMPLATE_KINDS, TemplateKind, effectiveTemplate } from '../lib/mail-templates';
import { readSettings } from './site.controller';

const LIMITS: Record<keyof MailTemplate, number> = { subject: 200, title: 300, body: 10_000, button: 60, footnote: 1_000 };
const isKind = (k: string): k is TemplateKind => (TEMPLATE_KINDS as readonly string[]).includes(k);

function cleanTemplate(body: any): MailTemplate {
    const out = {} as MailTemplate;
    for (const k of Object.keys(LIMITS) as (keyof MailTemplate)[]) {
        const v = body && typeof body[k] === 'string' ? body[k] : '';
        out[k] = v.replace(/\r\n/g, '\n').trim().slice(0, LIMITS[k]);
    }
    return out;
}

async function writeAll(all: Record<string, any>) {
    await prisma.siteSetting.upsert({ where: { key: EMAIL_TEMPLATE_KEY }, create: { key: EMAIL_TEMPLATE_KEY, value: all }, update: { value: all } });
}

function listing(saved: Record<string, any>) {
    return TEMPLATE_KINDS.map(kind => ({
        kind, ...TEMPLATE_INFO[kind],
        defaults: TEMPLATE_DEFAULTS[kind],
        current: effectiveTemplate(kind, saved[kind]),
        customized: !!saved[kind],
    }));
}

export const listEmailTemplates = async (_req: AuthRequest, res: Response) => {
    try { res.json(listing(await savedTemplates())); }
    catch (e) { console.error(e); res.status(500).json({ error: 'โหลดเทมเพลตอีเมลไม่สำเร็จ' }); }
};

export const saveEmailTemplate = async (req: AuthRequest, res: Response) => {
    try {
        const kind = String(req.params.kind);
        if (!isKind(kind)) return res.status(400).json({ error: 'ไม่รู้จักอีเมลประเภทนี้' });
        const t = cleanTemplate(req.body);
        if (!t.subject || !t.title || !t.body) return res.status(400).json({ error: 'กรุณากรอกหัวเรื่อง หัวข้อ และเนื้อความ' });
        if (TEMPLATE_INFO[kind].button && !t.button) return res.status(400).json({ error: 'อีเมลนี้มีปุ่มลิงก์ กรุณากรอกข้อความบนปุ่ม' });
        const all = { ...(await savedTemplates()), [kind]: t };
        await writeAll(all);
        res.json(listing(all));
    } catch (e) { console.error(e); res.status(500).json({ error: 'บันทึกเทมเพลตอีเมลไม่สำเร็จ' }); }
};

export const resetEmailTemplate = async (req: AuthRequest, res: Response) => {
    try {
        const kind = String(req.params.kind);
        if (!isKind(kind)) return res.status(400).json({ error: 'ไม่รู้จักอีเมลประเภทนี้' });
        const all: Record<string, any> = { ...(await savedTemplates()) };
        delete all[kind];
        await writeAll(all);
        res.json(listing(all));
    } catch (e) { console.error(e); res.status(500).json({ error: 'คืนค่าเริ่มต้นไม่สำเร็จ' }); }
};

export const previewEmailTemplate = async (req: AuthRequest, res: Response) => {
    try {
        const kind = String(req.body?.kind);
        if (!isKind(kind)) return res.status(400).json({ error: 'ไม่รู้จักอีเมลประเภทนี้' });
        const rules: any = (await readSettings()).membership || {};
        const e = buildTemplateEmail(kind, cleanTemplate(req.body?.template), {
            name: 'สมาชิกตัวอย่าง', reason: 'ตัวอย่างเหตุผลที่กรอกไว้',
            extra: rules.approvedMessage || '', graceDays: String(rules.feeGraceDays ?? 7), token: 'example',
        });
        res.json({ subject: e.subject, html: layout(e.title, e.paragraphs, e.button, e.footnote) });
    } catch (e) { console.error(e); res.status(500).json({ error: 'แสดงตัวอย่างไม่สำเร็จ' }); }
};
