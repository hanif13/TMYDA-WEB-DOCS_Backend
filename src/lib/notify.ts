// ============================================================
// Notifications to staff (web 2): Web Push to every device the person turned on, and email as
// the fallback for people with no device (or when they choose email too). Each person picks per
// event in their profile (User.notifyPrefs). Sending never blocks or fails the action that caused it.
// ============================================================
import webpush from 'web-push';
import { prisma } from './prisma';
import { sendMemberEmail } from './site-mail';

type EventDef = { label: string; group: string; /** shown only to people with this permission (null = everyone) */ perm: string | null; def?: Channel };
export type Channel = { push: boolean; email: 'fallback' | 'always' | 'never' };
/** push on; email only when the person has no device with notifications on */
export const DEFAULT_CHANNEL: Channel = { push: true, email: 'fallback' };

export const NOTIFY_EVENTS = {
    doc_action: { label: 'มีเอกสารรอคุณอนุมัติหรือลงนาม', group: 'เอกสาร', perm: null },
    doc_returned: { label: 'คำขอเอกสารของคุณถูกส่งกลับแก้ไข / มีการขอแก้ไข', group: 'เอกสาร', perm: null },
    doc_issued: { label: 'เอกสารของคุณอนุมัติครบ ออกเลขแล้ว', group: 'เอกสาร', perm: null },
    doc_new_direct: { label: 'มีคำขอเอกสารใหม่รอฝ่ายเลขาออกเลข', group: 'เอกสาร', perm: 'documents.edit' },
    media_pending: { label: 'มีงานสื่อส่งมารอตรวจ', group: 'งานสื่อ', perm: 'media.review' },
    media_result: { label: 'งานสื่อของคุณผ่านการตรวจ / ถูกส่งกลับ', group: 'งานสื่อ', perm: null },
    member_application: { label: 'มีใบสมัครสมาชิกใหม่รออนุมัติ', group: 'สมาชิก', perm: 'site_members.edit' },
    member_payment: { label: 'สมาชิกแจ้งชำระค่าบำรุง (รอตรวจสลิป)', group: 'สมาชิก', perm: 'members.edit' },
    member_cancelled: { label: 'สมาชิกยกเลิกการเป็นสมาชิกเอง', group: 'สมาชิก', perm: 'site_members.edit' },
    webboard_question: { label: 'มีคำถาม Youth Care ใหม่รอตรวจ', group: 'เว็บบอร์ด', perm: 'website.edit' },
    webboard_thread: { label: 'มีกระทู้ใหม่ในเว็บบอร์ด', group: 'เว็บบอร์ด', perm: 'website.edit' },
    calendar_reminder: { label: 'การแจ้งเตือนนัดหมาย/กิจกรรมในปฏิทินที่คุณตั้งไว้', group: 'ปฏิทิน', perm: null },
    calendar_shared: { label: 'มีคนแชร์นัดหมายให้คุณ / นัดที่แชร์ให้เปลี่ยนเวลาหรือถูกยกเลิก', group: 'ปฏิทิน', perm: null },
    webboard_comment: { label: 'มีความคิดเห็นใหม่ในเว็บบอร์ด', group: 'เว็บบอร์ด', perm: 'website.edit', def: { push: false, email: 'never' } },
} satisfies Record<string, EventDef>;
export type NotifyEvent = keyof typeof NOTIFY_EVENTS;

export function prefsOf(raw: unknown): Record<NotifyEvent, Channel> {
    const saved = (raw && typeof raw === 'object' ? raw : {}) as Record<string, Partial<Channel>>;
    const out = {} as Record<NotifyEvent, Channel>;
    for (const k of Object.keys(NOTIFY_EVENTS) as NotifyEvent[]) {
        const s = saved[k] ?? {};
        const d: Channel = (NOTIFY_EVENTS[k] as EventDef).def ?? DEFAULT_CHANNEL;
        out[k] = {
            push: typeof s.push === 'boolean' ? s.push : d.push,
            email: s.email === 'always' || s.email === 'never' || s.email === 'fallback' ? s.email : d.email,
        };
    }
    return out;
}

/** Staff who hold a permission in the current year (or 'all'), plus the super admin(s). */
export async function staffWith(perm: string, year: number): Promise<string[]> {
    const users = await prisma.user.findMany({
        where: { OR: [{ role: 'SUPER_ADMIN' }, { years: { some: { thaiYear: year, access: 'edit', permissions: { hasSome: [perm, 'all'] } } } }] },
        select: { id: true },
    });
    return users.map(u => u.id);
}

const PORTAL_URL = () => (process.env.PORTAL_URL || (process.env.CORS_ORIGIN || 'http://localhost:3000').split(',')[0].trim()).replace(/\/$/, '');
export const vapidPublicKey = () => process.env.VAPID_PUBLIC_KEY || '';
let vapidReady: boolean | null = null;
function pushReady() {
    if (vapidReady === null) {
        const pub = process.env.VAPID_PUBLIC_KEY, priv = process.env.VAPID_PRIVATE_KEY;
        vapidReady = !!(pub && priv);
        if (vapidReady) webpush.setVapidDetails(process.env.VAPID_SUBJECT || 'mailto:admin@example.com', pub!, priv!);
        else console.warn('[notify] VAPID keys missing — push notifications are off (email fallback still works)');
    }
    return vapidReady;
}

export type Message = { title: string; body: string; /** portal path, e.g. /approvals */ url: string; tag?: string };

/** Push to one person's devices. Returns how many devices accepted it; dead devices are removed. */
async function pushTo(userId: string, msg: Message): Promise<number> {
    if (!pushReady()) return 0;
    const subs = await prisma.pushSubscription.findMany({ where: { userId } });
    let ok = 0;
    const payload = JSON.stringify({ title: msg.title, body: msg.body, url: msg.url, tag: msg.tag });
    await Promise.all(subs.map(async s => {
        try {
            await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, payload, { TTL: 60 * 60 * 24, urgency: 'high' });
            ok++;
            await prisma.pushSubscription.update({ where: { id: s.id }, data: { lastUsedAt: new Date() } }).catch(() => undefined);
        } catch (e: any) {
            // 404/410: the browser dropped this subscription (app removed, permission revoked)
            if (e?.statusCode === 404 || e?.statusCode === 410) await prisma.pushSubscription.delete({ where: { id: s.id } }).catch(() => undefined);
            else console.error('[notify] push failed:', e?.statusCode ?? '', String(e?.body || e?.message || e).slice(0, 200));
        }
    }));
    return ok;
}

/** Send one event to people (ids repeated or empty are fine). Never throws. */
export async function notify(userIds: (string | null | undefined)[], event: NotifyEvent, msg: Message, opts: { except?: string } = {}) {
    try {
        const ids = [...new Set(userIds.filter((x): x is string => !!x && x !== opts.except))];
        if (!ids.length) return;
        const users = await prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, name: true, email: true, notifyPrefs: true } });
        await Promise.all(users.map(async u => {
            const pref = prefsOf(u.notifyPrefs)[event];
            const delivered = pref.push ? await pushTo(u.id, msg) : 0;
            const wantEmail = pref.email === 'always' || (pref.email === 'fallback' && delivered === 0);
            if (wantEmail && u.email && /\S+@\S+\.\S+/.test(u.email)) {
                await sendMemberEmail({
                    to: u.email, kind: `staff:${event}`, subject: msg.title, title: msg.title,
                    paragraphs: [`เรียน ${u.name}`, msg.body],
                    button: { label: 'เปิดในระบบ', url: `${PORTAL_URL()}${msg.url}` },
                    footnote: 'ปิดหรือเปลี่ยนการแจ้งเตือนได้ที่หน้าโปรไฟล์ในระบบบริหารจัดการ',
                }).catch(e => console.error('[notify] email failed:', e));
            }
        }));
    } catch (e) {
        console.error('[notify] failed:', e);
    }
}

/** Fire-and-forget wrapper for controllers: the response does not wait for delivery. */
export const notifyLater = (...args: Parameters<typeof notify>) => { void notify(...args); };

/** Test message to the signed-in person's devices only (no email). */
export const pushTest = (userId: string) => pushTo(userId, { title: 'ทดสอบการแจ้งเตือน', body: 'เครื่องนี้รับการแจ้งเตือนจากระบบได้แล้ว', url: '/profile', tag: 'test' });
