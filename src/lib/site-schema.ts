// ============================================================
// เว็บไซต์หลัก — shape of every editable section.
// Request bodies are cleaned against these shapes, so unknown fields are dropped
// and every field always has the expected type.
// ============================================================

// 's' text · 'n' number (or null) · 'b' boolean · 'S' list of text
// { ... } nested object · [{ ... }] list of objects
export type Shape = 's' | 'n' | 'b' | 'S' | { [key: string]: Shape } | [{ [key: string]: Shape }];

const MAX_TEXT = 50_000;
const MAX_ITEMS = 300;

export function clean(shape: Shape, v: any): any {
    if (shape === 's') return typeof v === 'string' ? v.trim().slice(0, MAX_TEXT) : typeof v === 'number' ? String(v) : '';
    if (shape === 'n') {
        if (v === '' || v === null || v === undefined) return null;
        const n = Number(v);
        return Number.isFinite(n) ? n : null;
    }
    if (shape === 'b') return v === true || v === 'true';
    if (shape === 'S') {
        return Array.isArray(v)
            ? v.filter((x): x is string => typeof x === 'string' && !!x.trim()).map(x => x.trim().slice(0, 2000)).slice(0, MAX_ITEMS)
            : [];
    }
    if (Array.isArray(shape)) {
        return Array.isArray(v) ? v.slice(0, MAX_ITEMS).map(item => clean(shape[0], item)) : [];
    }
    const src = v && typeof v === 'object' && !Array.isArray(v) ? v : {};
    const out: Record<string, any> = {};
    for (const key of Object.keys(shape)) out[key] = clean(shape[key], src[key]);
    return out;
}

// ─── Single-page settings (SiteSetting key → JSON) ────────────
const boardShape: Shape = { name: 's', description: 's', tags: 'S' };
const docShape: Shape = { updated: 's', intro: 's', sections: [{ title: 's', body: 's' }] };

export const SETTING_SHAPES: Record<string, Shape> = {
    home: { heroBadge: 's', heroTitle: 's', heroSubtitle: 's', highlight: { enabled: 'b', text: 's', href: 's' } },
    contact: {
        address: 's', phone: 's', email: 's', hours: 's', mapUrl: 's',
        facebook: 's', youtube: 's', tiktok: 's', instagram: 's', line: 's',
    },
    about: {
        intro: 's', vision: 's', missions: 'S',
        values: [{ title: 's', text: 's' }],
        stats: [{ label: 's', value: 's' }],
        history: [{ year: 's', text: 's' }],
        units: [{ name: 's', children: 'S' }],
    },
    donation: {
        intro: 's', bankName: 's', branch: 's', accountName: 's', accountNo: 's',
        promptPay: 's', qrUrl: 's', note: 's',
        funds: [{ title: 's', text: 's', tone: 's' }],
    },
    webboard: { rules: 'S', youthCare: boardShape, general: boardShape },
    privacy: docShape,
    terms: docShape,
};

export const SETTING_DEFAULTS: Record<string, any> = Object.fromEntries(
    Object.entries(SETTING_SHAPES).map(([key, shape]) => [key, clean(shape, {})]),
);
SETTING_DEFAULTS.home.heroBadge = 'ศูนย์กลางสื่อสาร • แหล่งรวมข้อมูล • ชุมชนออนไลน์';
SETTING_DEFAULTS.home.heroTitle = 'กลุ่มฟิตยะตุลฮัก\nสมาคมพัฒนาเยาวชนมุสลิมไทย';

// ─── List content (SiteContent.type) ──────────────────────────
// categories: allowed values for SiteContent.category (undefined = free text)
export const CONTENT_TYPES: Record<string, { label: string; categories?: string[]; data: Shape }> = {
    article: {
        label: 'บทความ',
        categories: ['academic', 'encyclopedia', 'biography', 'youth-advice'],
        data: { excerpt: 's', body: 's', tags: 'S', author: 's', readMinutes: 'n', views: 'n', audience: 's', era: 's', fileName: 's', filePages: 'n', tone: 's' },
    },
    course: {
        label: 'หลักสูตร',
        data: {
            level: 's', duration: 's', audience: 's', summary: 's', seats: 's', tone: 's', applyUrl: 's',
            modules: 'S', instructors: 'S', documents: [{ name: 's', access: 's', url: 's' }],
        },
    },
    camp: {
        label: 'ค่ายและกิจกรรม',
        data: {
            status: 's', dateText: 's', location: 's', participants: 's', summary: 's', applyBy: 's', applyUrl: 's', tone: 's',
            objectives: 'S', images: 'S', schedule: [{ day: 's', items: 'S' }],
        },
    },
    book: {
        label: 'หนังสือแนะนำ',
        data: { author: 's', access: 's', publisher: 's', year: 'n', pages: 'n', summary: 's', toc: 'S', tone: 's' },
    },
    video: {
        label: 'วิดีโอแนะนำ',
        data: { description: 's', access: 's', duration: 's', youtubeUrl: 's', tone: 's' },
    },
    qa: { label: 'Youth Care Q&A', data: { answer: 's' } },
    recommended: { label: 'รายการแนะนำ', data: { kind: 's', source: 's', description: 's', url: 's' } },
    committee: { label: 'คณะกรรมการ', data: { position: 's', tone: 's' } },
    partner: { label: 'เครือข่ายพันธมิตร', data: { description: 's', url: 's' } },
};

export const WEBBOARDS = ['youth-care', 'general'] as const;
export const THREAD_STATUSES = ['pending', 'published', 'hidden'] as const;
