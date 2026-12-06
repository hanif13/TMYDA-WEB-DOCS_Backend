// ============================================================
// ปฏิทินกิจกรรม
//  • unit events ("ปฏิทินหน่วยงาน"): everyone working in the year sees them; adding/editing needs calendar.edit
//  • private events ("ส่วนตัว"): only the owner and the people it is shared with see them — nobody else,
//    not even the super admin. Anyone signed in may keep private events, also in a view-only year.
//  • reminders belong to each person: anyone who can see an event sets their own (any number, up to a year ahead)
// ============================================================
import { Response } from 'express';
import { Prisma } from '@prisma/client';
import { prisma } from '../lib/prisma';
import { AuthRequest } from '../middleware/auth.middleware';
import { context } from '../lib/context';
import { yearFor } from '../lib/year-access';
import { hasPermission } from '../config/permissions.config';
import { notifyLater } from '../lib/notify';
import { formatWhen } from '../lib/event-reminders';

/** transaction client of our (extended) Prisma client */
type Tx = Omit<typeof prisma, '$extends' | '$transaction' | '$connect' | '$disconnect' | '$on' | '$use'>;

const MAX_REMINDERS = 30;
const MAX_MINUTES = 365 * 24 * 60; // one year
const MAX_SHARES = 100;

const fail = (res: Response, e: unknown, msg: string) => { console.error(msg, e); return res.status(500).json({ error: msg }); };
const text = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const optText = (v: unknown, max: number) => text(v, max) || null;

/**
 * Date-times from the portal. A value without a time zone ("2026-12-06T09:00") is Thai time —
 * the server runs in UTC, so it must not be read as server-local time.
 */
export function parseWhen(v: unknown): Date | null {
    if (typeof v !== 'string' || !v.trim()) return null;
    const s = v.trim();
    const d = new Date(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(s) ? `${s}+07:00` : s);
    return Number.isNaN(d.getTime()) ? null : d;
}

/** Reminder offsets in minutes: whole numbers 0 … one year, no repeats. null = the list is not valid. */
function parseReminders(v: unknown): number[] | null {
    if (v === undefined || v === null) return [];
    if (!Array.isArray(v)) return null;
    const out = new Set<number>();
    for (const x of v) {
        const n = Number(x);
        if (!Number.isInteger(n) || n < 0 || n > MAX_MINUTES) return null;
        out.add(n);
    }
    return out.size > MAX_REMINDERS ? null : [...out].sort((a, b) => a - b);
}

const include = (me: string) => ({
    department: { select: { id: true, name: true, theme: true } },
    createdBy: { select: { id: true, name: true } },
    shares: { select: { user: { select: { id: true, name: true } } }, orderBy: { createdAt: 'asc' as const } },
    reminders: { where: { userId: me }, select: { minutesBefore: true }, orderBy: { minutesBefore: 'asc' as const } },
});
type Loaded = Prisma.EventGetPayload<{ include: ReturnType<typeof include> }>;

const canEditUnit = (req: AuthRequest) => req.user!.role === 'SUPER_ADMIN' || hasPermission(req.user!.permissions ?? [], 'calendar.edit');

function view(req: AuthRequest, e: Loaded) {
    const me = req.user!.userId;
    const isPrivate = e.visibility === 'private';
    const isMine = e.createdById === me;
    const { reminders, shares, ...rest } = e;
    return {
        ...rest,
        visibility: isPrivate ? 'private' : 'unit',
        isMine,
        /** private: shared with me by someone else */
        sharedWithMe: isPrivate && !isMine,
        canEdit: isPrivate ? isMine : canEditUnit(req),
        sharedWith: shares.map(s => s.user),
        myReminders: reminders.map(r => r.minutesBefore),
    };
}

/** Can this person see the event? (private: owner or shared; unit: works in that year) */
async function canSee(req: AuthRequest, e: { visibility: string; createdById: string | null; thaiYear: number; id: string }) {
    const me = req.user!.userId;
    if (e.visibility === 'private') {
        if (e.createdById === me) return true;
        return !!(await prisma.eventShare.findUnique({ where: { eventId_userId: { eventId: e.id, userId: me } } }));
    }
    if (req.user!.role === 'SUPER_ADMIN') return true;
    return !!(await prisma.userYear.findUnique({ where: { userId_thaiYear: { userId: me, thaiYear: e.thaiYear } } }));
}

/** Replace one person's reminders for an event. Reminders whose time has already passed are stored as sent. */
async function setReminders(tx: Tx, eventId: string, userId: string, minutes: number[], start: Date) {
    const existing = await tx.eventReminder.findMany({ where: { eventId, userId } });
    const keep = new Set(minutes);
    const gone = existing.filter(r => !keep.has(r.minutesBefore)).map(r => r.id);
    if (gone.length) await tx.eventReminder.deleteMany({ where: { id: { in: gone } } });
    const have = new Set(existing.map(r => r.minutesBefore));
    const now = Date.now();
    const add = minutes.filter(m => !have.has(m));
    if (add.length) {
        await tx.eventReminder.createMany({
            data: add.map(m => ({ eventId, userId, minutesBefore: m, sentAt: start.getTime() - m * 60_000 < now - 60_000 ? new Date() : null })),
            skipDuplicates: true,
        });
    }
}

/**
 * When the start time moves, every reminder is due again. If the new time is so near that some
 * reminders' moments have already passed (but the event has not started), each person gets the
 * closest of those right away — one message, not several at once. The rest stay sent.
 */
async function rearmReminders(tx: Tx, eventId: string, start: Date) {
    const rows = await tx.eventReminder.findMany({ where: { eventId }, select: { id: true, userId: true, minutesBefore: true } });
    const now = Date.now();
    const upcoming = rows.filter(r => start.getTime() - r.minutesBefore * 60_000 >= now);
    const due = upcoming.map(r => r.id);
    if (start.getTime() > now) {
        const missed = rows.filter(r => !due.includes(r.id)).sort((a, b) => a.minutesBefore - b.minutesBefore);
        const seen = new Set<string>();
        for (const r of missed) if (!seen.has(r.userId)) { seen.add(r.userId); due.push(r.id); }
    }
    const past = rows.filter(r => !due.includes(r.id)).map(r => r.id);
    if (due.length) await tx.eventReminder.updateMany({ where: { id: { in: due } }, data: { sentAt: null } });
    if (past.length) await tx.eventReminder.updateMany({ where: { id: { in: past }, sentAt: null }, data: { sentAt: new Date() } });
}

async function logActivity(action: string, details: object) {
    const store = context.getStore();
    if (store?.userId) await prisma.activityLog.create({ data: { userId: store.userId, action, resource: 'Event', details } }).catch(() => undefined);
}

/** Validated common fields (title, start/end, place, details, colour). */
function eventFields(body: any, partial: boolean): { error: string } | { data: Record<string, unknown> } {
    const data: Record<string, unknown> = {};
    if (!partial || body.title !== undefined) {
        const title = text(body.title, 200);
        if (!title) return { error: 'กรุณากรอกชื่อกิจกรรม' };
        data.title = title;
    }
    if (!partial || body.date !== undefined) {
        const date = parseWhen(body.date);
        if (!date) return { error: 'กรุณาระบุวันเวลาเริ่มให้ถูกต้อง' };
        data.date = date;
    }
    if (!partial || body.endDate !== undefined) {
        const end = body.endDate ? parseWhen(body.endDate) : null;
        if (body.endDate && !end) return { error: 'วันเวลาสิ้นสุดไม่ถูกต้อง' };
        data.endDate = end;
    }
    if (data.date && data.endDate && (data.endDate as Date) < (data.date as Date)) return { error: 'เวลาสิ้นสุดต้องไม่ก่อนเวลาเริ่ม' };
    if (!partial || body.location !== undefined) data.location = optText(body.location, 300);
    if (!partial || body.description !== undefined) data.description = optText(body.description, 5000);
    if (!partial || body.color !== undefined) data.color = /^#[0-9a-fA-F]{6}$/.test(String(body.color ?? '')) ? String(body.color) : null;
    return { data };
}

/** Accounts to share with: existing users, not myself, no repeats. */
async function shareTargets(raw: unknown, me: string): Promise<{ error: string } | { ids: string[] }> {
    if (raw === undefined || raw === null) return { ids: [] };
    if (!Array.isArray(raw)) return { error: 'รายชื่อผู้ที่แชร์ไม่ถูกต้อง' };
    const wanted = [...new Set(raw.map(String).filter(id => id && id !== me))];
    if (wanted.length > MAX_SHARES) return { error: `แชร์ได้ไม่เกิน ${MAX_SHARES} คน` };
    const found = await prisma.user.findMany({ where: { id: { in: wanted } }, select: { id: true } });
    if (found.length !== wanted.length) return { error: 'ไม่พบผู้ใช้บางคนที่เลือกแชร์' };
    return { ids: wanted };
}

const sharedMessage = (who: string, e: { id: string; title: string; date: Date }, kind: 'new' | 'changed' | 'cancelled') => ({
    title: kind === 'new' ? `${who} แชร์นัดหมายให้คุณ` : kind === 'changed' ? `นัดหมายมีการเปลี่ยนเวลา` : `นัดหมายถูกยกเลิก`,
    body: `${e.title} — ${formatWhen(e.date)}`,
    url: kind === 'cancelled' ? '/calendar' : `/calendar?event=${e.id}`,
    tag: `event-${e.id}`,
});

// GET /api/events — unit events of the working year + my private events and those shared with me
export const getEvents = async (req: AuthRequest, res: Response) => {
    try {
        const me = req.user!.userId;
        const year = Number(req.query.year) || req.user!.year;
        const range: any = {};
        if (req.query.from) { const f = parseWhen(String(req.query.from)); if (f) range.gte = f; }
        if (req.query.to) { const t = parseWhen(String(req.query.to)); if (t) range.lte = t; }
        const dateWhere = Object.keys(range).length ? { date: range } : {};
        const unitWhere: any = { visibility: 'unit', thaiYear: year, ...dateWhere };
        if (req.query.departmentId) unitWhere.departmentId = String(req.query.departmentId);

        const events = await prisma.event.findMany({
            where: {
                OR: [
                    unitWhere,
                    // personal calendars are not tied to the working year
                    { visibility: 'private', ...dateWhere, OR: [{ createdById: me }, { shares: { some: { userId: me } } }] },
                ],
            },
            include: include(me),
            orderBy: { date: 'asc' },
        });
        return res.json(events.map(e => view(req, e)));
    } catch (error) {
        return fail(res, error, 'เกิดข้อผิดพลาดในการดึงข้อมูลกิจกรรม');
    }
};

// POST /api/events — unit event (calendar.edit); body may carry my reminders
export const createEvent = async (req: AuthRequest, res: Response) => {
    try {
        const f = eventFields(req.body, false);
        if ('error' in f) return res.status(400).json({ error: f.error });
        const departmentId = text(req.body.departmentId, 100);
        if (!departmentId) return res.status(400).json({ error: 'กรุณาเลือกหน่วยงานที่จัด' });
        const reminders = parseReminders(req.body.reminders);
        if (!reminders) return res.status(400).json({ error: `การแจ้งเตือนไม่ถูกต้อง (ไม่เกิน ${MAX_REMINDERS} รายการ ล่วงหน้าไม่เกิน 1 ปี)` });
        const me = req.user!.userId;

        const event = await prisma.$transaction(async tx => {
            const e = await tx.event.create({
                data: { ...(f.data as any), departmentId, visibility: 'unit', createdById: me, thaiYear: yearFor(req, req.body.thaiYear) },
            });
            await setReminders(tx, e.id, me, reminders, e.date);
            return tx.event.findUniqueOrThrow({ where: { id: e.id }, include: include(me) });
        });
        await logActivity('CREATE', { id: event.id, title: event.title });
        return res.status(201).json(view(req, event));
    } catch (error) {
        return fail(res, error, 'เกิดข้อผิดพลาดในการสร้างกิจกรรม');
    }
};

// PATCH /api/events/:id — unit event (calendar.edit)
export const updateEvent = async (req: AuthRequest, res: Response) => {
    try {
        const id = String(req.params.id);
        const existing = await prisma.event.findUnique({ where: { id } });
        if (!existing || existing.visibility === 'private') return res.status(404).json({ error: 'ไม่พบกิจกรรมที่ต้องการแก้ไข' });
        const f = eventFields(req.body, true);
        if ('error' in f) return res.status(400).json({ error: f.error });
        if (req.body.departmentId !== undefined) {
            const d = text(req.body.departmentId, 100);
            if (!d) return res.status(400).json({ error: 'กรุณาเลือกหน่วยงานที่จัด' });
            f.data.departmentId = d;
        }
        const me = req.user!.userId;
        const event = await prisma.$transaction(async tx => {
            const e = await tx.event.update({ where: { id }, data: f.data as any });
            if (e.date.getTime() !== existing.date.getTime()) await rearmReminders(tx, id, e.date);
            return tx.event.findUniqueOrThrow({ where: { id }, include: include(me) });
        });
        await logActivity('UPDATE', { id: event.id, title: event.title });
        return res.json(view(req, event));
    } catch (error) {
        return fail(res, error, 'เกิดข้อผิดพลาดในการแก้ไขกิจกรรม');
    }
};

// DELETE /api/events/:id — unit event (calendar.edit)
export const deleteEvent = async (req: AuthRequest, res: Response) => {
    try {
        const id = String(req.params.id);
        const existing = await prisma.event.findUnique({ where: { id } });
        if (!existing || existing.visibility === 'private') return res.status(404).json({ error: 'ไม่พบกิจกรรมที่ต้องการลบ' });
        await prisma.event.delete({ where: { id } });
        await logActivity('DELETE', { id: existing.id, title: existing.title });
        return res.status(204).send();
    } catch (error) {
        return fail(res, error, 'เกิดข้อผิดพลาดในการลบกิจกรรม');
    }
};

// ─── Private events ───────────────────────────────────────────
// (not written to the activity log: the log is visible to admins, private titles are not)

// POST /api/events/personal  { title, date, endDate?, location?, description?, color?, shareWith?: userId[], reminders?: minutes[] }
export const createPersonalEvent = async (req: AuthRequest, res: Response) => {
    try {
        const f = eventFields(req.body, false);
        if ('error' in f) return res.status(400).json({ error: f.error });
        const reminders = parseReminders(req.body.reminders);
        if (!reminders) return res.status(400).json({ error: `การแจ้งเตือนไม่ถูกต้อง (ไม่เกิน ${MAX_REMINDERS} รายการ ล่วงหน้าไม่เกิน 1 ปี)` });
        const me = req.user!.userId;
        const targets = await shareTargets(req.body.shareWith, me);
        if ('error' in targets) return res.status(400).json({ error: targets.error });

        const event = await prisma.$transaction(async tx => {
            const e = await tx.event.create({
                data: { ...(f.data as any), departmentId: null, visibility: 'private', createdById: me, thaiYear: req.user!.year || new Date().getFullYear() + 543 },
            });
            await setReminders(tx, e.id, me, reminders, e.date);
            if (targets.ids.length) {
                await tx.eventShare.createMany({ data: targets.ids.map(userId => ({ eventId: e.id, userId })) });
                // people it is shared with start with the same reminders; each may change their own
                for (const userId of targets.ids) await setReminders(tx, e.id, userId, reminders, e.date);
            }
            return tx.event.findUniqueOrThrow({ where: { id: e.id }, include: include(me) });
        });
        if (targets.ids.length) notifyLater(targets.ids, 'calendar_shared', sharedMessage(event.createdBy?.name ?? 'มีผู้', event, 'new'));
        return res.status(201).json(view(req, event));
    } catch (error) {
        return fail(res, error, 'บันทึกนัดหมายส่วนตัวไม่สำเร็จ');
    }
};

// PATCH /api/events/personal/:id — owner only; shareWith (when sent) replaces the list
export const updatePersonalEvent = async (req: AuthRequest, res: Response) => {
    try {
        const id = String(req.params.id);
        const me = req.user!.userId;
        const existing = await prisma.event.findUnique({ where: { id }, include: { shares: true, reminders: { where: { userId: me } } } });
        if (!existing || existing.visibility !== 'private' || existing.createdById !== me) {
            return res.status(404).json({ error: 'ไม่พบนัดหมาย หรือคุณไม่ใช่เจ้าของนัดหมายนี้' });
        }
        const f = eventFields(req.body, true);
        if ('error' in f) return res.status(400).json({ error: f.error });
        const end = (f.data.endDate !== undefined ? f.data.endDate : existing.endDate) as Date | null;
        const start = (f.data.date ?? existing.date) as Date;
        if (end && end < start) return res.status(400).json({ error: 'เวลาสิ้นสุดต้องไม่ก่อนเวลาเริ่ม' });
        let reminders: number[] | null = null;
        if (req.body.reminders !== undefined) {
            reminders = parseReminders(req.body.reminders);
            if (!reminders) return res.status(400).json({ error: `การแจ้งเตือนไม่ถูกต้อง (ไม่เกิน ${MAX_REMINDERS} รายการ ล่วงหน้าไม่เกิน 1 ปี)` });
        }
        let added: string[] = [], removed: string[] = [];
        if (req.body.shareWith !== undefined) {
            const targets = await shareTargets(req.body.shareWith, me);
            if ('error' in targets) return res.status(400).json({ error: targets.error });
            const before = new Set(existing.shares.map(s => s.userId));
            added = targets.ids.filter(u => !before.has(u));
            removed = [...before].filter(u => !targets.ids.includes(u));
        }
        const stayed = existing.shares.map(s => s.userId).filter(u => !removed.includes(u));

        const event = await prisma.$transaction(async tx => {
            const e = await tx.event.update({ where: { id }, data: f.data as any });
            if (e.date.getTime() !== existing.date.getTime()) await rearmReminders(tx, id, e.date);
            if (reminders) await setReminders(tx, id, me, reminders, e.date);
            if (removed.length) {
                await tx.eventShare.deleteMany({ where: { eventId: id, userId: { in: removed } } });
                await tx.eventReminder.deleteMany({ where: { eventId: id, userId: { in: removed } } });
            }
            if (added.length) {
                await tx.eventShare.createMany({ data: added.map(userId => ({ eventId: id, userId })), skipDuplicates: true });
                const mine = reminders ?? existing.reminders.map(r => r.minutesBefore);
                for (const userId of added) await setReminders(tx, id, userId, mine, e.date);
            }
            return tx.event.findUniqueOrThrow({ where: { id }, include: include(me) });
        });
        const who = event.createdBy?.name ?? 'มีผู้';
        if (added.length) notifyLater(added, 'calendar_shared', sharedMessage(who, event, 'new'));
        if (event.date.getTime() !== existing.date.getTime() && stayed.length) notifyLater(stayed, 'calendar_shared', sharedMessage(who, event, 'changed'));
        return res.json(view(req, event));
    } catch (error) {
        return fail(res, error, 'แก้ไขนัดหมายไม่สำเร็จ');
    }
};

// DELETE /api/events/personal/:id — owner: delete for everyone · someone it was shared with: remove it from my calendar
export const deletePersonalEvent = async (req: AuthRequest, res: Response) => {
    try {
        const id = String(req.params.id);
        const me = req.user!.userId;
        const e = await prisma.event.findUnique({ where: { id }, include: { shares: true, createdBy: { select: { name: true } } } });
        if (!e || e.visibility !== 'private') return res.status(404).json({ error: 'ไม่พบนัดหมาย' });
        if (e.createdById === me) {
            await prisma.event.delete({ where: { id } });
            const others = e.shares.map(s => s.userId);
            if (others.length && e.date.getTime() > Date.now()) notifyLater(others, 'calendar_shared', sharedMessage(e.createdBy?.name ?? '', e, 'cancelled'));
            return res.status(204).send();
        }
        if (!e.shares.some(s => s.userId === me)) return res.status(404).json({ error: 'ไม่พบนัดหมาย' });
        await prisma.$transaction([
            prisma.eventShare.delete({ where: { eventId_userId: { eventId: id, userId: me } } }),
            prisma.eventReminder.deleteMany({ where: { eventId: id, userId: me } }),
        ]);
        return res.status(204).send();
    } catch (error) {
        return fail(res, error, 'ลบนัดหมายไม่สำเร็จ');
    }
};

// PUT /api/events/:id/reminders  { reminders: minutes[] } — my own reminders for any event I can see
export const setMyReminders = async (req: AuthRequest, res: Response) => {
    try {
        const id = String(req.params.id);
        const me = req.user!.userId;
        const e = await prisma.event.findUnique({ where: { id } });
        if (!e || !(await canSee(req, e))) return res.status(404).json({ error: 'ไม่พบกิจกรรม' });
        const reminders = parseReminders(req.body?.reminders);
        if (!reminders) return res.status(400).json({ error: `การแจ้งเตือนไม่ถูกต้อง (ไม่เกิน ${MAX_REMINDERS} รายการ ล่วงหน้าไม่เกิน 1 ปี)` });
        const event = await prisma.$transaction(async tx => {
            await setReminders(tx, id, me, reminders, e.date);
            return tx.event.findUniqueOrThrow({ where: { id }, include: include(me) });
        });
        return res.json(view(req, event));
    } catch (error) {
        return fail(res, error, 'บันทึกการแจ้งเตือนไม่สำเร็จ');
    }
};
