// ============================================================
// งานสื่อประชาสัมพันธ์ — หน่วยงานส่งตรวจเนื้อหา รูปแบบ ช่องทาง และวันเวลาลงสื่อ
// ผู้มีสิทธิ์ media.review ตรวจ อนุมัติ/ส่งกลับแก้ไข และจัดตารางไม่ให้โพสต์ชนกัน
// draft → pending → approved → published   (pending → returned → pending …)
// ============================================================
import { Response } from 'express';
import { prisma } from '../lib/prisma';
import { AuthRequest } from '../middleware/auth.middleware';
import { hasPermission } from '../config/permissions.config';
import { collectStorageUrls, deleteUnreferencedFiles, storagePathFromUrl } from '../lib/storage-cleanup';
import { readSettings } from './site.controller';
import { notifyMediaPending, notifyMediaResult } from '../lib/doc-notify';

/** Two posts on the same channel closer than this are flagged as a clash. */
const CLASH_WINDOW_MIN = Number(process.env.MEDIA_CLASH_WINDOW_MIN || 120);
const ACTIVE = ['pending', 'approved', 'published'];

const can = (req: AuthRequest, perm: string) => req.user?.role === 'SUPER_ADMIN' || hasPermission(req.user?.permissions ?? [], perm);
const isReviewer = (req: AuthRequest) => can(req, 'media.review');

const userSel = { select: { id: true, name: true } } as const;
const include = { requestedBy: userSel, reviewedBy: userSel } as const;

function parseBody(body: any) {
    const errors: string[] = [];
    const title = String(body.title ?? '').trim();
    const department = String(body.department ?? '').trim();
    const channels: string[] = Array.isArray(body.channels) ? body.channels.map((c: any) => String(c).trim()).filter(Boolean) : [];
    const format = String(body.format ?? '').trim();
    const content = String(body.content ?? '').trim();
    const link = body.link ? String(body.link).trim() : null;
    const publishAt = new Date(body.publishAt);
    const attachmentUrls: string[] = Array.isArray(body.attachmentUrls) ? body.attachmentUrls.map(String) : [];
    if (!title) errors.push('กรุณาระบุหัวข้อ');
    if (!department) errors.push('กรุณาเลือกหน่วยงาน');
    if (!channels.length) errors.push('กรุณาเลือกช่องทางอย่างน้อย 1 ช่องทาง');
    if (!format) errors.push('กรุณาเลือกรูปแบบสื่อ');
    if (!content) errors.push('กรุณากรอกเนื้อหา');
    if (Number.isNaN(publishAt.getTime())) errors.push('กรุณาระบุวันเวลาลงสื่อ');
    if (link && !/^https?:\/\//i.test(link)) errors.push('ลิงก์ต้องขึ้นต้นด้วย http:// หรือ https://');
    if (attachmentUrls.some(u => !storagePathFromUrl(u))) errors.push('ไฟล์แนบต้องอัปโหลดผ่านระบบ');
    if (title.length > 250) errors.push('หัวข้อยาวเกินไป');
    return { errors, data: { title, department, channels, format, content, link, publishAt, attachmentUrls } };
}

/** Other active posts sharing a channel within the clash window. */
async function findClashes(channels: string[], publishAt: Date, excludeId?: string) {
    if (!channels.length || Number.isNaN(publishAt.getTime())) return [];
    const ms = CLASH_WINDOW_MIN * 60_000;
    return prisma.mediaPost.findMany({
        where: {
            id: excludeId ? { not: excludeId } : undefined,
            status: { in: ACTIVE },
            channels: { hasSome: channels },
            publishAt: { gte: new Date(publishAt.getTime() - ms), lte: new Date(publishAt.getTime() + ms) },
        },
        select: { id: true, title: true, department: true, channels: true, publishAt: true, status: true },
        orderBy: { publishAt: 'asc' },
    });
}

async function loadOwnOrReview(req: AuthRequest, res: Response) {
    const post = await prisma.mediaPost.findUnique({ where: { id: String(req.params.id) }, include });
    if (!post) { res.status(404).json({ error: 'ไม่พบงานสื่อนี้' }); return null; }
    if (post.requestedById !== req.user!.userId && !isReviewer(req)) { res.status(403).json({ error: 'คุณไม่มีสิทธิ์เข้าถึงงานสื่อนี้' }); return null; }
    return post;
}

// GET /api/media-posts?scope=mine|review|all&from&to
export const listPosts = async (req: AuthRequest, res: Response) => {
    try {
        const scope = String(req.query.scope ?? 'mine');
        const where: any = {};
        if (scope === 'mine' || !isReviewer(req)) where.requestedById = req.user!.userId;
        else if (scope === 'review') where.status = 'pending';
        if (req.query.from || req.query.to) {
            where.publishAt = {};
            if (req.query.from) where.publishAt.gte = new Date(String(req.query.from));
            if (req.query.to) where.publishAt.lte = new Date(String(req.query.to));
        }
        const posts = await prisma.mediaPost.findMany({ where, include, orderBy: scope === 'review' ? { publishAt: 'asc' } : { createdAt: 'desc' }, take: 300 });
        if (scope !== 'review') return res.json(posts);
        // queue items carry their clashes so the reviewer sees them at a glance
        const withClashes = await Promise.all(posts.map(async p => ({ ...p, clashes: await findClashes(p.channels, p.publishAt, p.id) })));
        return res.json(withClashes);
    } catch (e) {
        console.error('listPosts', e);
        return res.status(500).json({ error: 'โหลดงานสื่อไม่สำเร็จ' });
    }
};

// GET /api/media-posts/calendar?from&to — every scheduled post (titles only), so units can pick a free slot
export const calendar = async (req: AuthRequest, res: Response) => {
    try {
        const from = req.query.from ? new Date(String(req.query.from)) : new Date(Date.now() - 7 * 86400_000);
        const to = req.query.to ? new Date(String(req.query.to)) : new Date(Date.now() + 60 * 86400_000);
        const posts = await prisma.mediaPost.findMany({
            where: { status: { in: ACTIVE }, publishAt: { gte: from, lte: to } },
            select: { id: true, title: true, department: true, channels: true, format: true, publishAt: true, status: true, requestedById: true },
            orderBy: { publishAt: 'asc' },
        });
        return res.json(posts);
    } catch (e) {
        console.error('calendar', e);
        return res.status(500).json({ error: 'โหลดตารางลงสื่อไม่สำเร็จ' });
    }
};

// GET /api/media-posts/clashes?channels=a,b&publishAt=&excludeId=
export const checkClashes = async (req: AuthRequest, res: Response) => {
    const channels = String(req.query.channels ?? '').split(',').map(s => s.trim()).filter(Boolean);
    const at = new Date(String(req.query.publishAt ?? ''));
    try {
        return res.json({ windowMinutes: CLASH_WINDOW_MIN, clashes: await findClashes(channels, at, req.query.excludeId ? String(req.query.excludeId) : undefined) });
    } catch {
        return res.status(500).json({ error: 'ตรวจสอบเวลาชนไม่สำเร็จ' });
    }
};

// GET /api/media-posts/review/count
export const reviewCount = async (req: AuthRequest, res: Response) => {
    if (!isReviewer(req)) return res.json({ count: 0 });
    return res.json({ count: await prisma.mediaPost.count({ where: { status: 'pending' } }) });
};

// GET /api/media-posts/:id
export const getPost = async (req: AuthRequest, res: Response) => {
    const post = await loadOwnOrReview(req, res);
    if (!post) return;
    return res.json({ ...post, clashes: await findClashes(post.channels, post.publishAt, post.id) });
};

// POST /api/media-posts   body: {..., submit?: boolean}
export const createPost = async (req: AuthRequest, res: Response) => {
    const { errors, data } = parseBody(req.body ?? {});
    if (errors.length) return res.status(400).json({ error: errors.join(' · ') });
    try {
        const submit = !!req.body.submit;
        const post = await prisma.mediaPost.create({
            data: { ...data, requestedById: req.user!.userId, status: submit ? 'pending' : 'draft', submittedAt: submit ? new Date() : null },
            include,
        });
        if (submit) void notifyMediaPending(post.id, req.user!.userId);
        return res.status(201).json({ ...post, clashes: await findClashes(post.channels, post.publishAt, post.id) });
    } catch (e) {
        console.error('createPost', e);
        return res.status(500).json({ error: 'บันทึกงานสื่อไม่สำเร็จ' });
    }
};

// PATCH /api/media-posts/:id — owner edits while draft / returned / pending; reviewer may also reschedule
export const updatePost = async (req: AuthRequest, res: Response) => {
    const post = await loadOwnOrReview(req, res);
    if (!post) return;
    const owner = post.requestedById === req.user!.userId;
    const editable = owner ? ['draft', 'returned', 'pending'].includes(post.status) : isReviewer(req) && ['pending', 'approved'].includes(post.status);
    if (!editable) return res.status(409).json({ error: 'งานสื่อนี้แก้ไขไม่ได้ในสถานะปัจจุบัน' });
    const { errors, data } = parseBody({ ...post, ...req.body });
    if (errors.length) return res.status(400).json({ error: errors.join(' · ') });
    try {
        const submit = owner && !!req.body.submit && ['draft', 'returned'].includes(post.status);
        const updated = await prisma.mediaPost.update({
            where: { id: post.id },
            data: { ...data, ...(submit ? { status: 'pending', submittedAt: new Date() } : {}) },
            include,
        });
        deleteUnreferencedFiles(post.attachmentUrls.filter(u => !updated.attachmentUrls.includes(u)));
        if (submit) void notifyMediaPending(post.id, req.user!.userId);
        return res.json({ ...updated, clashes: await findClashes(updated.channels, updated.publishAt, updated.id) });
    } catch (e) {
        console.error('updatePost', e);
        return res.status(500).json({ error: 'บันทึกงานสื่อไม่สำเร็จ' });
    }
};

// POST /api/media-posts/:id/submit
export const submitPost = async (req: AuthRequest, res: Response) => {
    const r = await prisma.mediaPost.updateMany({
        where: { id: String(req.params.id), requestedById: req.user!.userId, status: { in: ['draft', 'returned'] } },
        data: { status: 'pending', submittedAt: new Date() },
    });
    if (!r.count) return res.status(409).json({ error: 'ส่งตรวจไม่ได้ (ไม่พบ หรือส่งไปแล้ว)' });
    void notifyMediaPending(String(req.params.id), req.user!.userId);
    return res.json({ ok: true });
};

// POST /api/media-posts/:id/approve  body: {note?, publishAt?}
export const approvePost = async (req: AuthRequest, res: Response) => {
    const publishAt = req.body?.publishAt ? new Date(req.body.publishAt) : undefined;
    if (publishAt && Number.isNaN(publishAt.getTime())) return res.status(400).json({ error: 'วันเวลาลงสื่อไม่ถูกต้อง' });
    const r = await prisma.mediaPost.updateMany({
        where: { id: String(req.params.id), status: 'pending' },
        data: { status: 'approved', note: req.body?.note ? String(req.body.note).trim() : null, reviewedById: req.user!.userId, reviewedAt: new Date(), ...(publishAt ? { publishAt } : {}) },
    });
    if (!r.count) return res.status(409).json({ error: 'งานนี้ไม่ได้อยู่ในสถานะรอตรวจ' });
    void notifyMediaResult(String(req.params.id), true, req.user!.userId);
    return res.json({ ok: true });
};

// POST /api/media-posts/:id/return  body: {note}
export const returnPost = async (req: AuthRequest, res: Response) => {
    const note = String(req.body?.note ?? '').trim();
    if (!note) return res.status(400).json({ error: 'กรุณาระบุสิ่งที่ต้องแก้ไข' });
    const r = await prisma.mediaPost.updateMany({
        where: { id: String(req.params.id), status: { in: ['pending', 'approved'] } },
        data: { status: 'returned', note, reviewedById: req.user!.userId, reviewedAt: new Date() },
    });
    if (!r.count) return res.status(409).json({ error: 'ส่งกลับแก้ไขไม่ได้ในสถานะปัจจุบัน' });
    void notifyMediaResult(String(req.params.id), false, req.user!.userId);
    return res.json({ ok: true });
};

// POST /api/media-posts/:id/published  body: {publishedUrl?}
export const markPublished = async (req: AuthRequest, res: Response) => {
    const post = await loadOwnOrReview(req, res);
    if (!post) return;
    if (post.status !== 'approved') return res.status(409).json({ error: 'ต้องผ่านการตรวจก่อนจึงจะบันทึกว่าลงแล้ว' });
    const url = req.body?.publishedUrl ? String(req.body.publishedUrl).trim() : null;
    if (url && !/^https?:\/\//i.test(url)) return res.status(400).json({ error: 'ลิงก์โพสต์ไม่ถูกต้อง' });
    await prisma.mediaPost.update({ where: { id: post.id }, data: { status: 'published', publishedAt: new Date(), publishedUrl: url } });
    return res.json({ ok: true });
};

// DELETE /api/media-posts/:id — owner while not yet approved; reviewer any time
export const deletePost = async (req: AuthRequest, res: Response) => {
    const post = await loadOwnOrReview(req, res);
    if (!post) return;
    const owner = post.requestedById === req.user!.userId;
    if (!isReviewer(req) && !(owner && ['draft', 'returned', 'pending'].includes(post.status))) {
        return res.status(409).json({ error: 'ลบไม่ได้ เนื่องจากงานนี้ผ่านการตรวจแล้ว' });
    }
    await prisma.mediaPost.delete({ where: { id: post.id } });
    deleteUnreferencedFiles(collectStorageUrls(post.attachmentUrls).concat(post.attachmentUrls));
    return res.json({ ok: true });
};

// ─── Channels = the organisation's official pages ─────────────
// One list for every system: the pages edited in web 2 (เว็บไซต์หลัก → ข้อมูลติดต่อ → ช่องทางของแต่ละหน่วยงาน).
// Pages belong to the whole organisation — any unit may post on any of them.
const PLATFORM: Record<string, string> = { facebook: 'Facebook', instagram: 'Instagram', youtube: 'YouTube', tiktok: 'TikTok', line: 'LINE', website: 'เว็บไซต์' };
export const WEBSITE_CHANNEL = 'เว็บไซต์หลัก';

export async function mediaChannelGroups() {
    const orgs: any[] = (await readSettings()).contact?.orgs ?? [];
    const groups = orgs
        .map(o => ({
            page: String(o.name ?? '').trim(),
            logoUrl: String(o.logoUrl ?? ''),
            channels: (Array.isArray(o.links) ? o.links : [])
                .filter((l: any) => PLATFORM[l?.kind])
                .map((l: any) => ({ id: `${String(o.name).trim()} · ${PLATFORM[l.kind]}`, platform: PLATFORM[l.kind], kind: l.kind, handle: String(l.handle ?? ''), url: String(l.url ?? '') })),
        }))
        .filter(g => g.page && g.channels.length);
    groups.push({ page: 'เว็บไซต์', logoUrl: '', channels: [{ id: WEBSITE_CHANNEL, platform: 'เว็บไซต์', kind: 'website', handle: 'fityatulhaq.org', url: '' }] });
    return groups;
}

// GET /api/media-posts/channels
export const listChannels = async (_req: AuthRequest, res: Response) => {
    try { res.json(await mediaChannelGroups()); }
    catch (e) { console.error('listChannels', e); res.status(500).json({ error: 'โหลดช่องทางไม่สำเร็จ' }); }
};
