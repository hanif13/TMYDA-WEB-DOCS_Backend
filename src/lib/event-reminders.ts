// ============================================================
// Calendar reminders. Once a minute, reminders whose time has come (start − minutesBefore) are claimed
// and sent to their person through the staff notifications (Web Push, email as fallback — each person's
// choice for "calendar_reminder" in their profile). A reminder is claimed before it is sent, so two
// server instances can never send it twice.
// ============================================================
import { prisma } from './prisma';
import { notify } from './notify';

const TZ = 'Asia/Bangkok';
const TICK_MS = 60_000;
/** a reminder found more than this late (server was down) is dropped instead of sent */
const STALE_MS = 6 * 60 * 60_000;

/** "อา. 7 ธ.ค. 2569 เวลา 09:00 น." in Thai time */
export function formatWhen(d: Date) {
    const date = d.toLocaleDateString('th-TH', { timeZone: TZ, weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
    const time = d.toLocaleTimeString('th-TH', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hour12: false });
    return `${date} เวลา ${time} น.`;
}

/** "อีก 30 นาที", "อีก 2 ชั่วโมง 15 นาที", "อีก 3 วัน", "เริ่มแล้ว" */
export function relativeLabel(start: Date, now = new Date()) {
    let mins = Math.round((start.getTime() - now.getTime()) / 60_000);
    if (mins <= 0) return 'เริ่มแล้ว';
    if (mins < 60) return `อีก ${mins} นาที`;
    const days = Math.floor(mins / 1440); mins -= days * 1440;
    const hours = Math.floor(mins / 60); mins -= hours * 60;
    if (days >= 1) return hours ? `อีก ${days} วัน ${hours} ชั่วโมง` : `อีก ${days} วัน`;
    return mins ? `อีก ${hours} ชั่วโมง ${mins} นาที` : `อีก ${hours} ชั่วโมง`;
}

type Due = { id: string; userId: string; eventId: string; title: string; date: Date; location: string | null; due: Date };

export async function sendDueReminders(now = new Date()) {
    const rows = await prisma.$queryRaw<Due[]>`
        SELECT r.id, r."userId", e.id AS "eventId", e.title, e.date, e.location,
               e.date - make_interval(mins => r."minutesBefore") AS due
        FROM "EventReminder" r JOIN "Event" e ON e.id = r."eventId"
        WHERE r."sentAt" IS NULL AND e.date - make_interval(mins => r."minutesBefore") <= ${now}
        ORDER BY due ASC
        LIMIT 500`;
    let sent = 0;
    for (const r of rows) {
        const claimed = await prisma.eventReminder.updateMany({ where: { id: r.id, sentAt: null }, data: { sentAt: new Date() } });
        if (!claimed.count) continue; // another instance took it
        if (now.getTime() - new Date(r.due).getTime() > STALE_MS) continue;
        await notify([r.userId], 'calendar_reminder', {
            title: `🔔 ${r.title}`,
            body: `${relativeLabel(new Date(r.date), now)} · ${formatWhen(new Date(r.date))}${r.location ? ` · ${r.location}` : ''}`,
            url: `/calendar?event=${r.eventId}`,
            tag: `reminder-${r.id}`,
        });
        sent++;
    }
    return sent;
}

let timer: NodeJS.Timeout | null = null;
let running = false;

/** Start the once-a-minute check (EVENT_REMINDERS_DISABLED=true turns it off). */
export function startEventReminders() {
    if (timer || process.env.EVENT_REMINDERS_DISABLED === 'true') return;
    const tick = async () => {
        if (running) return;
        running = true;
        try {
            const n = await sendDueReminders();
            if (n) console.log(`[reminders] sent ${n}`);
        } catch (e) {
            console.error('[reminders] check failed:', e);
        } finally {
            running = false;
        }
    };
    timer = setInterval(tick, TICK_MS);
    setTimeout(tick, 5_000);
}
