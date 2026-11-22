// End-to-end check of the merged membership flow on the dev DB (register on web 1 → verify → approve in web 2 → payment → profile).
// Creates a fake applicant and a temporary staff user, and removes both at the end.
//   npx ts-node --transpile-only scripts/e2e-members-dev.ts
import { PrismaClient } from '@prisma/client';
import bcrypt from 'bcryptjs';
const prisma = new PrismaClient();
const API = 'http://localhost:4000/api';
const EMAIL = 'e2e-applicant@example.test';
const call = async (path: string, opts: { method?: string; body?: unknown; token?: string } = {}) => {
  const r = await fetch(API + path, { method: opts.method ?? (opts.body ? 'POST' : 'GET'), headers: { 'Content-Type': 'application/json', ...(opts.token ? { Authorization: `Bearer ${opts.token}` } : {}) }, body: opts.body ? JSON.stringify(opts.body) : undefined });
  const t = await r.text(); let d: any; try { d = JSON.parse(t); } catch { d = t; }
  return { s: r.status, d };
};
const check = (name: string, ok: boolean, extra = '') => console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`);
(async () => {
  if (!process.env.DATABASE_URL?.includes('fityatulhak_dev')) throw new Error('not dev db');
  const form: any = {
    email: EMAIL, password: 'TestPass123', fullName: 'ผู้สมัคร ทดสอบระบบ', nickname: 'ทดสอบ', birthDate: '2005-03-01', bloodType: 'O', address: 'ที่อยู่ทดสอบ',
    phoneNumber: '0800000001', facebook: 'fb-test', lineId: 'line-test', emergencyContact: 'แม่ 0800000002', education: 'ปริญญาตรี', institution: 'มหาวิทยาลัยทดสอบ',
    fieldOfStudy: 'ทดสอบ', occupation: 'นักศึกษา', workplace: 'มหาวิทยาลัยทดสอบ', workProvince: 'ยะลา', maritalStatus: 'โสด', knowFrom: 'เพื่อน',
    skills: 'ทดสอบ', interests: 'ทดสอบ', activities: { fityatulhaq: { selected: true, detail: '12' }, pobpa: true },
    memberType: 'student', monthlyFee: 20, rulesAccepted: true, accepted: [],
  };
  const st0 = await call('/public/settings'); form.accepted = (st0.d?.membership?.conditions ?? []).map(() => true);
  let r = await call('/member/register', { body: form });
  check('fee below minimum rejected', r.s === 400 && /30/.test(r.d.error), r.d.error);
  r = await call('/member/register', { body: { ...form, monthlyFee: 50, rulesAccepted: false } });
  check('bylaws must be accepted', r.s === 400, r.d.error);
  r = await call('/member/register', { body: { ...form, monthlyFee: 50 } });
  check('register', r.s === 201, JSON.stringify(r.d).slice(0, 60));
  const acc = await prisma.siteMember.findUnique({ where: { email: EMAIL }, include: { member: true } });
  check('register record created and linked', !!acc?.member && acc.member.status === 'รอตรวจสอบ' && acc.member.monthlyFee === 50 && acc.member.memberType === 'student', `${acc?.member?.status} ${acc?.member?.monthlyFee}`);
  const log = await prisma.siteEmailLog.findFirst({ where: { memberId: acc!.id, kind: 'verify' }, orderBy: { createdAt: 'desc' } });
  const token = log?.html.match(/token=([A-Za-z0-9_\-]+)/)?.[1];
  r = await call('/member/verify', { body: { token } });
  check('verify email', r.s === 200, JSON.stringify(r.d));
  r = await call('/member/login', { body: { email: EMAIL, password: 'TestPass123' } });
  check('login (pending)', r.s === 200 && r.d.member?.status === 'pending' && r.d.member?.membership?.monthlyFee === 50, r.d.member?.status);
  const mtoken = r.d.token;
  r = await call('/member/me/fee', { method: 'PUT', token: mtoken, body: { memberType: 'working', monthlyFee: 80 } });
  check('pledge below working minimum rejected', r.s === 400, r.d.error);
  r = await call('/member/me/fee', { method: 'PUT', token: mtoken, body: { memberType: 'working', monthlyFee: 150 } });
  check('member updates pledge', r.s === 200 && r.d.membership?.monthlyFee === 150, String(r.d.membership?.monthlyFee));
  const pw = Math.random().toString(36).slice(2) + 'A1';
  await prisma.user.create({ data: { username: 'tmp_e2e_staff', name: 'ทดสอบชั่วคราว', role: 'SUPER_ADMIN', passwordHash: await bcrypt.hash(pw, 10) } as any });
  try {
    r = await call('/auth/login', { body: { username: 'tmp_e2e_staff', password: pw } });
    const st = r.d.token || r.d.accessToken;
    check('staff login', !!st, r.s + '');
    const id = acc!.member!.id;
    r = await call(`/members/${id}/status`, { method: 'PATCH', token: st, body: { status: 'อนุมัติ' } });
    const after = await prisma.siteMember.findUnique({ where: { id: acc!.id } });
    check('approve in web 2 approves the web 1 account', r.s === 200 && after?.status === 'approved', after?.status);
    r = await call(`/members/${id}/payments`, { token: st, body: { amount: 450, months: 3, periodStart: '2026-11', paidAt: '2026-11-20', method: 'โอน', note: 'ทดสอบ' } });
    check('record payment', r.s === 201, JSON.stringify(r.d).slice(0, 60));
    r = await call(`/members/${id}`, { token: st });
    check('detail has payments + account', r.d.payments?.length === 1 && r.d.account?.status === 'approved');
    r = await call('/members?limit=5', { token: st });
    check('list includes account/fee', Array.isArray(r.d.members) && 'account' in r.d.members[0]);
    r = await call('/member/me', { token: mtoken });
    check('profile shows payment history', r.d.membership?.payments?.length === 1 && r.d.membership?.paidTotal === 450 && r.d.status === 'approved', `${r.d.membership?.paidTotal}`);
    r = await call(`/members/${id}/account`, { method: 'POST', token: st });
    check('create account refuses duplicate', r.s === 409, r.d.error);
    // member edits the whole application
    r = await call('/member/me/application', { method: 'PUT', token: mtoken, body: { ...form, nickname: 'แก้แล้ว', workProvince: 'ปัตตานี', maritalStatus: 'แต่งงานแล้ว', childrenBoys: 1, childrenGirls: 0, emailOptOut: true } });
    check('member edits application', r.s === 200 && r.d.membership?.form?.nickname === 'แก้แล้ว' && r.d.province === 'ปัตตานี' && r.d.emailOptOut === true, r.d.error || '');
    // due notice: the staff payment above covers Nov 2026 → make this month unpaid by checking the flag logic directly
    const thisMonth = new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 7);
    r = await call('/member/me', { token: mtoken });
    const coveredNow = r.d.membership?.dueNow === false;
    check('due flag follows payments', typeof r.d.membership?.dueNow === 'boolean' && r.d.membership?.thisMonth === thisMonth, `dueNow=${r.d.membership?.dueNow} next=${r.d.membership?.nextDue}`);
    // remove the staff payment so this month is due, then pay with a slip
    const staffPay = (await call(`/members/${id}`, { token: st })).d.payments[0];
    await call(`/members/${id}/payments/${staffPay.id}`, { method: 'DELETE', token: st });
    r = await call('/member/me', { token: mtoken });
    check('red notice when this month unpaid', r.d.membership?.dueNow === true, String(coveredNow));
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
    const up = async (buf: Buffer, type: string) => {
      const fd = new FormData(); fd.append('slip', new Blob([buf], { type }), 'slip.png'); fd.append('amount', '150'); fd.append('months', '1');
      const res = await fetch(API + '/member/me/payments', { method: 'POST', headers: { Authorization: `Bearer ${mtoken}` }, body: fd });
      return { s: res.status, d: await res.json().catch(() => ({})) };
    };
    r = await up(Buffer.alloc(1100 * 1024, 1), 'image/jpeg');
    check('slip over 1 MB refused', r.s === 400, r.d.error);
    r = await up(Buffer.from('not an image'), 'application/pdf');
    check('non-image slip refused', r.s === 400, r.d.error);
    r = await up(png, 'image/png');
    check('member uploads slip', r.s === 201 && r.d.membership?.pendingCount === 1 && r.d.membership?.dueNow === false, `${r.s} ${r.d.error || ''}`);
    r = await call(`/members/stats`, { token: st });
    check('stats count pending slips', r.d.pendingSlips >= 1, String(r.d.pendingSlips));
    r = await call(`/members?slips=pending`, { token: st });
    check('filter members with pending slips', r.d.members?.some((m: any) => m.id === id));
    const slipPay = (await call(`/members/${id}`, { token: st })).d.payments.find((x: any) => x.status === 'pending');
    r = await call(`/members/${id}/payments/${slipPay.id}/slip`, { token: st });
    check('staff opens slip (signed link)', r.s === 200 && /^https?:/.test(r.d.url || ''), r.s + '');
    r = await call(`/member/me`, { token: mtoken });
    check('slip path never sent to member', !JSON.stringify(r.d).includes('member-slips/'));
    r = await call(`/members/${id}/payments/${slipPay.id}/review`, { token: st, body: { action: 'reject' } });
    check('reject needs a reason', r.s === 400);
    r = await call(`/members/${id}/payments/${slipPay.id}/review`, { token: st, body: { action: 'confirm' } });
    check('staff confirms slip', r.s === 200 && r.d.status === 'confirmed');
    r = await call('/member/me', { token: mtoken });
    check('confirmed payment counted', r.d.membership?.paidTotal === 150 && r.d.membership?.pendingCount === 0 && r.d.membership?.dueNow === false, String(r.d.membership?.paidTotal));
    r = await call(`/members/${id}`, { method: 'DELETE', token: st });
    check('delete member removes login', r.s === 204 && !(await prisma.siteMember.findUnique({ where: { email: EMAIL } })));
  } finally {
    await prisma.user.deleteMany({ where: { username: 'tmp_e2e_staff' } });
    await prisma.siteMember.deleteMany({ where: { email: EMAIL } });
    await prisma.member.deleteMany({ where: { email: EMAIL } });
    await prisma.$disconnect();
  }
})().catch(e => { console.error('ERROR', e.message); process.exitCode = 1; });
