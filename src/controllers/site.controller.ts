// ============================================================
// เว็บไซต์หลัก (public website) — admin CRUD + public read API
// ============================================================
import { Request, Response } from 'express';
import path from 'path';
import { prisma } from '../lib/prisma';
import { AuthRequest } from '../middleware/auth.middleware';
import { isSafeStoragePath, signedDownloadUrl, storagePathFromUrl, uploadFile } from '../lib/file-storage';
import { collectStorageUrls, deleteUnreferencedFiles } from '../lib/storage-cleanup';
import { clean, SETTING_DEFAULTS, SETTING_SHAPES } from '../lib/site-schema';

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

// ─── Settings (หน้าแรก / ติดต่อ / เกี่ยวกับ / บริจาค / เว็บบอร์ด / นโยบาย) ───
const SETTING_KEYS = Object.keys(SETTING_DEFAULTS);

export async function readSettings() {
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
        // Merge onto what is stored, then keep only known fields with the right types
        const old = await prisma.siteSetting.findUnique({ where: { key } });
        const value = clean(SETTING_SHAPES[key], { ...SETTING_DEFAULTS[key], ...((old?.value as object) || {}), ...body });
        await prisma.siteSetting.upsert({ where: { key }, create: { key, value }, update: { value } });
        if (old) {
            const kept = new Set(collectStorageUrls(value));
            deleteUnreferencedFiles(collectStorageUrls(old.value).filter(u => !kept.has(u)));
        }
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
        videoUrl: /^https:\/\/(www\.|m\.)?(facebook\.com|fb\.watch|youtube\.com|youtu\.be)\//.test(str(body.videoUrl)) ? str(body.videoUrl) : null,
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
        const prefix = str(req.query.kind) === 'doc' ? 'doc' : 'ann';
        const name = `${prefix}-${Date.now()}-${Math.round(Math.random() * 1e9)}.pdf`;
        res.json({ url: await uploadFile(`website/${name}`, file.buffer, 'application/pdf') });
    } catch (e) { fail(res, e, 'อัปโหลด PDF ไม่สำเร็จ'); }
};

// ═══ PUBLIC (no login) — used by the public website ═══════════
const publicNewsSelect = { slug: true, title: true, department: true, excerpt: true, coverUrl: true, videoUrl: true, publishedAt: true, isPinned: true } as const;
const newsOrder = [{ isPinned: 'desc' as const }, { publishedAt: 'desc' as const }];

export const publicHome = async (_req: Request, res: Response) => {
    try {
        const now = new Date();
        const [settings, banners, news, announcements] = await Promise.all([
            readSettings(),
            prisma.siteBanner.findMany({ where: { isActive: true }, orderBy: { order: 'asc' }, select: { id: true, title: true, imageUrl: true, linkUrl: true } }),
            prisma.siteNews.findMany({ where: { isPublished: true, publishedAt: { lte: now } }, orderBy: newsOrder, take: 3, select: publicNewsSelect }),
            listPublicAnnouncements(3),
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
            select: { ...publicNewsSelect, content: true, images: true, videoUrl: true, sourceUrl: true, updatedAt: true },
        });
        if (!item) return res.status(404).json({ error: 'ไม่พบข่าวนี้' });
        const related = await prisma.siteNews.findMany({
            where: { isPublished: true, publishedAt: { lte: new Date() }, department: item.department, slug: { not: item.slug } },
            orderBy: { publishedAt: 'desc' }, take: 3, select: publicNewsSelect,
        });
        res.json({ ...item, related });
    } catch (e) { fail(res, e, 'โหลดข่าวไม่สำเร็จ'); }
};

// ─── Announcements: website entries + registry documents (ทะเบียนเอกสาร) ───
// Registry documents in a "ประกาศ…" category appear automatically unless hidden in เว็บ 2.
type PublicAnnouncement = { id: string; number: string; title: string; date: Date; pdfUrl: string | null; department: string | null; source: 'website' | 'registry' };
const REGISTRY_ID = 'doc_';
// Registry documents hidden from the website (kept in SiteSetting so web 2's Document table is untouched)
const HIDDEN_KEY = 'registryHidden';
async function hiddenRegistryIds(): Promise<string[]> {
    const row = await prisma.siteSetting.findUnique({ where: { key: HIDDEN_KEY } });
    return Array.isArray(row?.value) ? (row!.value as unknown[]).filter((x): x is string => typeof x === 'string') : [];
}

function registryNumber(docNo: string) {
    return /[ก-๙A-Za-z]/.test(docNo) ? docNo : `ประกาศ/คำสั่งที่ ${docNo}`;
}

async function registryAnnouncements(where: object = {}) {
    const hidden = await hiddenRegistryIds();
    const docs = await prisma.document.findMany({
        where: { AND: [{ id: { notIn: hidden } }, { category: { name: { contains: 'ประกาศ' } } }, where] },
        orderBy: { createdAt: 'desc' },
        select: { id: true, docNo: true, name: true, filePath: true, createdAt: true, department: { select: { name: true } } },
    });
    return docs.map((d): PublicAnnouncement => ({
        id: REGISTRY_ID + d.id, number: registryNumber(d.docNo), title: d.name, date: d.createdAt,
        pdfUrl: d.filePath || null, department: d.department?.name ?? null, source: 'registry',
    }));
}

async function websiteAnnouncements(where: object = {}) {
    const rows = await prisma.siteAnnouncement.findMany({ where: { isPublished: true, ...where }, orderBy: { date: 'desc' }, select: { id: true, number: true, title: true, date: true, pdfUrl: true } });
    return rows.map((r): PublicAnnouncement => ({ ...r, department: null, source: 'website' }));
}

/** Newest first; same day → higher document number first. */
const byNewest = (a: PublicAnnouncement, b: PublicAnnouncement) =>
    b.date.getTime() - a.date.getTime() || b.number.localeCompare(a.number, 'th', { numeric: true });

// The public site previews PDFs through /announcements/:id/file and never gets the file link itself.
const toPublic = ({ pdfUrl, ...a }: PublicAnnouncement) => ({ ...a, hasPdf: !!pdfUrl });

export async function listPublicAnnouncements(limit?: number) {
    const all = [...await websiteAnnouncements(), ...await registryAnnouncements()].sort(byNewest);
    return (limit ? all.slice(0, limit) : all).map(toPublic);
}

async function findPublicAnnouncement(id: string) {
    return id.startsWith(REGISTRY_ID)
        ? (await registryAnnouncements({ id: id.slice(REGISTRY_ID.length) }))[0]
        : (await websiteAnnouncements({ id }))[0];
}

export const publicAnnouncements = async (_req: Request, res: Response) => {
    try { res.json(await listPublicAnnouncements()); } catch (e) { fail(res, e, 'โหลดประกาศไม่สำเร็จ'); }
};

/** Stream the PDF of a published announcement (for the in-page preview). */
export const publicAnnouncementFile = async (req: Request, res: Response) => {
    try {
        const found = await findPublicAnnouncement(String(req.params.id));
        const storagePath = found ? storagePathFromUrl(found.pdfUrl) : null;
        if (!storagePath || !isSafeStoragePath(storagePath)) return res.status(404).json({ error: 'ไม่พบไฟล์' });
        const file = await fetch(await signedDownloadUrl(storagePath, 120));
        if (!file.ok) return res.status(404).json({ error: 'ไม่พบไฟล์' });
        res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': 'inline', 'Cache-Control': 'private, max-age=300', 'X-Content-Type-Options': 'nosniff' });
        res.send(Buffer.from(await file.arrayBuffer()));
    } catch (e) { fail(res, e, 'โหลดไฟล์ไม่สำเร็จ'); }
};

export const publicAnnouncementDetail = async (req: Request, res: Response) => {
    try {
        const found = await findPublicAnnouncement(String(req.params.id));
        if (!found) return res.status(404).json({ error: 'ไม่พบประกาศนี้' });
        const others = (await listPublicAnnouncements(6)).filter(a => a.id !== found.id).slice(0, 5);
        res.json({ ...toPublic(found), others });
    } catch (e) { fail(res, e, 'โหลดประกาศไม่สำเร็จ'); }
};

// ─── Committee from the คณะกรรมการ module (public: name, position, photo only) ───
export const publicCommittee = async (_req: Request, res: Response) => {
    try {
        const latest = await prisma.committeeMember.findFirst({ orderBy: { thaiYear: 'desc' }, select: { thaiYear: true } });
        if (!latest) return res.json({ year: null, departments: [] });
        const year = latest.thaiYear;
        // Members link to a department record (which may belong to another year); group by that department.
        const members = await prisma.committeeMember.findMany({
            where: { thaiYear: year },
            orderBy: [{ order: 'asc' }, { createdAt: 'asc' }],
            select: { name: true, position: true, photoUrl: true, department: { select: { name: true, order: true, isHiddenInCommittee: true } } },
        });
        const groups = new Map<string, { name: string; order: number; members: { name: string; position: string; photoUrl: string | null }[] }>();
        for (const m of members) {
            const d = m.department;
            if (d.isHiddenInCommittee) continue;
            if (!groups.has(d.name)) groups.set(d.name, { name: d.name, order: d.order, members: [] });
            groups.get(d.name)!.members.push({ name: m.name, position: m.position, photoUrl: m.photoUrl });
        }
        res.json({ year, departments: [...groups.values()].sort((x, y) => x.order - y.order).map(({ name, members }) => ({ name, members })) });
    } catch (e) { fail(res, e, 'โหลดรายชื่อคณะกรรมการไม่สำเร็จ'); }
};

// ─── Admin: show/hide registry announcements on the website ───
export const listRegistryAnnouncements = async (_req: AuthRequest, res: Response) => {
    try {
        const hidden = new Set(await hiddenRegistryIds());
        const docs = await prisma.document.findMany({
            where: { category: { name: { contains: 'ประกาศ' } } },
            orderBy: { createdAt: 'desc' },
            select: { id: true, docNo: true, name: true, filePath: true, createdAt: true, thaiYear: true, department: { select: { name: true } } },
        });
        res.json(docs.map(d => ({ ...d, hideOnWebsite: hidden.has(d.id) })));
    } catch (e) { fail(res, e, 'โหลดเอกสารประกาศไม่สำเร็จ'); }
};

export const setRegistryAnnouncementVisibility = async (req: AuthRequest, res: Response) => {
    try {
        const ids: string[] = Array.isArray(req.body.ids) ? req.body.ids.filter((x: unknown) => typeof x === 'string') : [String(req.params.id)];
        const hide = bool(req.body.hideOnWebsite);
        const set = new Set(await hiddenRegistryIds());
        for (const id of ids) { if (hide) set.add(id); else set.delete(id); }
        const value = [...set];
        await prisma.siteSetting.upsert({ where: { key: HIDDEN_KEY }, create: { key: HIDDEN_KEY, value }, update: { value } });
        res.json({ updated: ids.length });
    } catch (e) { fail(res, e, 'บันทึกไม่สำเร็จ'); }
};

// ─── Move a post between the news page and the knowledge pages ─────────────
// One posting place in web 2: the writer picks the page. A post put on the wrong page
// (e.g. a reminder imported from Facebook into news) is moved here; nothing is lost
// (images, video and the source link go along).
const ARTICLE_CATEGORIES = ['academic', 'encyclopedia', 'biography', 'youth-advice'];
const ARTICLE_TONE: Record<string, string> = { academic: 'amber', encyclopedia: 'sky', biography: 'violet', 'youth-advice': 'pink' };

async function freeSlug(taken: (s: string) => Promise<boolean>, slug: string) {
    if (!(await taken(slug))) return slug;
    for (let i = 2; i < 100; i++) if (!(await taken(`${slug}-${i}`))) return `${slug}-${i}`;
    return `${slug}-${Date.now()}`;
}

/** POST /api/site/news/:id/move  body: { category } → becomes a knowledge article */
export const moveNewsToKnowledge = async (req: AuthRequest, res: Response) => {
    try {
        const category = String(req.body?.category ?? '');
        if (!ARTICLE_CATEGORIES.includes(category)) return res.status(400).json({ error: 'เลือกหมวดของศูนย์เนื้อหาวิชาการ' });
        const n = await prisma.siteNews.findUnique({ where: { id: String(req.params.id) } });
        if (!n) return res.status(404).json({ error: 'ไม่พบข่าวนี้' });
        const words = (n.content ?? '').replace(/\s+/g, '').length;
        const article = await prisma.$transaction(async tx => {
            const slug = await freeSlug(async s => !!(await tx.siteContent.findUnique({ where: { type_slug: { type: 'article', slug: s } } })), n.slug);
            const created = await tx.siteContent.create({
                data: {
                    type: 'article', slug, category, title: n.title, coverUrl: n.coverUrl, isPublished: n.isPublished,
                    date: n.publishedAt ?? n.createdAt, createdBy: n.createdBy,
                    data: {
                        excerpt: n.excerpt ?? '', body: n.content ?? '', author: n.department, tags: [], tone: ARTICLE_TONE[category],
                        readMinutes: Math.max(1, Math.round(words / 600)), views: 0,
                        images: n.images, videoUrl: n.videoUrl, sourceUrl: n.sourceUrl, department: n.department, isPinned: n.isPinned,
                    },
                },
            });
            await tx.siteNews.delete({ where: { id: n.id } });
            return created;
        });
        res.json({ ok: true, type: 'article', id: article.id, slug: article.slug, category });
    } catch (e) { fail(res, e, 'ย้ายไปศูนย์เนื้อหาวิชาการไม่สำเร็จ'); }
};

/** POST /api/site/content/:id/move-to-news  body: { department? } → a knowledge article becomes news */
export const moveArticleToNews = async (req: AuthRequest, res: Response) => {
    try {
        const a = await prisma.siteContent.findUnique({ where: { id: String(req.params.id) } });
        if (!a || a.type !== 'article') return res.status(404).json({ error: 'ไม่พบบทความนี้' });
        const d = (a.data ?? {}) as Record<string, any>;
        const department = String(req.body?.department || d.department || '').trim();
        if (!department) return res.status(400).json({ error: 'เลือกหน่วยงานของข่าว' });
        const sourceUrl = typeof d.sourceUrl === 'string' && d.sourceUrl ? d.sourceUrl : null;
        const news = await prisma.$transaction(async tx => {
            const slug = await freeSlug(async s => !!(await tx.siteNews.findUnique({ where: { slug: s } })), a.slug);
            const clash = sourceUrl ? await tx.siteNews.findUnique({ where: { sourceUrl } }) : null;
            const created = await tx.siteNews.create({
                data: {
                    slug, title: a.title, department, excerpt: d.excerpt || null, content: d.body || null, coverUrl: a.coverUrl,
                    images: Array.isArray(d.images) ? d.images : [], videoUrl: d.videoUrl || null, sourceUrl: clash ? null : sourceUrl,
                    isPublished: a.isPublished, isPinned: !!d.isPinned, publishedAt: a.date ?? a.createdAt, createdBy: a.createdBy,
                },
            });
            await tx.siteContent.delete({ where: { id: a.id } });
            return created;
        });
        res.json({ ok: true, type: 'news', id: news.id, slug: news.slug });
    } catch (e) { fail(res, e, 'ย้ายไปข่าวประชาสัมพันธ์ไม่สำเร็จ'); }
};
