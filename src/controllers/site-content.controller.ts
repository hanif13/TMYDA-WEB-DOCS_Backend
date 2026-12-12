// ============================================================
// เว็บไซต์หลัก — list content (knowledge hub, committee, partners)
// and webboard moderation. Admin CRUD + public read API.
// ============================================================
import { Request, Response } from 'express';
import { contentAccess } from './site-member.controller';
import { prisma } from '../lib/prisma';
import { AuthRequest } from '../middleware/auth.middleware';
import { collectStorageUrls, deleteUnreferencedFiles } from '../lib/storage-cleanup';
import { CATEGORY_TYPES, categoryListSpec, clean, CONTENT_TYPES, THREAD_STATUSES, WEBBOARDS } from '../lib/site-schema';
import { cleanName as cleanProgramName, episodesFromTags, getPrograms, rewriteVideos, savePrograms } from '../lib/video-programs';

const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
const optStr = (v: unknown) => str(v) || null;
const bool = (v: unknown) => v === true || v === 'true';
const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
/** Types whose `data.views` counts real reads on the website. */
const COUNTED_TYPES = ['article'];

function parseDate(v: unknown): Date | null {
    if (!v) return null;
    const d = new Date(String(v));
    return isNaN(d.getTime()) ? null : d;
}

const fail = (res: Response, err: unknown, msg: string) => {
    console.error(msg, err);
    return res.status(500).json({ error: msg });
};

/** Slug from the given value, else from the latin part of the title, else type + time. */
function makeSlug(given: unknown, title: string, type: string) {
    const s = str(given).toLowerCase();
    if (SLUG_RE.test(s)) return s;
    const latin = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
    const id = Date.now().toString(36) + Math.floor(Math.random() * 1296).toString(36);
    return latin ? `${latin}-${id}` : `${type}-${id}`;
}

/** Validate a request body for a content type. Returns the fields or an error message. */
function contentFields(type: string, body: any): { error: string } | { fields: any } {
    const def = CONTENT_TYPES[type];
    if (!def) return { error: 'ไม่รู้จักประเภทเนื้อหานี้' };
    const title = str(body.title);
    if (!title) return { error: 'กรุณากรอกชื่อ/หัวข้อ' };
    let category = optStr(body.category);
    if (def.categories && (!category || !def.categories.includes(category))) return { error: 'กรุณาเลือกหมวดหมู่' };
    const data = clean(def.data, body.data);
    if (CATEGORY_TYPES[type]) {
        // Several categories allowed; `category` keeps the first one (older readers, sorting)
        const cats: string[] = Array.from(new Set<string>(data.categories?.length ? data.categories : category ? [category] : []));
        data.categories = cats;
        category = cats[0] ?? null;
    }
    if (type === 'video') {
        // one programme; an episode only together with its programme
        data.program = cleanProgramName(data.program);
        data.episode = data.program ? cleanProgramName(data.episode) : '';
    }
    return {
        fields: {
            title,
            category,
            coverUrl: optStr(body.coverUrl),
            fileUrl: optStr(body.fileUrl),
            data,
            date: parseDate(body.date),
            isPublished: body.isPublished === undefined ? true : bool(body.isPublished),
        },
    };
}

const urlsOf = (item: { coverUrl: string | null; fileUrl: string | null; data: unknown }) =>
    [item.coverUrl, item.fileUrl, ...collectStorageUrls(item.data)].filter((u): u is string => !!u);

const contentOrder = [{ order: 'asc' as const }, { date: { sort: 'desc' as const, nulls: 'last' as const } }, { createdAt: 'desc' as const }];

// ─── Admin: content ──────────────────────────────────────────
export const listContent = async (req: AuthRequest, res: Response) => {
    try {
        const type = str(req.query.type);
        if (!CONTENT_TYPES[type]) return res.status(400).json({ error: 'ไม่รู้จักประเภทเนื้อหานี้' });
        res.json(await prisma.siteContent.findMany({ where: { type }, orderBy: contentOrder }));
    } catch (e) { fail(res, e, 'โหลดเนื้อหาไม่สำเร็จ'); }
};

export const createContent = async (req: AuthRequest, res: Response) => {
    try {
        const type = str(req.body.type);
        const r = contentFields(type, req.body);
        if ('error' in r) return res.status(400).json({ error: r.error });
        const slug = makeSlug(req.body.slug, r.fields.title, type);
        if (await prisma.siteContent.findUnique({ where: { type_slug: { type, slug } } })) {
            return res.status(409).json({ error: 'ลิงก์ (slug) นี้ถูกใช้แล้ว' });
        }
        const last = await prisma.siteContent.findFirst({ where: { type }, orderBy: { order: 'desc' } });
        const item = await prisma.siteContent.create({
            data: { ...r.fields, type, slug, order: (last?.order ?? -1) + 1, createdBy: req.user?.username ?? null },
        });
        res.status(201).json(item);
    } catch (e) { fail(res, e, 'เพิ่มเนื้อหาไม่สำเร็จ'); }
};

export const updateContent = async (req: AuthRequest, res: Response) => {
    try {
        const id = String(req.params.id);
        const old = await prisma.siteContent.findUnique({ where: { id } });
        if (!old) return res.status(404).json({ error: 'ไม่พบรายการนี้' });
        const r = contentFields(old.type, req.body);
        if ('error' in r) return res.status(400).json({ error: r.error });
        // the read count is kept by the website, not by the edit form
        if (COUNTED_TYPES.includes(old.type)) r.fields.data.views = (old.data as any)?.views ?? 0;
        let slug = old.slug;
        const given = str(req.body.slug);
        if (given && given !== old.slug) {
            if (!SLUG_RE.test(given)) return res.status(400).json({ error: 'slug ใช้ได้เฉพาะ a-z, 0-9 และ -' });
            if (await prisma.siteContent.findUnique({ where: { type_slug: { type: old.type, slug: given } } })) {
                return res.status(409).json({ error: 'ลิงก์ (slug) นี้ถูกใช้แล้ว' });
            }
            slug = given;
        }
        const item = await prisma.siteContent.update({ where: { id }, data: { ...r.fields, slug } });
        const kept = new Set(urlsOf(item));
        deleteUnreferencedFiles(urlsOf(old).filter(u => !kept.has(u)));
        res.json(item);
    } catch (e) { fail(res, e, 'แก้ไขเนื้อหาไม่สำเร็จ'); }
};

export const reorderContent = async (req: AuthRequest, res: Response) => {
    try {
        const ids = Array.isArray(req.body.ids) ? req.body.ids.filter((x: unknown) => typeof x === 'string') : [];
        await prisma.$transaction(ids.map((id: string, order: number) => prisma.siteContent.update({ where: { id }, data: { order } })));
        res.json({ ok: true });
    } catch (e) { fail(res, e, 'จัดลำดับไม่สำเร็จ'); }
};

export const deleteContent = async (req: AuthRequest, res: Response) => {
    try {
        const old = await prisma.siteContent.delete({ where: { id: String(req.params.id) } });
        deleteUnreferencedFiles(urlsOf(old));
        res.json({ ok: true });
    } catch (e) { fail(res, e, 'ลบรายการไม่สำเร็จ'); }
};

// ─── Admin: webboard ─────────────────────────────────────────
export const listThreads = async (req: AuthRequest, res: Response) => {
    try {
        const where: any = {};
        const board = str(req.query.board);
        const status = str(req.query.status);
        if (board) where.board = board;
        if (status) where.status = status;
        const items = await prisma.siteThread.findMany({
            where,
            orderBy: [{ isPinned: 'desc' }, { createdAt: 'desc' }],
            include: { _count: { select: { comments: true } } },
        });
        const counts = await prisma.siteThread.groupBy({ by: ['board', 'status'], _count: true });
        res.json({ items, counts: counts.map(c => ({ board: c.board, status: c.status, n: c._count })) });
    } catch (e) { fail(res, e, 'โหลดกระทู้ไม่สำเร็จ'); }
};

export const getThread = async (req: AuthRequest, res: Response) => {
    try {
        const item = await prisma.siteThread.findUnique({
            where: { id: String(req.params.id) },
            include: { comments: { orderBy: { createdAt: 'asc' } } },
        });
        if (!item) return res.status(404).json({ error: 'ไม่พบกระทู้นี้' });
        res.json(item);
    } catch (e) { fail(res, e, 'โหลดกระทู้ไม่สำเร็จ'); }
};

function threadFields(body: any) {
    const board = str(body.board);
    const status = str(body.status) || 'published';
    const fields = {
        title: str(body.title),
        body: str(body.body),
        tag: optStr(body.tag),
        authorName: str(body.authorName),
        status,
        isPinned: bool(body.isPinned),
        answered: bool(body.answered),
    };
    if (!fields.title || !fields.body) return { error: 'กรุณากรอกหัวข้อและเนื้อหากระทู้' };
    if (!(THREAD_STATUSES as readonly string[]).includes(status)) return { error: 'สถานะไม่ถูกต้อง' };
    return { board, fields };
}

export const createThread = async (req: AuthRequest, res: Response) => {
    try {
        const r = threadFields(req.body);
        if ('error' in r) return res.status(400).json({ error: r.error });
        if (!(WEBBOARDS as readonly string[]).includes(r.board)) return res.status(400).json({ error: 'กรุณาเลือกกระดาน' });
        const authorName = r.fields.authorName || 'ทีมงานฟิตยะตุลฮัก';
        res.status(201).json(await prisma.siteThread.create({ data: { ...r.fields, authorName, board: r.board } }));
    } catch (e) { fail(res, e, 'ตั้งกระทู้ไม่สำเร็จ'); }
};

export const updateThread = async (req: AuthRequest, res: Response) => {
    try {
        const id = String(req.params.id);
        const old = await prisma.siteThread.findUnique({ where: { id } });
        if (!old) return res.status(404).json({ error: 'ไม่พบกระทู้นี้' });
        // Quick actions send only some fields; fill the rest from the stored thread.
        const r = threadFields({ ...old, ...req.body });
        if ('error' in r) return res.status(400).json({ error: r.error });
        const authorName = r.fields.authorName || old.authorName;
        res.json(await prisma.siteThread.update({ where: { id }, data: { ...r.fields, authorName } }));
    } catch (e) { fail(res, e, 'แก้ไขกระทู้ไม่สำเร็จ'); }
};

export const deleteThread = async (req: AuthRequest, res: Response) => {
    try {
        await prisma.siteThread.delete({ where: { id: String(req.params.id) } });
        res.json({ ok: true });
    } catch (e) { fail(res, e, 'ลบกระทู้ไม่สำเร็จ'); }
};

export const createComment = async (req: AuthRequest, res: Response) => {
    try {
        const threadId = String(req.params.id);
        const thread = await prisma.siteThread.findUnique({ where: { id: threadId } });
        if (!thread) return res.status(404).json({ error: 'ไม่พบกระทู้นี้' });
        const body = str(req.body.body);
        if (!body) return res.status(400).json({ error: 'กรุณาพิมพ์ข้อความตอบกลับ' });
        const comment = await prisma.siteComment.create({
            data: { threadId, body, isStaff: true, authorName: str(req.body.authorName) || (thread.board === 'youth-care' ? 'ทีม Youth Care' : 'ทีมงานฟิตยะตุลฮัก') },
        });
        if (!thread.answered) await prisma.siteThread.update({ where: { id: threadId }, data: { answered: true } });
        res.status(201).json(comment);
    } catch (e) { fail(res, e, 'ตอบกลับไม่สำเร็จ'); }
};

export const updateComment = async (req: AuthRequest, res: Response) => {
    try {
        const id = String(req.params.id);
        const data: any = {};
        if ('isHidden' in req.body) data.isHidden = bool(req.body.isHidden);
        if ('body' in req.body) {
            data.body = str(req.body.body);
            if (!data.body) return res.status(400).json({ error: 'ข้อความว่างไม่ได้' });
        }
        res.json(await prisma.siteComment.update({ where: { id }, data }));
    } catch (e) { fail(res, e, 'แก้ไขความคิดเห็นไม่สำเร็จ'); }
};

export const deleteComment = async (req: AuthRequest, res: Response) => {
    try {
        await prisma.siteComment.delete({ where: { id: String(req.params.id) } });
        res.json({ ok: true });
    } catch (e) { fail(res, e, 'ลบความคิดเห็นไม่สำเร็จ'); }
};

// ═══ PUBLIC (no login) ═══════════════════════════════════════
const publicContentSelect = {
    id: true, type: true, slug: true, category: true, title: true, coverUrl: true, fileUrl: true, data: true, date: true, updatedAt: true,
} as const;

/** Course fields anyone may see; the rest of a members-only course comes from /api/member/courses/:slug. */
const COURSE_PUBLIC_KEYS = ['level', 'duration', 'audience', 'summary', 'seats', 'tone', 'applyUrl', 'tags', 'tagline', 'organizer', 'access'];
export function redactForPublic<T extends { type: string; data: any }>(item: T): T {
    if (item.type !== 'course' || item.data?.access !== 'member') return item;
    const data: Record<string, unknown> = { locked: true };
    for (const k of COURSE_PUBLIC_KEYS) if (k in (item.data ?? {})) data[k] = item.data[k];
    return { ...item, data };
}

export const publicContentList = async (req: Request, res: Response) => {
    try {
        const type = String(req.params.type);
        if (!CONTENT_TYPES[type]) return res.status(404).json({ error: 'ไม่พบหมวดนี้' });
        const where: any = { type, isPublished: true };
        const category = str(req.query.category);
        if (category) where.OR = [{ category }, { data: { path: ['categories'], array_contains: [category] } }];
        const items = await prisma.siteContent.findMany({ where, orderBy: contentOrder, select: publicContentSelect });
        res.json(items.map(redactForPublic));
    } catch (e) { fail(res, e, 'โหลดเนื้อหาไม่สำเร็จ'); }
};

export const publicContentDetail = async (req: Request, res: Response) => {
    try {
        const type = String(req.params.type);
        const item = await prisma.siteContent.findFirst({
            where: { type, slug: String(req.params.slug), isPublished: true },
            select: publicContentSelect,
        });
        if (!item) return res.status(404).json({ error: 'ไม่พบรายการนี้' });
        // videos: others of the same programme (รายการ); everything else: the same category
        const program = type === 'video' ? str((item.data as any)?.program) : '';
        const related = await prisma.siteContent.findMany({
            where: { type, isPublished: true, id: { not: item.id }, ...(program ? { data: { path: ['program'], equals: program } } : { category: item.category }) },
            orderBy: contentOrder, take: 3, select: publicContentSelect,
        });
        res.json({ ...redactForPublic(item), related: related.map(redactForPublic) });
    } catch (e) { fail(res, e, 'โหลดเนื้อหาไม่สำเร็จ'); }
};

/** GET /api/member/courses/:slug — the whole course, for approved members (members-only courses are redacted on the public API). */
export const memberCourseDetail = async (req: Request, res: Response) => {
    try {
        // overdue fee → the full course stays locked (the public summary is still shown)
        const access = await contentAccess((req as any).member.id);
        if (!access.ok) return res.status(403).json({ code: access.code, error: access.error });
        const item = await prisma.siteContent.findFirst({
            where: { type: 'course', slug: String(req.params.slug), isPublished: true },
            select: publicContentSelect,
        });
        if (!item) return res.status(404).json({ error: 'ไม่พบรายการนี้' });
        res.set('Cache-Control', 'private, no-store');
        res.json(item);
    } catch (e) { fail(res, e, 'โหลดเนื้อหาไม่สำเร็จ'); }
};

const publicThreadSelect = {
    id: true, board: true, title: true, body: true, tag: true, authorName: true, isPinned: true, answered: true,
    views: true, likes: true, createdAt: true,
} as const;

export const publicThreads = async (req: Request, res: Response) => {
    try {
        const board = String(req.params.board);
        if (!(WEBBOARDS as readonly string[]).includes(board)) return res.status(404).json({ error: 'ไม่พบกระดานนี้' });
        const items = await prisma.siteThread.findMany({
            where: { board, status: 'published' },
            orderBy: [{ isPinned: 'desc' }, { createdAt: 'desc' }],
            take: 300,
            select: { ...publicThreadSelect, _count: { select: { comments: { where: { isHidden: false } } } } },
        });
        res.json(items.map(({ _count, ...t }) => ({ ...t, commentCount: _count.comments })));
    } catch (e) { fail(res, e, 'โหลดกระทู้ไม่สำเร็จ'); }
};

export const publicThreadDetail = async (req: Request, res: Response) => {
    try {
        const item = await prisma.siteThread.findFirst({
            where: { id: String(req.params.id), board: String(req.params.board), status: 'published' },
            select: {
                ...publicThreadSelect,
                comments: {
                    where: { isHidden: false }, orderBy: { createdAt: 'asc' },
                    select: { id: true, authorName: true, isStaff: true, body: true, likes: true, createdAt: true },
                },
            },
        });
        if (!item) return res.status(404).json({ error: 'ไม่พบกระทู้นี้' });
        res.json(item);
    } catch (e) { fail(res, e, 'โหลดกระทู้ไม่สำเร็จ'); }
};

// ─── Category lists (จัดการหมวดหมู่) ─────────────────────────
// Stored in SiteSetting "contentCategories" as { type: string[] }. Values already used by items
// are always listed, so nothing is hidden by an older free-text category.
const CATEGORY_KEY = 'contentCategories';

async function categoryLists() {
    const row = await prisma.siteSetting.findUnique({ where: { key: CATEGORY_KEY } });
    const saved = ((row?.value ?? {}) as Record<string, unknown>);
    const types = Array.from(new Set(Object.keys(CATEGORY_TYPES).map(k => categoryListSpec(k).type)));
    const items = await prisma.siteContent.findMany({ where: { type: { in: types } }, select: { type: true, category: true, data: true } });
    const out: Record<string, string[]> = {};
    for (const [type, defaults] of Object.entries(CATEGORY_TYPES)) {
        const spec = categoryListSpec(type);
        const list = Array.isArray(saved[type]) ? (saved[type] as unknown[]).filter((x): x is string => typeof x === 'string') : defaults;
        const used = items.filter(i => i.type === spec.type && (!spec.category || i.category === spec.category)).flatMap(i => namesOf(i, spec.field));
        out[type] = Array.from(new Set([...list, ...used].map(x => String(x).trim()).filter(Boolean)));
    }
    return out;
}
async function saveCategoryList(type: string, list: string[]) {
    const row = await prisma.siteSetting.findUnique({ where: { key: CATEGORY_KEY } });
    const value = { ...((row?.value ?? {}) as object), [type]: list };
    await prisma.siteSetting.upsert({ where: { key: CATEGORY_KEY }, create: { key: CATEGORY_KEY, value }, update: { value } });
}
const cleanName = (v: unknown) => str(v).replace(/\s+/g, ' ').slice(0, 60);

/** Names an item carries for a list: data.categories (falling back to `category`) or data.topics. */
function namesOf(it: { category: string | null; data: unknown }, field: 'categories' | 'topics'): string[] {
    const d = (it.data ?? {}) as any;
    if (field === 'topics') return Array.isArray(d.topics) ? d.topics : [];
    return Array.isArray(d.categories) && d.categories.length ? d.categories : it.category ? [it.category] : [];
}

/** Rewrite every item of a list: rename or remove one name. */
async function rewriteItems(key: string, from: string, to: string | null) {
    const spec = categoryListSpec(key);
    const items = await prisma.siteContent.findMany({ where: { type: spec.type, ...(spec.category ? { category: spec.category } : {}) } });
    for (const it of items) {
        const d = (it.data ?? {}) as any;
        const cats = namesOf(it, spec.field);
        if (!cats.includes(from)) continue;
        const next = Array.from(new Set(cats.flatMap(c => (c === from ? (to ? [to] : []) : [c]))));
        await prisma.siteContent.update({
            where: { id: it.id },
            data: spec.field === 'topics' ? { data: { ...d, topics: next } } : { category: next[0] ?? null, data: { ...d, categories: next } },
        });
    }
}

export const getCategories = async (_req: Request, res: Response) => {
    try { res.json(await categoryLists()); } catch (e) { fail(res, e, 'โหลดหมวดหมู่ไม่สำเร็จ'); }
};

/** PUT /api/site/categories/:type  body: { items: string[] } — add / reorder */
export const putCategories = async (req: AuthRequest, res: Response) => {
    try {
        const type = String(req.params.type);
        if (!CATEGORY_TYPES[type]) return res.status(400).json({ error: 'ประเภทนี้ไม่มีหมวดหมู่' });
        const items = Array.isArray(req.body?.items) ? Array.from(new Set(req.body.items.map(cleanName).filter(Boolean))) as string[] : null;
        if (!items) return res.status(400).json({ error: 'รูปแบบข้อมูลไม่ถูกต้อง' });
        await saveCategoryList(type, items.slice(0, 100));
        res.json((await categoryLists())[type]);
    } catch (e) { fail(res, e, 'บันทึกหมวดหมู่ไม่สำเร็จ'); }
};

/** POST /api/site/categories/:type/rename  body: { from, to } — also renames it on every item */
export const renameCategory = async (req: AuthRequest, res: Response) => {
    try {
        const type = String(req.params.type);
        const from = cleanName(req.body?.from), to = cleanName(req.body?.to);
        if (!CATEGORY_TYPES[type] || !from || !to) return res.status(400).json({ error: 'ระบุชื่อหมวดเดิมและชื่อใหม่' });
        const list = (await categoryLists())[type];
        await saveCategoryList(type, Array.from(new Set(list.map(c => (c === from ? to : c)))));
        await rewriteItems(type, from, to);
        res.json((await categoryLists())[type]);
    } catch (e) { fail(res, e, 'เปลี่ยนชื่อหมวดหมู่ไม่สำเร็จ'); }
};

/** POST /api/site/categories/:type/delete  body: { name } — removes it from the list and from items */
export const deleteCategory = async (req: AuthRequest, res: Response) => {
    try {
        const type = String(req.params.type);
        const name = cleanName(req.body?.name);
        if (!CATEGORY_TYPES[type] || !name) return res.status(400).json({ error: 'ระบุหมวดหมู่' });
        await rewriteItems(type, name, null);
        await saveCategoryList(type, (await categoryLists())[type].filter(c => c !== name));
        res.json((await categoryLists())[type]);
    } catch (e) { fail(res, e, 'ลบหมวดหมู่ไม่สำเร็จ'); }
};

// ─── Read counter (เนื้อหายอดนิยม on the website) ─────────────
// POST /api/public/content/:type/:slug/view — web 1 calls it once per visitor session per item.
/** GET /api/public/views/:type — current read counts { slug: views } (never cached; pages overlay them on cached lists). */
export const publicViewCounts = async (req: Request, res: Response) => {
    try {
        const type = String(req.params.type);
        if (!COUNTED_TYPES.includes(type)) return res.status(404).json({ error: 'ไม่พบ' });
        const rows = await prisma.$queryRaw<{ slug: string; views: number }[]>`
            SELECT slug, COALESCE((data->>'views')::int, 0) AS views
              FROM "SiteContent" WHERE type = ${type} AND "isPublished" = true`;
        res.set('Cache-Control', 'no-store');
        res.json(Object.fromEntries(rows.map((r) => [r.slug, Number(r.views)])));
    } catch (e) { fail(res, e, 'โหลดจำนวนการเข้าชมไม่สำเร็จ'); }
};

export const countView = async (req: Request, res: Response) => {
    try {
        const type = String(req.params.type), slug = String(req.params.slug);
        if (!COUNTED_TYPES.includes(type)) return res.status(404).json({ error: 'ไม่พบ' });
        // returns the new total so the page can show it right away
        const rows = await prisma.$queryRaw<{ views: number }[]>`
            UPDATE "SiteContent"
               SET data = jsonb_set(data, '{views}', to_jsonb(COALESCE((data->>'views')::numeric, 0) + 1), true)
             WHERE type = ${type} AND slug = ${slug} AND "isPublished" = true
         RETURNING (data->>'views')::int AS views`;
        res.json({ ok: rows.length > 0, views: rows[0]?.views ?? null });
    } catch (e) { fail(res, e, 'นับการเข้าชมไม่สำเร็จ'); }
};

// ─── Video programmes and episodes (รายการ / ตอน) — lib/video-programs ───
/** GET /api/site/video-programs and /api/public/video-programs */
export const listVideoPrograms = async (_req: Request, res: Response) => {
    try { res.json(await getPrograms()); } catch (e) { fail(res, e, 'โหลดรายการวิดีโอไม่สำเร็จ'); }
};

/** PUT /api/site/video-programs  body: { programs: [{ name, episodes: [] }] } — add, reorder (also episodes) */
export const putVideoPrograms = async (req: AuthRequest, res: Response) => {
    try {
        if (!Array.isArray(req.body?.programs)) return res.status(400).json({ error: 'รูปแบบข้อมูลไม่ถูกต้อง' });
        res.json(await savePrograms(req.body.programs));
    } catch (e) { fail(res, e, 'บันทึกรายการวิดีโอไม่สำเร็จ'); }
};

/** POST /api/site/video-programs/rename  body: { program, to } or { program, episode, to } — renamed on every video too */
export const renameVideoProgram = async (req: AuthRequest, res: Response) => {
    try {
        const program = cleanProgramName(req.body?.program), episode = cleanProgramName(req.body?.episode), to = cleanProgramName(req.body?.to);
        if (!program || !to) return res.status(400).json({ error: 'ระบุชื่อเดิมและชื่อใหม่' });
        const list = await getPrograms();
        const p = list.find(x => x.name === program);
        if (!p) return res.status(404).json({ error: 'ไม่พบรายการนี้' });
        if (episode) {
            if (p.episodes.includes(to) && to !== episode) return res.status(409).json({ error: 'มีตอนชื่อนี้ในรายการนี้แล้ว' });
            p.episodes = p.episodes.map(e => (e === episode ? to : e));
            await savePrograms(list);
            await rewriteVideos({ program, episode }, { episode: to });
        } else {
            if (list.some(x => x.name === to) && to !== program) return res.status(409).json({ error: 'มีรายการชื่อนี้แล้ว' });
            p.name = to;
            await savePrograms(list);
            await rewriteVideos({ program }, { program: to });
        }
        res.json(await getPrograms());
    } catch (e) { fail(res, e, 'เปลี่ยนชื่อไม่สำเร็จ'); }
};

/** POST /api/site/video-programs/delete  body: { program } or { program, episode } — videos stay, only lose it */
export const deleteVideoProgram = async (req: AuthRequest, res: Response) => {
    try {
        const program = cleanProgramName(req.body?.program), episode = cleanProgramName(req.body?.episode);
        if (!program) return res.status(400).json({ error: 'ระบุรายการ' });
        if (episode) await rewriteVideos({ program, episode }, { episode: '' });
        else await rewriteVideos({ program }, { program: '', episode: '' });
        const list = (await getPrograms())
            .map(p => (episode && p.name === program ? { ...p, episodes: p.episodes.filter(e => e !== episode) } : p))
            .filter(p => episode || p.name !== program);
        res.json(await savePrograms(list));
    } catch (e) { fail(res, e, 'ลบไม่สำเร็จ'); }
};

/** POST /api/site/video-programs/episodes-from-tags  body: { program, dryRun? } */
export const videoEpisodesFromTags = async (req: AuthRequest, res: Response) => {
    try {
        const program = cleanProgramName(req.body?.program);
        if (!program) return res.status(400).json({ error: 'ระบุรายการ' });
        const r = await episodesFromTags(program, req.body?.dryRun === true);
        res.json({ ...r, programs: await getPrograms() });
    } catch (e) { fail(res, e, 'สร้างตอนจากแท็กไม่สำเร็จ'); }
};
