// Staff notifications about the public website (web 1): member applications, payment slips,
// cancellations and webboard posts. Delivery and per-person choices: lib/notify.ts.
import { notify, staffWith, type Message, type NotifyEvent } from './notify';
import { thaiYearNow } from './pdf/thai';

const short = (s: string, n = 90) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const PERM: Partial<Record<NotifyEvent, string>> = {
    member_application: 'site_members.edit', member_cancelled: 'site_members.edit', member_payment: 'members.edit',
    webboard_question: 'website.edit', webboard_thread: 'website.edit', webboard_comment: 'website.edit',
};
async function toStaff(event: NotifyEvent, msg: Message) {
    try { await notify(await staffWith(PERM[event]!, thaiYearNow()), event, msg); }
    catch (e) { console.error('[notify]', event, e); }
}

export const notifySite = {
    application: (name: string, again = false) => toStaff('member_application', {
        title: again ? 'มีใบสมัครสมาชิกยื่นใหม่รออนุมัติ' : 'มีใบสมัครสมาชิกใหม่รออนุมัติ',
        body: `${short(name)} สมัครสมาชิกเว็บไซต์ — รอตรวจและอนุมัติ`, url: '/website/members', tag: 'member-applications',
    }),
    payment: (name: string, amount: number, months: number) => toStaff('member_payment', {
        title: 'สมาชิกแจ้งชำระค่าบำรุง',
        body: `${short(name)} แจ้งโอน ${amount.toLocaleString('th-TH')} บาท (${months} เดือน) — รอตรวจสลิป`, url: '/members', tag: 'member-payments',
    }),
    cancelled: (name: string, reason: string) => toStaff('member_cancelled', {
        title: 'สมาชิกยกเลิกการเป็นสมาชิก',
        body: `${short(name)}${reason ? ` — เหตุผล: ${short(reason, 120)}` : ''}`, url: '/website/members',
    }),
    thread: (title: string, author: string, question: boolean) => toStaff(question ? 'webboard_question' : 'webboard_thread', {
        title: question ? 'มีคำถาม Youth Care ใหม่รอตรวจ' : 'มีกระทู้ใหม่ในเว็บบอร์ด',
        body: question ? short(title) : `${short(title)} — โดย ${author}`, url: '/website/webboard', tag: question ? 'webboard-questions' : undefined,
    }),
    comment: (threadTitle: string, author: string) => toStaff('webboard_comment', {
        title: 'มีความคิดเห็นใหม่ในเว็บบอร์ด', body: `${author} ตอบในกระทู้ "${short(threadTitle, 70)}"`, url: '/website/webboard',
    }),
};
