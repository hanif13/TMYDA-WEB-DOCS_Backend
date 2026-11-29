// ============================================================
// Emails to website members (สมาชิกเว็บไซต์หลัก).
// MEMBER_EMAIL_MODE=smtp sends through SMTP_*; anything else only records the email
// in SiteEmailLog (status "logged") so it can be read in เว็บ 2 without mailing anyone.
// Every email is logged either way.
// ============================================================
import crypto from 'crypto';
import nodemailer from 'nodemailer';
import { prisma } from './prisma';
import { effectiveTemplate, renderTemplate, MailTemplate, TemplateKind } from './mail-templates';

export const PUBLIC_SITE_URL = (process.env.PUBLIC_SITE_URL || 'http://localhost:3100').replace(/\/$/, '');
const ORG = 'กลุ่มฟิตยะตุลฮัก';

let transport: ReturnType<typeof nodemailer.createTransport> | null = null;
function smtp() {
    if (!transport) {
        transport = nodemailer.createTransport({
            host: process.env.SMTP_HOST,
            port: Number(process.env.SMTP_PORT) || 587,
            secure: process.env.SMTP_SECURE === 'true',
            // Google shows App Passwords in groups of 4 ("abcd efgh …"); spaces are not part of the password
            auth: process.env.SMTP_USER ? { user: process.env.SMTP_USER, pass: (process.env.SMTP_PASS ?? '').replace(/\s/g, '') } : undefined,
        });
    }
    return transport;
}

const esc = (s: string) => s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));

/** Simple branded layout. `paragraphs` are plain text (escaped); `button` is an optional call to action. */
/** Unsubscribe link for news emails (no login needed; signed so it only works for that member). */
const unsubSecret = () => `${process.env.MEMBER_JWT_SECRET || process.env.JWT_SECRET}:unsubscribe`;
export function unsubscribeToken(memberId: string) {
    const sig = crypto.createHmac('sha256', unsubSecret()).update(memberId).digest('base64url').slice(0, 32);
    return `${memberId}.${sig}`;
}
export function memberFromUnsubscribeToken(token: string): string | null {
    const [id, sig] = String(token).split('.');
    if (!id || !sig) return null;
    const expected = unsubscribeToken(id).split('.')[1];
    return sig.length === expected.length && crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected)) ? id : null;
}
export const unsubscribeUrl = (memberId: string) => `${PUBLIC_SITE_URL}/unsubscribe?token=${encodeURIComponent(unsubscribeToken(memberId))}`;

export function layout(title: string, paragraphs: string[], button?: { label: string; url: string }, footnote?: string, unsubscribe?: string) {
    const body = paragraphs.map(p => `<p style="margin:0 0 14px;line-height:1.7">${esc(p).replace(/\n/g, '<br>')}</p>`).join('');
    const btn = button
        ? `<p style="margin:22px 0"><a href="${esc(button.url)}" style="display:inline-block;background:#1d4ed8;color:#fff;text-decoration:none;font-weight:bold;padding:12px 22px;border-radius:10px">${esc(button.label)}</a></p>
           <p style="margin:0 0 14px;font-size:13px;color:#64748b">หากกดปุ่มไม่ได้ ให้คัดลอกลิงก์นี้ไปเปิดในเบราว์เซอร์:<br><span style="word-break:break-all">${esc(button.url)}</span></p>`
        : '';
    const note = footnote ? `<p style="margin:18px 0 0;font-size:13px;color:#64748b">${esc(footnote)}</p>` : '';
    return `<!doctype html><html lang="th"><body style="margin:0;background:#f1f5f9;font-family:Tahoma,Arial,sans-serif;color:#0f172a">
<div style="max-width:560px;margin:0 auto;padding:24px">
<div style="background:#0f2a4a;color:#fff;border-radius:14px 14px 0 0;padding:18px 24px;font-weight:bold">${ORG}</div>
<div style="background:#fff;border-radius:0 0 14px 14px;padding:24px">
<h1 style="font-size:20px;margin:0 0 16px">${esc(title)}</h1>${body}${btn}${note}
</div>
<p style="font-size:12px;color:#94a3b8;text-align:center;margin:16px 0 0">${unsubscribe
    ? `คุณได้รับอีเมลนี้เพราะเป็นสมาชิกเว็บไซต์ · <a href="${esc(unsubscribe)}" style="color:#64748b">ยกเลิกการรับอีเมลข่าวสาร</a>`
    : 'อีเมลนี้ส่งจากระบบอัตโนมัติ กรุณาอย่าตอบกลับ'} · ${esc(PUBLIC_SITE_URL)}</p>
</div></body></html>`;
}

/** "ชื่อ <email>" or "email" → { name, email } (the sender in SMTP_FROM). */
function parseFrom(from: string) {
    const m = /^\s*(.*?)\s*<([^>]+)>\s*$/.exec(from);
    return m ? { name: m[1] || ORG, email: m[2] } : { name: ORG, email: from.trim() };
}

/**
 * Brevo transactional email over HTTPS (MEMBER_EMAIL_MODE=brevo + BREVO_API_KEY).
 * Railway blocks outbound SMTP below its Pro plan, so production sends through this API instead.
 * The sender (SMTP_FROM, or BREVO_SENDER) must be a verified sender in Brevo.
 */
async function sendViaBrevo(to: string, subject: string, html: string, headers?: Record<string, string>) {
    const key = process.env.BREVO_API_KEY;
    if (!key) throw new Error('BREVO_API_KEY is not set');
    const res = await fetch('https://api.brevo.com/v3/smtp/email', {
        method: 'POST',
        headers: { 'api-key': key, 'Content-Type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({ sender: parseFrom(process.env.BREVO_SENDER || process.env.SMTP_FROM || ''), to: [{ email: to }], subject, htmlContent: html, ...(headers ? { headers } : {}) }),
        signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) throw new Error(`Brevo ${res.status}: ${(await res.text()).slice(0, 300)}`);
}

/**
 * Gmail through a Google Apps Script web app (MEMBER_EMAIL_MODE=gas): free, sends from the Gmail
 * account that owns the script, over HTTPS (Railway blocks SMTP). GAS_MAIL_URL is the web app URL,
 * GAS_MAIL_SECRET must match the script's MAIL_SECRET property. Script: docs/gmail-apps-script.gs
 */
async function sendViaAppsScript(to: string, subject: string, html: string) {
    const url = process.env.GAS_MAIL_URL, secret = process.env.GAS_MAIL_SECRET;
    if (!url || !secret) throw new Error('GAS_MAIL_URL / GAS_MAIL_SECRET is not set');
    const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' }, // Apps Script reads the raw body
        body: JSON.stringify({ secret, to, subject, html, name: parseFrom(process.env.SMTP_FROM || '').name }),
        redirect: 'follow',
        signal: AbortSignal.timeout(30_000),
    });
    const text = await res.text();
    let data: any = null;
    try { data = JSON.parse(text); } catch { /* not JSON: an HTML error page from Google */ }
    if (!res.ok || !data?.ok) throw new Error(`Apps Script: ${data?.error ?? `${res.status} ${text.slice(0, 200)}`}`);
}

export async function sendMemberEmail(opts: {
    to: string; kind: string; memberId?: string; subject: string;
    title: string; paragraphs: string[]; button?: { label: string; url: string }; footnote?: string;
    /** news emails: adds the unsubscribe link (footer + List-Unsubscribe header) and links the log to the mailing */
    mailingId?: string;
}) {
    const unsub = opts.mailingId && opts.memberId ? unsubscribeUrl(opts.memberId) : undefined;
    const html = layout(opts.title, opts.paragraphs, opts.button, opts.footnote, unsub);
    const subject = `${opts.subject} | ${ORG}`;
    let status = 'logged';
    let error: string | null = null;
    const mode = process.env.MEMBER_EMAIL_MODE;
    if (mode === 'smtp' || mode === 'brevo' || mode === 'gas') {
        try {
            const headers = unsub ? { 'List-Unsubscribe': `<${unsub}>` } : undefined;
            if (mode === 'gas') await sendViaAppsScript(opts.to, subject, html);
            else if (mode === 'brevo') await sendViaBrevo(opts.to, subject, html, headers);
            else await smtp().sendMail({ from: process.env.SMTP_FROM, to: opts.to, subject, html, headers });
            status = 'sent';
        } catch (e: any) {
            status = 'failed';
            error = String(e?.message || e).slice(0, 500);
            console.error('[site-mail] send failed:', error);
        }
    }
    await prisma.siteEmailLog.create({ data: { to: opts.to, subject, kind: opts.kind, html, status, error, memberId: opts.memberId ?? null, mailingId: opts.mailingId ?? null } });
    return status;
}

// ─── Messages used by the member flow ─────────────────────────
// Text comes from the editable templates (lib/mail-templates.ts, SiteSetting "emailTemplates");
// the links stay here in code.
type M = { id: string; email: string; name: string };

export const EMAIL_TEMPLATE_KEY = 'emailTemplates';

export async function savedTemplates(): Promise<Partial<Record<TemplateKind, Partial<MailTemplate>>>> {
    try {
        const row = await prisma.siteSetting.findUnique({ where: { key: EMAIL_TEMPLATE_KEY } });
        return (row?.value as any) || {};
    } catch { return {}; } // never let a settings problem stop a verification or reset email
}

/** Fills one template; also used by the web-2 preview. */
export function buildTemplateEmail(kind: TemplateKind, saved: Partial<MailTemplate> | null | undefined, vars: Record<string, string>) {
    const r = renderTemplate(effectiveTemplate(kind, saved), vars);
    const url = TEMPLATE_URLS[kind](vars.token || '');
    return { subject: r.subject, title: r.title, paragraphs: r.paragraphs, button: url ? { label: r.button, url } : undefined, footnote: r.footnote || undefined };
}

const TEMPLATE_URLS: Record<TemplateKind, (token: string) => string | null> = {
    verify: t => `${PUBLIC_SITE_URL}/verify-email?token=${t}`,
    received: () => null,
    approved: () => `${PUBLIC_SITE_URL}/login`,
    rejected: () => `${PUBLIC_SITE_URL}/register`,
    suspended: () => `${PUBLIC_SITE_URL}/contact`,
    reactivated: () => `${PUBLIC_SITE_URL}/login`,
    cancelled: () => `${PUBLIC_SITE_URL}/register`,
    cancelledByStaff: () => `${PUBLIC_SITE_URL}/register`,
    reset: t => `${PUBLIC_SITE_URL}/reset-password?token=${t}`,
    alreadyRegistered: () => `${PUBLIC_SITE_URL}/forgot-password`,
};

async function send(kind: TemplateKind, logKind: string, m: M, vars: Record<string, string> = {}) {
    const saved = (await savedTemplates())[kind];
    return sendMemberEmail({ to: m.email, memberId: m.id, kind: logKind, ...buildTemplateEmail(kind, saved, { name: m.name, ...vars }) });
}

export const mail = {
    verify: (m: M, token: string) => send('verify', 'verify', m, { token }),
    received: (m: M) => send('received', 'received', m),
    approved: (m: M, extra: string, graceDays = 7) => send('approved', 'approved', m, { extra: extra || '', graceDays: String(graceDays) }),
    rejected: (m: M, reason: string) => send('rejected', 'rejected', m, { reason: reason || '' }),
    suspended: (m: M, reason: string) => send('suspended', 'suspended', m, { reason: reason || '' }),
    reactivated: (m: M) => send('reactivated', 'reactivated', m),
    cancelled: (m: M, reason: string, byStaff: boolean) => send(byStaff ? 'cancelledByStaff' : 'cancelled', 'cancelled', m, { reason: reason || '' }),
    reset: (m: M, token: string) => send('reset', 'reset', m, { token }),
    alreadyRegistered: (m: M) => send('alreadyRegistered', 'already-registered', m),
};
