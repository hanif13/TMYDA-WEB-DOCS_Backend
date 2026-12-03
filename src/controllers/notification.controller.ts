// Staff notifications: devices (Web Push subscriptions) and per-event choices of the signed-in person.
import { Response } from 'express';
import { prisma } from '../lib/prisma';
import { AuthRequest } from '../middleware/auth.middleware';
import { NOTIFY_EVENTS, NotifyEvent, prefsOf, pushTest, vapidPublicKey } from '../lib/notify';

const fail = (res: Response, e: unknown, msg: string) => { console.error(msg, e); return res.status(500).json({ error: msg }); };

// GET /api/notifications
export const getNotificationSettings = async (req: AuthRequest, res: Response) => {
    try {
        const me = await prisma.user.findUnique({ where: { id: req.user!.userId }, select: { email: true, notifyPrefs: true, pushSubscriptions: { select: { id: true, endpoint: true, userAgent: true, createdAt: true }, orderBy: { createdAt: 'desc' } } } });
        res.json({
            publicKey: vapidPublicKey(),
            email: me?.email ?? null,
            // staff-only events are listed for people who hold that permission this year
            events: (Object.keys(NOTIFY_EVENTS) as NotifyEvent[])
                .filter(key => { const perm = NOTIFY_EVENTS[key].perm; return !perm || req.user!.role === 'SUPER_ADMIN' || (req.user!.permissions ?? []).some(x => x === perm || x === 'all'); })
                .map(key => ({ key, label: NOTIFY_EVENTS[key].label, group: NOTIFY_EVENTS[key].group })),
            prefs: prefsOf(me?.notifyPrefs),
            devices: (me?.pushSubscriptions ?? []).map(d => ({ id: d.id, endpoint: d.endpoint, userAgent: d.userAgent, createdAt: d.createdAt })),
        });
    } catch (e) { fail(res, e, 'โหลดการตั้งค่าการแจ้งเตือนไม่สำเร็จ'); }
};

// POST /api/notifications/subscribe  { subscription: { endpoint, keys: { p256dh, auth } } }
export const subscribe = async (req: AuthRequest, res: Response) => {
    try {
        const s = req.body?.subscription;
        const endpoint = typeof s?.endpoint === 'string' ? s.endpoint : '';
        const p256dh = typeof s?.keys?.p256dh === 'string' ? s.keys.p256dh : '';
        const auth = typeof s?.keys?.auth === 'string' ? s.keys.auth : '';
        if (!/^https:\/\//.test(endpoint) || !p256dh || !auth || endpoint.length > 2000) return res.status(400).json({ error: 'ข้อมูลการแจ้งเตือนของเครื่องไม่ถูกต้อง' });
        const userAgent = String(req.headers['user-agent'] ?? '').slice(0, 300) || null;
        // one device = one account: signing in with another account moves the device to it
        await prisma.pushSubscription.upsert({
            where: { endpoint },
            create: { endpoint, p256dh, auth, userAgent, userId: req.user!.userId },
            update: { p256dh, auth, userAgent, userId: req.user!.userId, lastUsedAt: new Date() },
        });
        res.json({ ok: true });
    } catch (e) { fail(res, e, 'เปิดการแจ้งเตือนไม่สำเร็จ'); }
};

// POST /api/notifications/unsubscribe  { endpoint } or { id }
export const unsubscribe = async (req: AuthRequest, res: Response) => {
    try {
        const where = typeof req.body?.id === 'string' ? { id: req.body.id } : { endpoint: String(req.body?.endpoint ?? '') };
        await prisma.pushSubscription.deleteMany({ where: { ...where, userId: req.user!.userId } });
        res.json({ ok: true });
    } catch (e) { fail(res, e, 'ปิดการแจ้งเตือนไม่สำเร็จ'); }
};

// PUT /api/notifications/prefs  { prefs: { <event>: { push, email } } }
export const savePrefs = async (req: AuthRequest, res: Response) => {
    try {
        const prefs = prefsOf(req.body?.prefs);
        await prisma.user.update({ where: { id: req.user!.userId }, data: { notifyPrefs: prefs as any } });
        res.json({ ok: true, prefs });
    } catch (e) { fail(res, e, 'บันทึกการตั้งค่าการแจ้งเตือนไม่สำเร็จ'); }
};

// POST /api/notifications/test — push to my own devices
export const sendTest = async (req: AuthRequest, res: Response) => {
    try {
        const n = await pushTest(req.user!.userId);
        if (!n) return res.status(400).json({ error: 'ยังไม่มีเครื่องที่เปิดการแจ้งเตือน หรือส่งไม่สำเร็จ' });
        res.json({ ok: true, devices: n });
    } catch (e) { fail(res, e, 'ส่งการแจ้งเตือนทดสอบไม่สำเร็จ'); }
};
