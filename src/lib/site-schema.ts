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
        // ช่องทางออนไลน์ของแต่ละหน่วยงาน (หน้าติดต่อประสานงาน)
        orgs: [{ name: 's', subtitle: 's', logoUrl: 's', links: [{ kind: 's', handle: 's', url: 's' }] }],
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
    // เงื่อนไขการสมัครสมาชิกเว็บไซต์
    membership: {
        intro: 's',
        autoApprove: 'b',          // true = อนุมัติทันทีเมื่อยืนยันอีเมล
        minAge: 'n',               // อายุขั้นต่ำ (ปี) · ว่าง = ไม่จำกัด
        guardianUnderAge: 'n',     // อายุต่ำกว่านี้ต้องกรอกข้อมูลผู้ปกครอง
        requirePhone: 'b',
        requireProvince: 'b',
        conditions: 'S',           // ข้อตกลงที่ต้องติ๊กยอมรับทุกข้อ
        questions: [{ label: 's', help: 's', required: 'b' }],
        approvedMessage: 's',      // ข้อความเพิ่มเติมในอีเมลแจ้งอนุมัติ
        // บัญชีรับค่าบำรุงสมาชิก (ว่าง = ใช้บัญชีเดียวกับหน้าบริจาค)
        feeBankName: 's', feeAccountName: 's', feeAccountNo: 's', feeQrUrl: 's', feeNote: 's',
        // ล็อกเนื้อหาสมาชิกเมื่อค้างค่าบำรุงเดือนปัจจุบันเกิน feeGraceDays วัน (นับจากต้นเดือน / วันอนุมัติ / feeEnforceFrom)
        feeLockEnabled: 'b', feeGraceDays: 'n', feeEnforceFrom: 's',
    },
};

export const SETTING_DEFAULTS: Record<string, any> = Object.fromEntries(
    Object.entries(SETTING_SHAPES).map(([key, shape]) => [key, clean(shape, {})]),
);
SETTING_DEFAULTS.home.heroBadge = 'ศูนย์กลางสื่อสาร • แหล่งรวมข้อมูล • ชุมชนออนไลน์';
SETTING_DEFAULTS.home.heroTitle = 'กลุ่มฟิตยะตุลฮัก\nสมาคมพัฒนาเยาวชนมุสลิมไทย';
// Contact and donation details from the earlier fityatulhaq.org /contact and /donate pages
// (used until something is saved in web 2; the QR image is a file in web 1 /public/donate)
Object.assign(SETTING_DEFAULTS.contact, {
    email: 'contact@fityatulhaq.org',
    facebook: 'https://www.facebook.com/FityatulhaqOfficial',
    instagram: 'https://www.instagram.com/fityatulhaq.official/',
    youtube: 'https://www.youtube.com/@officialD2i',
    tiktok: 'https://www.tiktok.com/@fityatulhaq?lang=th-TH',
});
Object.assign(SETTING_DEFAULTS.donation, {
    bankName: 'ธนาคารกรุงไทย',
    accountName: 'สมาคมพัฒนาเยาวชนมุสลิมไทย',
    accountNo: '905-3-29013-3',
    qrUrl: '/donate/promptpay-qr.jpg',
});
// Official channels of each unit (from the earlier fityatulhaq.org/contact page); logos are in web 1 /public/orgs
SETTING_DEFAULTS.contact.orgs = [
    {
        name: 'Fityatulhaq', subtitle: 'กลุ่มฟิตยะตุลฮัก · สร้างเยาวชนคุณภาพ ให้กับสังคม', logoUrl: '/orgs/fityatulhaq.png',
        links: [
            { kind: 'facebook', handle: 'fityatulhaq', url: 'https://www.facebook.com/FityatulhaqOfficial' },
            { kind: 'instagram', handle: '@fityatulhaq', url: 'https://www.instagram.com/fityatulhaq.official/' },
            { kind: 'youtube', handle: 'fityatulhaq', url: 'https://www.youtube.com/@officialD2i' },
            { kind: 'tiktok', handle: '@fityatulhaq', url: 'https://www.tiktok.com/@fityatulhaq?lang=th-TH' },
            { kind: 'email', handle: 'contact@fityatulhaq.org', url: 'mailto:contact@fityatulhaq.org' },
        ],
    },
    {
        name: 'TMYDA', subtitle: 'สมาคมพัฒนาเยาวชนมุสลิมไทย', logoUrl: '/orgs/tmyda.png',
        links: [
            { kind: 'facebook', handle: 'tmyda', url: 'https://www.facebook.com/TMYDA' },
            { kind: 'instagram', handle: '@tmyda', url: 'https://www.instagram.com/tmyda.official/' },
            { kind: 'youtube', handle: 'tmyda', url: 'https://www.youtube.com/@tmyda1906' },
            { kind: 'tiktok', handle: '@tmyda', url: 'https://www.tiktok.com/@tmyda.official?lang=th-TH' },
            { kind: 'email', handle: 'tmyda.info@gmail.com', url: 'mailto:tmyda.info@gmail.com' },
        ],
    },
    {
        name: 'Youthcare', subtitle: 'Youth Care · ดูแลและให้คำปรึกษาเยาวชน', logoUrl: '/orgs/youthcare.jpg',
        links: [
            { kind: 'facebook', handle: 'youthcare', url: 'https://www.facebook.com/IslamYouthCare' },
            { kind: 'instagram', handle: '@youthcare', url: 'https://www.instagram.com/youth.care.official/' },
        ],
    },
];
SETTING_DEFAULTS.membership = {
    intro: 'สมัครได้ทุกคน ทีมงานจะพิจารณาใบสมัครและแจ้งผลทางอีเมลภายใน 3 วันทำการ',
    autoApprove: false,
    minAge: 13,
    guardianUnderAge: 18,
    requirePhone: false,
    requireProvince: true,
    conditions: [
        'ข้อมูลที่ใช้สมัครเป็นความจริง และเป็นบัญชีของข้าพเจ้าเพียงผู้เดียว',
        'ยอมรับข้อกำหนดการใช้งานและนโยบายความเป็นส่วนตัวของเว็บไซต์',
        'จะใช้ถ้อยคำสุภาพและปฏิบัติตามกติกาของเว็บบอร์ด',
    ],
    questions: [
        { label: 'รู้จักกลุ่มฟิตยะตุลฮักจากช่องทางใด', help: 'เช่น เพื่อน ค่าย เพจ Facebook', required: true },
        { label: 'เหตุผลที่อยากเป็นสมาชิก', help: '', required: false },
    ],
    approvedMessage: 'ตอนนี้คุณดาวน์โหลดหนังสือ ดูวิดีโอพิเศษ ตั้งกระทู้ และปรึกษาทีม Youth Care ได้แล้ว',
    feeLockEnabled: true,
    feeGraceDays: 7,
    // the rule starts here: nobody is locked for months before it existed
    feeEnforceFrom: '2026-11-29',
};

// ─── List content (SiteContent.type) ──────────────────────────
// categories: allowed values for SiteContent.category (undefined = free text)
export const CONTENT_TYPES: Record<string, { label: string; categories?: string[]; data: Shape }> = {
    article: {
        label: 'บทความ',
        categories: ['academic', 'encyclopedia', 'biography', 'youth-advice'],
        data: {
            excerpt: 's', body: 's', icon: 's', tags: 'S', topics: 'S', author: 's', readMinutes: 'n', views: 'n', audience: 's', era: 's', fileName: 's', filePages: 'n', tone: 's',
            // posts moved over from the news page keep their album, video and origin
            images: 'S', videoUrl: 's', sourceUrl: 's', department: 's', isPinned: 'b',
        },
    },
    course: {
        label: 'หลักสูตร',
        data: {
            level: 's', duration: 's', audience: 's', summary: 's', seats: 's', tone: 's', applyUrl: 's',
            modules: 'S', instructors: 'S', documents: [{ name: 's', access: 's', url: 's' }], tags: 'S',
            // ── full course content (shown to members only when access = 'member') ──
            access: 's', tagline: 's', organizer: 's', background: 's',
            objectives: 'S', outcomes: [{ level: 's', items: 'S' }],
            stages: [{ title: 's', arabic: 's', description: 's', outcome: 's' }],
            outline: [{ phase: 's', items: 'S' }],
            schedule: [{ day: 's', title: 's', stage: 's', outcome: 's', items: 'S' }],
            nasihat: [{ day: 's', time: 's', title: 's', body: 's' }],
            activities: [{ day: 's', time: 's', title: 's', body: 's' }],
            sloganArabic: 's', sloganMeaning: 's', sloganSource: 's', mission: 's',
            anthemArabic: 's', anthemMeaning: 's',
            anasheed: [{ title: 's', lyrics: 's' }],
            halaqah: [{ title: 's', reading: 's', body: 's' }],
            sections: [{ title: 's', body: 's' }],
        },
    },
    camp: {
        label: 'ค่ายและกิจกรรม',
        data: {
            status: 's', dateText: 's', location: 's', participants: 's', summary: 's', applyBy: 's', applyUrl: 's', tone: 's',
            objectives: 'S', images: 'S', schedule: [{ day: 's', items: 'S' }], tags: 'S',
        },
    },
    book: {
        label: 'หนังสือ',
        // fileLink: a Google Drive (or other) link used instead of uploading the PDF here
        data: { author: 's', access: 's', publisher: 's', year: 'n', pages: 'n', summary: 's', toc: 'S', tone: 's', categories: 'S', tags: 'S', fileLink: 's' },
    },
    video: {
        label: 'วิดีโอแนะนำ',
        // categories = หมวดหมู่ (several) · program = รายการ (one) · episode = ตอน (optional, ordered) — lib/video-programs
        data: { description: 's', access: 's', duration: 's', youtubeUrl: 's', tone: 's', categories: 'S', program: 's', episode: 's', tags: 'S' },
    },
    qa: { label: 'Youth Care Q&A', data: { answer: 's', categories: 'S', tags: 'S' } },
    recommended: { label: 'รายการแนะนำ', data: { kind: 's', source: 's', description: 's', url: 's', categories: 'S', tags: 'S' } },
    committee: { label: 'คณะกรรมการ', data: { position: 's', tone: 's' } },
    partner: { label: 'เครือข่ายพันธมิตร', data: { description: 's', url: 's', categories: 'S' } },
};

/** Types whose categories are managed lists (web 2 → จัดการหมวดหมู่); an item may have several. */
export const CATEGORY_TYPES: Record<string, string[]> = {
    qa: ['ครอบครัว', 'การเรียน', 'สุขภาพใจ', 'ความสัมพันธ์', 'ศาสนา', 'สื่อออนไลน์'],
    recommended: ['พอดแคสต์', 'บทความ', 'คลิปเสียง', 'เว็บไซต์', 'แอปพลิเคชัน'],
    book: [],
    video: [],
    partner: ['องค์กรศาสนา', 'การศึกษา', 'เยาวชน', 'สื่อ', 'ภาคประชาสังคม'],
    // หมวดย่อยภายในแต่ละหมวดของบทความ (เก็บใน data.topics; `category` ยังเป็นหมวดหลักของบทความ)
    'article:academic': [],
    'article:encyclopedia': [],
    'article:biography': [],
    'article:youth-advice': [],
};

/**
 * Where a managed list lives. Plain keys are content types whose items keep the names in data.categories
 * (and the first one in `category`); "article:<category>" lists are topics inside one article category,
 * kept in data.topics without touching `category`.
 */
export function categoryListSpec(key: string): { type: string; category: string | null; field: 'categories' | 'topics' } {
    const [type, category] = key.split(':');
    return category ? { type, category, field: 'topics' } : { type, category: null, field: 'categories' };
}

export const WEBBOARDS = ['youth-care', 'general'] as const;
export const THREAD_STATUSES = ['pending', 'published', 'hidden'] as const;
