// ============================================================
// Automatic member emails — editable text (เว็บ 2 → เว็บไซต์หลัก → สมาชิก → อีเมลอัตโนมัติ).
// The text lives in SiteSetting "emailTemplates"; anything left empty falls back to the defaults
// below. Links (buttons) are fixed in code so an edited template can never point somewhere else.
//
// Placeholders: {name} everywhere, plus the ones listed in TEMPLATE_INFO for each kind.
// A paragraph whose placeholder has no value (e.g. no reason was given) is left out.
// ============================================================

export type MailTemplate = { subject: string; title: string; body: string; button: string; footnote: string };

export const TEMPLATE_KINDS = [
    'verify', 'received', 'approved', 'rejected', 'suspended', 'reactivated',
    'cancelled', 'cancelledByStaff', 'reset', 'alreadyRegistered',
] as const;
export type TemplateKind = typeof TEMPLATE_KINDS[number];

/** What each email is for, its placeholders and where its button goes — shown in the web-2 editor. */
export const TEMPLATE_INFO: Record<TemplateKind, { label: string; when: string; vars: Record<string, string>; button: string | null }> = {
    verify: { label: 'ยืนยันอีเมล', when: 'ส่งทันทีหลังกรอกใบสมัคร', vars: {}, button: 'ลิงก์ยืนยันอีเมล (อายุ 48 ชั่วโมง)' },
    received: { label: 'ได้รับใบสมัคร', when: 'หลังยืนยันอีเมล (กรณีต้องรอทีมงานอนุมัติ)', vars: {}, button: null },
    approved: {
        label: 'อนุมัติแล้ว', when: 'เมื่อทีมงานอนุมัติ หรืออนุมัติอัตโนมัติ',
        vars: { extra: 'ข้อความเพิ่มเติมในอีเมลแจ้งอนุมัติ (ตั้งในเงื่อนไขการสมัคร)', graceDays: 'จำนวนวันที่ต้องชำระค่าบำรุง' },
        button: 'หน้าเข้าสู่ระบบ',
    },
    rejected: { label: 'ไม่อนุมัติ', when: 'เมื่อทีมงานไม่อนุมัติใบสมัคร', vars: { reason: 'เหตุผลที่ทีมงานกรอก' }, button: 'หน้าสมัครสมาชิก' },
    suspended: { label: 'ระงับบัญชี', when: 'เมื่อทีมงานระงับบัญชี', vars: { reason: 'เหตุผลที่ทีมงานกรอก' }, button: 'หน้าติดต่อประสานงาน' },
    reactivated: { label: 'ยกเลิกการระงับ', when: 'เมื่อทีมงานเปิดบัญชีที่ถูกระงับให้ใช้ได้อีกครั้ง', vars: {}, button: 'หน้าเข้าสู่ระบบ' },
    cancelled: { label: 'ยกเลิกสมาชิก (สมาชิกขอเอง)', when: 'เมื่อสมาชิกกดยกเลิกในหน้าโปรไฟล์', vars: { reason: 'เหตุผลที่สมาชิกกรอก' }, button: 'หน้าสมัครสมาชิก' },
    cancelledByStaff: { label: 'ยกเลิกสมาชิก (โดยทีมงาน)', when: 'เมื่อทีมงานยกเลิกการเป็นสมาชิก', vars: { reason: 'เหตุผลที่ทีมงานกรอก' }, button: 'หน้าสมัครสมาชิก' },
    reset: { label: 'ตั้งรหัสผ่านใหม่', when: 'เมื่อสมาชิกกด "ลืมรหัสผ่าน"', vars: {}, button: 'ลิงก์ตั้งรหัสผ่านใหม่ (อายุ 30 นาที ใช้ได้ครั้งเดียว)' },
    alreadyRegistered: { label: 'อีเมลนี้มีบัญชีแล้ว', when: 'เมื่อมีคนสมัครซ้ำด้วยอีเมลที่มีบัญชีอยู่แล้ว', vars: {}, button: 'หน้าลืมรหัสผ่าน' },
};

// Paragraphs are separated by a blank line.
export const TEMPLATE_DEFAULTS: Record<TemplateKind, MailTemplate> = {
    verify: {
        subject: 'ยืนยันอีเมลเพื่อสมัครสมาชิก',
        title: 'สวัสดีคุณ{name}',
        body: 'ขอบคุณที่สมัครสมาชิกเว็บไซต์ กรุณากดปุ่มด้านล่างเพื่อยืนยันว่าอีเมลนี้เป็นของคุณ ใบสมัครจะถูกส่งให้ทีมงานพิจารณาหลังยืนยันอีเมลแล้ว',
        button: 'ยืนยันอีเมล',
        footnote: 'ลิงก์มีอายุ 48 ชั่วโมง หากคุณไม่ได้สมัครสมาชิก ไม่ต้องทำอะไร บัญชีจะไม่ถูกเปิดใช้งาน',
    },
    received: {
        subject: 'ได้รับใบสมัครสมาชิกแล้ว',
        title: 'ยืนยันอีเมลเรียบร้อย ใบสมัครอยู่ระหว่างพิจารณา',
        body: 'คุณ{name} ทีมงานได้รับใบสมัครของคุณแล้ว และจะแจ้งผลการพิจารณาทางอีเมลนี้\n\nคุณจะเข้าสู่ระบบได้หลังจากใบสมัครได้รับการอนุมัติ',
        button: '', footnote: '',
    },
    approved: {
        subject: 'ผลการสมัครสมาชิก: อนุมัติแล้ว',
        title: 'ยินดีต้อนรับสู่สมาชิกเว็บไซต์ 🎉',
        body: 'คุณ{name} ใบสมัครของคุณได้รับการอนุมัติแล้ว คุณเป็นสมาชิกแล้ว และเข้าสู่ระบบด้วยอีเมลกับรหัสผ่านที่ตั้งไว้ได้ทันที\n\n{extra}\n\nกรุณาแจ้งชำระค่าบำรุงสมาชิกเดือนแรก (แนบสลิปในหน้าโปรไฟล์) ภายใน {graceDays} วัน มิฉะนั้นเนื้อหาสำหรับสมาชิกจะถูกล็อกจนกว่าจะชำระ',
        button: 'เข้าสู่ระบบ', footnote: '',
    },
    rejected: {
        subject: 'ผลการสมัครสมาชิก',
        title: 'ใบสมัครยังไม่ผ่านการพิจารณา',
        body: 'คุณ{name} ขออภัย ใบสมัครของคุณยังไม่ผ่านการพิจารณาในครั้งนี้\n\nเหตุผล: {reason}\n\nคุณสามารถสมัครใหม่ด้วยอีเมลเดิมได้ที่หน้าสมัครสมาชิก',
        button: 'สมัครใหม่', footnote: '',
    },
    suspended: {
        subject: 'บัญชีสมาชิกถูกระงับ',
        title: 'บัญชีของคุณถูกระงับการใช้งาน',
        body: 'คุณ{name} บัญชีสมาชิกของคุณถูกระงับชั่วคราว\n\nเหตุผล: {reason}\n\nหากมีข้อสงสัย กรุณาติดต่อทีมงานผ่านหน้าติดต่อประสานงาน',
        button: 'ติดต่อทีมงาน', footnote: '',
    },
    reactivated: {
        subject: 'บัญชีสมาชิกกลับมาใช้งานได้แล้ว',
        title: 'บัญชีของคุณกลับมาใช้งานได้แล้ว',
        body: 'คุณ{name} ทีมงานได้ยกเลิกการระงับบัญชีของคุณแล้ว',
        button: 'เข้าสู่ระบบ', footnote: '',
    },
    cancelled: {
        subject: 'ยกเลิกการเป็นสมาชิกแล้ว',
        title: 'การเป็นสมาชิกของคุณถูกยกเลิกแล้ว',
        body: 'คุณ{name} เราได้ยกเลิกการเป็นสมาชิกตามที่คุณขอแล้ว\n\nเหตุผล: {reason}\n\nบัญชีนี้จะเข้าสู่ระบบไม่ได้อีก หากต้องการกลับมาเป็นสมาชิก สมัครใหม่ด้วยอีเมลเดิมได้ทุกเมื่อ',
        button: 'สมัครสมาชิกใหม่',
        footnote: 'หากคุณไม่ได้เป็นผู้ยกเลิก กรุณาติดต่อทีมงานโดยเร็ว',
    },
    cancelledByStaff: {
        subject: 'ยกเลิกการเป็นสมาชิกแล้ว',
        title: 'การเป็นสมาชิกของคุณถูกยกเลิกแล้ว',
        body: 'คุณ{name} ทีมงานได้ยกเลิกการเป็นสมาชิกของคุณแล้ว\n\nเหตุผล: {reason}\n\nบัญชีนี้จะเข้าสู่ระบบไม่ได้อีก หากต้องการกลับมาเป็นสมาชิก สมัครใหม่ด้วยอีเมลเดิมได้ทุกเมื่อ',
        button: 'สมัครสมาชิกใหม่',
        footnote: 'หากมีข้อสงสัย กรุณาติดต่อทีมงานผ่านหน้าติดต่อประสานงาน',
    },
    reset: {
        subject: 'ตั้งรหัสผ่านใหม่',
        title: 'คำขอตั้งรหัสผ่านใหม่',
        body: 'คุณ{name} เราได้รับคำขอตั้งรหัสผ่านใหม่สำหรับบัญชีของคุณ',
        button: 'ตั้งรหัสผ่านใหม่',
        footnote: 'ลิงก์มีอายุ 30 นาทีและใช้ได้ครั้งเดียว หากคุณไม่ได้ขอ ไม่ต้องทำอะไร รหัสผ่านเดิมยังใช้ได้',
    },
    alreadyRegistered: {
        subject: 'มีการสมัครสมาชิกด้วยอีเมลของคุณ',
        title: 'อีเมลนี้มีบัญชีอยู่แล้ว',
        body: 'มีผู้พยายามสมัครสมาชิกด้วยอีเมลนี้ ซึ่งมีบัญชีอยู่แล้ว หากเป็นคุณ ให้เข้าสู่ระบบ หรือตั้งรหัสผ่านใหม่หากจำไม่ได้',
        button: 'ตั้งรหัสผ่านใหม่',
        footnote: 'หากไม่ใช่คุณ ไม่ต้องทำอะไร บัญชีของคุณยังปลอดภัย',
    },
};

const fill = (text: string, vars: Record<string, string>) => text.replace(/\{(\w+)\}/g, (all, k) => (k in vars ? vars[k] : all));
/** true when the text uses a placeholder that has no value (so that paragraph is skipped). */
const missing = (text: string, vars: Record<string, string>) => [...text.matchAll(/\{(\w+)\}/g)].some(([, k]) => k in vars && !vars[k].trim());

/** Saved text over the defaults, field by field (an emptied subject/title/body/button means "use the default"). */
export function effectiveTemplate(kind: TemplateKind, saved?: Partial<MailTemplate> | null): MailTemplate {
    const d = TEMPLATE_DEFAULTS[kind];
    const s = saved || {};
    const pick = (k: keyof MailTemplate) => (typeof s[k] === 'string' && s[k]!.trim() ? s[k]!.trim() : d[k]);
    return {
        subject: pick('subject'), title: pick('title'), body: pick('body'),
        // a button is needed whenever the email carries a link, so an empty label falls back too
        button: pick('button'),
        // the footnote may be removed on purpose: only fall back when it was never saved
        footnote: typeof s.footnote === 'string' ? s.footnote.trim() : d.footnote,
    };
}

/** The template with placeholders filled in, ready for layout(). */
export function renderTemplate(t: MailTemplate, vars: Record<string, string>) {
    const paragraphs = t.body.split(/\n\s*\n/).map(p => p.trim()).filter(p => p && !missing(p, vars)).map(p => fill(p, vars));
    return {
        subject: fill(t.subject, vars).replace(/\s+/g, ' ').slice(0, 200),
        title: fill(t.title, vars),
        paragraphs,
        button: fill(t.button, vars),
        footnote: missing(t.footnote, vars) ? '' : fill(t.footnote, vars),
    };
}
