// ============================================================
// เว็บไซต์หลัก (public website) — admin CRUD + public read API
// ============================================================
import { Request, Response } from 'express';
import path from 'path';
import { prisma } from '../lib/prisma';
import { AuthRequest } from '../middleware/auth.middleware';
import { uploadFile } from '../lib/file-storage';
import { deleteUnreferencedFiles } from '../lib/storage-cleanup';

// ─── Helpers ─────────────────────────────────────────────────
const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
const optStr = (v: unknown) => str(v) || null;
const bool = (v: unknown) => v === true || v === 'true';
const strArray = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && !!x.trim()) : []);

const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** Use the given slug if valid, otherwise build one from the latin part of the title + a short id. */
function makeSlug(given: unknown, title: string): string {
    const s = str(given).toLowerCase();
    if (SLUG_RE.test(s)) return s;
    const latin = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
    const id = Date.now().toString(36);
    return latin ? `${latin}-${id}` : `news-${id}`;
}

function parseDate(v: unknown): Date | null {
    if (!v) return null;
    const d = new Date(String(v));
    return isNaN(d.getTime()) ? null : d;
}

const fail = (res: Response, err: unknown, msg: string) => {
    console.error(msg, err);
    return res.status(500).json({ error: msg });
};

// ─── Settings (หน้าแรก / ติดต่อ) ─────────────────────────────
export const SETTING_DEFAULTS: Record<string, any> = {
    home: {
        heroBadge: 'ศูนย์กลางสื่อสาร • แหล่งรวมข้อมูล • ชุมชนออนไลน์',
        heroTitle: 'กลุ่มฟิตยะตุลฮัก\nสมาคมพัฒนาเยาวชนมุสลิมไทย',
        heroSubtitle: '',
        highlight: { enabled: false, text: '', href: '' },
    },
    contact: {
        address: '', phone: '', email: '',
        facebook: '', youtube: '', tiktok: '', instagram: '', line: '',
    },
};
const SETTING_KEYS = Object.keys(SETTING_DEFAULTS);

async function readSettings() {
    const rows = await prisma.siteSetting.findMany({ where: { key: { in: SETTING_KEYS } } });
    const out: Record<string, any> = {};
    for (const key of SETTING_KEYS) {
        const row = rows.find(r => r.key === key);
        out[key] = { ...SETTING_DEFAULTS[key], ...((row?.value as object) || {}) };
    }
    return out;
}

export const getSettings = async (_req: AuthRequest, res: Response) => {
    try { res.json(await readSettings()); } catch (e) { fail(res, e, 'โหลดค่าตั้งเว็บไซต์ไม่สำเร็จ'); }
};

export const updateSetting = async (req: AuthRequest, res: Response) => {
    try {
        const key = String(req.params.key);
        if (!SETTING_KEYS.includes(key)) return res.status(400).json({ error: 'ไม่รู้จักหมวดค่าตั้งนี้' });
        const body = req.body;
        if (!body || typeof body !== 'object' || Array.isArray(body)) return res.status(400).json({ error: 'รูปแบบข้อมูลไม่ถูกต้อง' });
        // Keep only known fields
        const allowed = SETTING_DEFAULTS[key];
        const value: Record<string, any> = {};
        for (const field of Object.keys(allowed)) {
            if (!(field in body)) continue;
            if (field === 'highlight') {
                const h = body.highlight || {};
                value.highlight = { enabled: bool(h.enabled), text: str(h.text), href: str(h.href) };
            } else {
                value[field] = str(body[field]);
            }
        }
        await prisma.siteSetting.upsert({ where: { key }, create: { key, value }, update: { value } });
        res.json((await readSettings())[key]);
    } catch (e) { fail(res, e, 'บันทึกค่าตั้งเว็บไซต์ไม่สำเร็จ'); }
};

// ─── News ────────────────────────────────────────────────────
function newsData(body: any) {
    return {
        title: str(body.title),
        department: str(body.department),
        excerpt: optStr(body.excerpt),
        content: optStr(body.content),
        coverUrl: optStr(body.coverUrl),
        images: strArray(body.images),
        isPinned: bool(body.isPinned),
    };
}

export const listNews = async (_req: AuthRequest, res: Response) => {
    try {
        const items = await prisma.siteNews.findMany({ orderBy: [{ isPinned: 'desc' }, { publishedAt: { sort: 'desc', nulls: 'first' } }, { createdAt: 'desc' }] });
        res.json(items);
    } catch (e) { fail(res, e, 'โหลดข่าวไม่สำเร็จ'); }
};

export const createNews = async (req: AuthRequest, res: Response) => {
    try {
        const data = newsData(req.body);
        if (!data.title || !data.department) return res.status(400).json({ error: 'กรุณากรอกหัวข้อข่าวและหน่วยงาน' });
        const isPublished = bool(req.body.isPublished);
        const slug = makeSlug(req.body.slug, data.title);
        if (await prisma.siteNews.findUnique({ where: { slug } })) return res.status(409).json({ error: 'ลิงก์ข่าว (slug) นี้ถูกใช้แล้ว' });
        const item = await prisma.siteNews.create({
            data: {
                ...data, slug, isPublished,
                publishedAt: isPublished ? (parseDate(req.body.publishedAt) ?? new Date()) : parseDate(req.body.publishedAt),
                createdBy: req.user?.username ?? null,
            },
        });
        res.status(201).json(item);
    } catch (e) { fail(res, e, 'เพิ่มข่าวไม่สำเร็จ'); }
};

export const updateNews = async (req: AuthRequest, res: Response) => {
    try {
        const id = String(req.params.id);
        const old = await prisma.siteNews.findUnique({ where: { id } });
        if (!old) return res.status(404).json({ error: 'ไม่พบข่าวนี้' });
        const data = newsData(req.body);
        if (!data.title || !data.department) return res.status(400).json({ error: 'กรุณากรอกหัวข้อข่าวและหน่วยงาน' });
        const isPublished = bool(req.body.isPublished);
        let slug = old.slug;
        if (str(req.body.slug) && str(req.body.slug) !== old.slug) {
            if (!SLUG_RE.test(str(req.body.slug))) return res.status(400).json({ error: 'slug ใช้ได้เฉพาะ a-z, 0-9 และ -' });
            if (await prisma.siteNews.findUnique({ where: { slug: str(req.body.slug) } })) return res.status(409).json({ error: 'ลิงก์ข่าว (slug) นี้ถูกใช้แล้ว' });
            slug = str(req.body.slug);
        }
        const publishedAt = parseDate(req.body.publishedAt) ?? (isPublished ? old.publishedAt ?? new Date() : old.publishedAt);
        const item = await prisma.siteNews.update({ where: { id }, data: { ...data, slug, isPublished, publishedAt } });
        const kept = new Set([item.coverUrl, ...item.images]);
        deleteUnreferencedFiles([old.coverUrl, ...old.images].filter(u => u && !kept.has(u)));
        res.json(item);
    } catch (e) { fail(res, e, 'แก้ไขข่าวไม่สำเร็จ'); }
};

export const deleteNews = async (req: AuthRequest, res: Response) => {
    try {
        const old = await prisma.siteNews.delete({ where: { id: String(req.params.id) } });
        deleteUnreferencedFiles([old.coverUrl, ...old.images]);
        res.json({ ok: true });
    } catch (e) { fail(res, e, 'ลบข่าวไม่สำเร็จ'); }
};

// ─── Announcements ───────────────────────────────────────────
function announcementData(body: any) {
    return {
        number: str(body.number),
        title: str(body.title),
        date: parseDate(body.date),
        pdfUrl: optStr(body.pdfUrl),
        isPublished: body.isPublished === undefined ? true : bool(body.isPublished),
    };
}

export const listAnnouncements = async (_req: AuthRequest, res: Response) => {
    try { res.json(await prisma.siteAnnouncement.findMany({ orderBy: [{ date: 'desc' }, { createdAt: 'desc' }] })); }
    catch (e) { fail(res, e, 'โหลดประกาศไม่สำเร็จ'); }
};

export const createAnnouncement = async (req: AuthRequest, res: Response) => {
    try {
        const d = announcementData(req.body);
        if (!d.number || !d.title || !d.date) return res.status(400).json({ error: 'กรุณากรอกเลขที่ หัวข้อ และวันที่ประกาศ' });
        res.status(201).json(await prisma.siteAnnouncement.create({ data: { ...d, date: d.date } }));
    } catch (e) { fail(res, e, 'เพิ่มประกาศไม่สำเร็จ'); }
};

export const updateAnnouncement = async (req: AuthRequest, res: Response) => {
    try {
        const id = String(req.params.id);
        const old = await prisma.siteAnnouncement.findUnique({ where: { id } });
        if (!old) return res.status(404).json({ error: 'ไม่พบประกาศนี้' });
        const d = announcementData(req.body);
        if (!d.number || !d.title || !d.date) return res.status(400).json({ error: 'กรุณากรอกเลขที่ หัวข้อ และวันที่ประกาศ' });
        const item = await prisma.siteAnnouncement.update({ where: { id }, data: { ...d, date: d.date } });
        if (old.pdfUrl && old.pdfUrl !== item.pdfUrl) deleteUnreferencedFiles([old.pdfUrl]);
        res.json(item);
    } catch (e) { fail(res, e, 'แก้ไขประกาศไม่สำเร็จ'); }
};

export const deleteAnnouncement = async (req: AuthRequest, res: Response) => {
    try {
        const old = await prisma.siteAnnouncement.delete({ where: { id: String(req.params.id) } });
        deleteUnreferencedFiles([old.pdfUrl]);
        res.json({ ok: true });
    } catch (e) { fail(res, e, 'ลบประกาศไม่สำเร็จ'); }
};

// ─── Banners ─────────────────────────────────────────────────
export const listBanners = async (_req: AuthRequest, res: Response) => {
    try { res.json(await prisma.siteBanner.findMany({ orderBy: [{ order: 'asc' }, { createdAt: 'asc' }] })); }
    catch (e) { fail(res, e, 'โหลดแบนเนอร์ไม่สำเร็จ'); }
};

export const createBanner = async (req: AuthRequest, res: Response) => {
    try {
        const imageUrl = str(req.body.imageUrl);
        if (!imageUrl) return res.status(400).json({ error: 'กรุณาอัปโหลดรูปแบนเนอร์' });
        const last = await prisma.siteBanner.findFirst({ orderBy: { order: 'desc' } });
        res.status(201).json(await prisma.siteBanner.create({
            data: { imageUrl, title: optStr(req.body.title), linkUrl: optStr(req.body.linkUrl), isActive: req.body.isActive === undefined ? true : bool(req.body.isActive), order: (last?.order ?? -1) + 1 },
        }));
    } catch (e) { fail(res, e, 'เพิ่มแบนเนอร์ไม่สำเร็จ'); }
};

export const updateBanner = async (req: AuthRequest, res: Response) => {
    try {
        const id = String(req.params.id);
        const old = await prisma.siteBanner.findUnique({ where: { id } });
        if (!old) return res.status(404).json({ error: 'ไม่พบแบนเนอร์นี้' });
        const data: any = {};
        if ('title' in req.body) data.title = optStr(req.body.title);
        if ('linkUrl' in req.body) data.linkUrl = optStr(req.body.linkUrl);
        if ('isActive' in req.body) data.isActive = bool(req.body.isActive);
        if (str(req.body.imageUrl)) data.imageUrl = str(req.body.imageUrl);
        const item = await prisma.siteBanner.update({ where: { id }, data });
        if (old.imageUrl !== item.imageUrl) deleteUnreferencedFiles([old.imageUrl]);
        res.json(item);
    } catch (e) { fail(res, e, 'แก้ไขแบนเนอร์ไม่สำเร็จ'); }
};

export const reorderBanners = async (req: AuthRequest, res: Response) => {
    try {
        const ids = strArray(req.body.ids);
        await prisma.$transaction(ids.map((id, order) => prisma.siteBanner.update({ where: { id }, data: { order } })));
        res.json({ ok: true });
    } catch (e) { fail(res, e, 'จัดลำดับแบนเนอร์ไม่สำเร็จ'); }
};

export const deleteBanner = async (req: AuthRequest, res: Response) => {
    try {
        const old = await prisma.siteBanner.delete({ where: { id: String(req.params.id) } });
        deleteUnreferencedFiles([old.imageUrl]);
        res.json({ ok: true });
    } catch (e) { fail(res, e, 'ลบแบนเนอร์ไม่สำเร็จ'); }
};

// ─── PDF upload (ประกาศ) ─────────────────────────────────────
export const uploadPdf = async (req: AuthRequest, res: Response) => {
    try {
        const file = (req as any).file as Express.Multer.File | undefined;
        if (!file) return res.status(400).json({ error: 'ไม่พบไฟล์' });
        const isPdf = file.mimetype === 'application/pdf' && path.extname(file.originalname).toLowerCase() === '.pdf';
        if (!isPdf) return res.status(400).json({ error: 'รองรับเฉพาะไฟล์ PDF' });
        const name = `ann-${Date.now()}-${Math.round(Math.random() * 1e9)}.pdf`;
        res.json({ url: await uploadFile(`website/${name}`, file.buffer, 'application/pdf') });
    } catch (e) { fail(res, e, 'อัปโหลด PDF ไม่สำเร็จ'); }
};

// ═══ PUBLIC (no login) — used by the public website ═══════════
const publicNewsSelect = { slug: true, title: true, department: true, excerpt: true, coverUrl: true, publishedAt: true, isPinned: true } as const;
const newsOrder = [{ isPinned: 'desc' as const }, { publishedAt: 'desc' as const }];

export const publicHome = async (_req: Request, res: Response) => {
    try {
        const now = new Date();
        const [settings, banners, news, announcements] = await Promise.all([
            readSettings(),
            prisma.siteBanner.findMany({ where: { isActive: true }, orderBy: { order: 'asc' }, select: { id: true, title: true, imageUrl: true, linkUrl: true } }),
            prisma.siteNews.findMany({ where: { isPublished: true, publishedAt: { lte: now } }, orderBy: newsOrder, take: 3, select: publicNewsSelect }),
            prisma.siteAnnouncement.findMany({ where: { isPublished: true }, orderBy: { date: 'desc' }, take: 3, select: { id: true, number: true, title: true, date: true, pdfUrl: true } }),
        ]);
        res.json({ settings, banners, news, announcements });
    } catch (e) { fail(res, e, 'โหลดข้อมูลหน้าแรกไม่สำเร็จ'); }
};

export const publicSettings = async (_req: Request, res: Response) => {
    try { res.json(await readSettings()); } catch (e) { fail(res, e, 'โหลดค่าตั้งเว็บไซต์ไม่สำเร็จ'); }
};

export const publicNewsList = async (req: Request, res: Response) => {
    try {
        const department = str(req.query.department);
        const q = str(req.query.q).slice(0, 100);
        const page = Math.max(1, Number(req.query.page) || 1);
        const limit = Math.min(30, Math.max(1, Number(req.query.limit) || 12));
        const where: any = { isPublished: true, publishedAt: { lte: new Date() } };
        if (department) where.department = department;
        if (q) where.OR = [{ title: { contains: q, mode: 'insensitive' } }, { excerpt: { contains: q, mode: 'insensitive' } }];
        const [items, total] = await Promise.all([
            prisma.siteNews.findMany({ where, orderBy: newsOrder, skip: (page - 1) * limit, take: limit, select: publicNewsSelect }),
            prisma.siteNews.count({ where }),
        ]);
        res.json({ items, total, page, limit });
    } catch (e) { fail(res, e, 'โหลดข่าวไม่สำเร็จ'); }
};

export const publicNewsDetail = async (req: Request, res: Response) => {
    try {
        const item = await prisma.siteNews.findFirst({
            where: { slug: String(req.params.slug), isPublished: true, publishedAt: { lte: new Date() } },
            select: { ...publicNewsSelect, content: true, images: true, updatedAt: true },
        });
        if (!item) return res.status(404).json({ error: 'ไม่พบข่าวนี้' });
        const related = await prisma.siteNews.findMany({
            where: { isPublished: true, publishedAt: { lte: new Date() }, department: item.department, slug: { not: item.slug } },
            orderBy: { publishedAt: 'desc' }, take: 3, select: publicNewsSelect,
        });
        res.json({ ...item, related });
    } catch (e) { fail(res, e, 'โหลดข่าวไม่สำเร็จ'); }
};

export const publicAnnouncements = async (_req: Request, res: Response) => {
    try {
        res.json(await prisma.siteAnnouncement.findMany({ where: { isPublished: true }, orderBy: { date: 'desc' }, select: { id: true, number: true, title: true, date: true, pdfUrl: true } }));
    } catch (e) { fail(res, e, 'โหลดประกาศไม่สำเร็จ'); }
};

export const publicAnnouncementDetail = async (req: Request, res: Response) => {
    try {
        const select = { id: true, number: true, title: true, date: true, pdfUrl: true } as const;
        const item = await prisma.siteAnnouncement.findFirst({ where: { id: String(req.params.id), isPublished: true }, select });
        if (!item) return res.status(404).json({ error: 'ไม่พบประกาศนี้' });
        const others = await prisma.siteAnnouncement.findMany({ where: { isPublished: true, id: { not: item.id } }, orderBy: { date: 'desc' }, take: 5, select });
        res.json({ ...item, others });
    } catch (e) { fail(res, e, 'โหลดประกาศไม่สำเร็จ'); }
};
