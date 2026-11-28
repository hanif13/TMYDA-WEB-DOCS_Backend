// ============================================================
// ใบสมัครสมาชิก (ทะเบียน Member) — shared by the website register form (เว็บ 1)
// and the member's own updates. Fields follow the original form on เว็บ 2.
// ============================================================

/** ข้อบังคับ ข้อ 2 — ค่าบำรุงขั้นต่ำต่อเดือน */
export const FEE_MIN: Record<string, number> = { student: 30, working: 100 };
export const MEMBER_TYPES = ['student', 'working'] as const;
export const memberTypeLabel = (t: string | null | undefined) => (t === 'student' ? 'วัยนักเรียน/นักศึกษา' : t === 'working' ? 'วัยทำงาน' : '-');

const s = (v: unknown, max = 300) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const int = (v: unknown) => {
    const n = typeof v === 'number' ? v : parseInt(String(v ?? ''), 10);
    return Number.isFinite(n) ? n : null;
};

export type MemberData = {
    fullName: string; nickname: string | null; birthDate: Date | null; age: number | null; bloodType: string | null;
    address: string | null; phoneNumber: string; email: string | null; facebook: string | null; lineId: string | null; emergencyContact: string | null;
    education: string | null; institution: string | null; fieldOfStudy: string | null;
    occupation: string | null; workplace: string | null; workProvince: string | null; maritalStatus: string | null;
    childrenBoys: number | null; childrenGirls: number | null; childrenAges: string | null;
    knowFrom: string | null; activities: unknown; skills: string | null; interests: string | null;
    memberType: string; monthlyFee: number;
};

/** Same shape as the original form: { key: true | { selected: true, detail } } for the ticked activities. */
function cleanActivities(v: unknown) {
    if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
    const out: Record<string, unknown> = {};
    for (const [k, val] of Object.entries(v as Record<string, unknown>).slice(0, 20)) {
        if (!/^[a-z]{2,20}$/.test(k)) continue;
        const detail = typeof val === 'object' && val ? s((val as any).detail, 200) : '';
        if (val) out[k] = detail ? { selected: true, detail } : true;
    }
    return Object.keys(out).length ? out : null;
}

/** Validate the fee pledge on its own (profile page). */
export function validateFee(memberType: unknown, monthlyFee: unknown): { error: string } | { memberType: string; monthlyFee: number } {
    const type = s(memberType);
    if (!MEMBER_TYPES.includes(type as any)) return { error: 'กรุณาเลือกประเภทสมาชิก (วัยนักเรียน/นักศึกษา หรือ วัยทำงาน)' };
    const fee = int(monthlyFee);
    if (fee === null) return { error: 'กรุณาระบุค่าบำรุงที่สะดวกจ่ายต่อเดือน' };
    if (fee < FEE_MIN[type]) return { error: `ค่าบำรุงขั้นต่ำสำหรับ${memberTypeLabel(type)} คือ ${FEE_MIN[type]} บาท/เดือน` };
    if (fee > 100000) return { error: 'จำนวนเงินไม่ถูกต้อง' };
    return { memberType: type, monthlyFee: fee };
}

/** The full application (same required fields as the original form) + fee pledge. */
export function validateMemberForm(b: any, email: string, opts: { fee?: boolean } = {}): { error: string } | { data: MemberData } {
    const needFee = opts.fee !== false;
    const req: [string, string][] = [
        ['fullName', 'ชื่อ-สกุล'], ['nickname', 'ชื่อเล่น'], ['bloodType', 'กรุ๊ปเลือด'], ['address', 'ที่อยู่ตามทะเบียนบ้าน'],
        ['phoneNumber', 'เบอร์โทรติดต่อ'], ['facebook', 'Facebook'], ['lineId', 'ID Line'], ['emergencyContact', 'ข้อมูลคนที่ติดต่อได้ยามฉุกเฉิน'],
        ['education', 'การศึกษาสูงสุด'], ['institution', 'ชื่อสถานศึกษา/สถาบัน'], ['fieldOfStudy', 'สายการเรียน/คณะ/สาขาวิชา'],
        ['occupation', 'อาชีพปัจจุบัน'], ['workplace', 'ชื่อสถานประกอบการ/สถานศึกษา'], ['workProvince', 'จังหวัดที่ทำงาน/ศึกษา'],
        ['maritalStatus', 'สถานภาพ'], ['knowFrom', 'รู้จักกลุ่มองค์กรจากไหน'], ['skills', 'ทักษะหรือความสามารถพิเศษ'], ['interests', 'ความสนใจพิเศษ'],
    ];
    for (const [k, label] of req) if (!s(b?.[k])) return { error: `กรุณากรอก${label}` };
    const phone = s(b.phoneNumber, 30).replace(/[\s-]/g, '');
    if (!/^0\d{8,9}$/.test(phone)) return { error: 'เบอร์โทรศัพท์ไม่ถูกต้อง (ตัวเลข 9–10 หลัก ขึ้นต้นด้วย 0)' };
    const birthRaw = s(b.birthDate, 10);
    const birthDate = /^\d{4}-\d{2}-\d{2}$/.test(birthRaw) ? new Date(`${birthRaw}T00:00:00Z`) : null;
    if (!birthDate) return { error: 'กรุณากรอกวันเกิด' };
    const married = s(b.maritalStatus) !== 'โสด';
    if (married && (int(b.childrenBoys) === null || int(b.childrenGirls) === null)) return { error: 'กรุณากรอกจำนวนลูกชายและลูกหญิง (ใส่ 0 ถ้าไม่มี)' };
    const fee = needFee ? validateFee(b.memberType, b.monthlyFee) : { memberType: '', monthlyFee: 0 };
    if ('error' in fee) return fee;
    const now = new Date();
    let age = now.getFullYear() - birthDate.getUTCFullYear();
    if (now.getMonth() < birthDate.getUTCMonth() || (now.getMonth() === birthDate.getUTCMonth() && now.getDate() < birthDate.getUTCDate())) age--;
    if (age < 0 || age > 120) return { error: 'วันเกิดไม่ถูกต้อง' };
    const opt = (k: string, max = 300) => s(b?.[k], max) || null;
    return {
        data: {
            fullName: s(b.fullName, 120), nickname: opt('nickname', 60), birthDate, age, bloodType: opt('bloodType', 20),
            address: opt('address', 500), phoneNumber: phone, email, facebook: opt('facebook', 120), lineId: opt('lineId', 80),
            emergencyContact: opt('emergencyContact', 300),
            education: opt('education', 80), institution: opt('institution', 200), fieldOfStudy: opt('fieldOfStudy', 200),
            occupation: opt('occupation', 120), workplace: opt('workplace', 200), workProvince: opt('workProvince', 80), maritalStatus: opt('maritalStatus', 40),
            childrenBoys: married ? int(b.childrenBoys) : null, childrenGirls: married ? int(b.childrenGirls) : null, childrenAges: married ? opt('childrenAges', 200) : null,
            knowFrom: opt('knowFrom', 300), activities: cleanActivities(b.activities),
            skills: opt('skills', 1000), interests: opt('interests', 1000),
            memberType: fee.memberType, monthlyFee: fee.monthlyFee,
        },
    };
}

/** Bangkok calendar month of a date as "YYYY-MM". */
const ym = (d: Date) => new Date(d.getTime() + 7 * 3600_000).toISOString().slice(0, 7);
const addMonths = (key: string, n: number) => {
    const [y, m] = key.split('-').map(Number);
    const t = y * 12 + (m - 1) + n;
    return `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, '0')}`;
};
/** Months a payment covers: from periodStart (or the month it was paid) for `months` months. */
export function coveredMonths(p: { periodStart: Date | null; paidAt: Date; months: number }) {
    const start = ym(p.periodStart ?? p.paidAt);
    return Array.from({ length: Math.max(1, p.months) }, (_, i) => addMonths(start, i));
}
/** First month not yet covered by a confirmed or pending payment, from this month. */
export function nextUnpaidMonth(payments: any[]) {
    const covered = new Set(payments.filter(p => p.status !== 'rejected').flatMap(coveredMonths));
    let k = ym(new Date());
    while (covered.has(k)) k = addMonths(k, 1);
    return k;
}

export type FeeLockRules = { feeLockEnabled?: boolean; feeGraceDays?: number | null; feeEnforceFrom?: string };

/** Start of a Bangkok calendar month ("YYYY-MM") as an instant. */
const monthStart = (key: string) => new Date(`${key}-01T00:00:00+07:00`);

/**
 * Member-only content locks when this month's fee has no payment (a slip waiting for review counts)
 * `feeGraceDays` days after the latest of: the start of the month, the day the member was approved,
 * and the day the rule took effect (`feeEnforceFrom`). A rejected slip does not count.
 */
export function feeLock(member: any, approvedAt: Date | null, rules: FeeLockRules, now = new Date()) {
    const thisMonth = ym(now);
    const grace = rules.feeGraceDays && rules.feeGraceDays > 0 ? rules.feeGraceDays : 7;
    const covered = !!member && nextUnpaidMonth(member.payments ?? []) !== thisMonth;
    const starts = [monthStart(thisMonth).getTime()];
    if (approvedAt) starts.push(new Date(approvedAt).getTime());
    if (/^\d{4}-\d{2}-\d{2}$/.test(rules.feeEnforceFrom ?? '')) starts.push(new Date(`${rules.feeEnforceFrom}T00:00:00+07:00`).getTime());
    const dueBy = new Date(Math.max(...starts) + grace * 86_400_000);
    const locked = rules.feeLockEnabled !== false && !covered && now > dueBy;
    return { feeLocked: locked, feeDueBy: covered ? null : dueBy.toISOString(), feeGraceDays: grace };
}

/** Membership summary for the member's own profile (fee pledge + payment history). */
export function membershipView(member: any) {
    if (!member) return null;
    const raw = member.payments ?? [];
    const payments = raw.map((p: any) => ({
        id: p.id, amount: p.amount, months: p.months, periodStart: p.periodStart, paidAt: p.paidAt, method: p.method, note: p.note,
        status: p.status ?? 'confirmed', hasSlip: !!p.slipPath, rejectReason: p.status === 'rejected' ? p.rejectReason : null,
    }));
    const confirmed = payments.filter((p: any) => p.status === 'confirmed');
    const thisMonth = ym(new Date());
    const nextDue = nextUnpaidMonth(raw);
    const year = new Date().getFullYear();
    return {
        fullName: member.fullName, nickname: member.nickname, phoneNumber: member.phoneNumber, workProvince: member.workProvince,
        status: member.status, joinedAt: member.createdAt,
        memberType: member.memberType, memberTypeLabel: memberTypeLabel(member.memberType),
        monthlyFee: member.monthlyFee, minFee: member.memberType ? FEE_MIN[member.memberType] : null,
        paidThisYear: confirmed.filter((p: any) => new Date(p.paidAt).getFullYear() === year).reduce((n: number, p: any) => n + p.amount, 0),
        paidTotal: confirmed.reduce((n: number, p: any) => n + p.amount, 0),
        /** this month has no payment yet (confirmed or waiting for review) → show the red notice */
        dueNow: member.status === 'อนุมัติ' && nextDue === thisMonth,
        thisMonth, nextDue,
        pendingCount: payments.filter((p: any) => p.status === 'pending').length,
        payments,
        /** the application as filled in (for re-submitting after a rejection) */
        form: {
            email: member.email ?? '', fullName: member.fullName, nickname: member.nickname ?? '', birthDate: member.birthDate ? new Date(member.birthDate).toISOString().slice(0, 10) : '',
            bloodType: member.bloodType ?? '', address: member.address ?? '', phoneNumber: member.phoneNumber ?? '', facebook: member.facebook ?? '', lineId: member.lineId ?? '',
            emergencyContact: member.emergencyContact ?? '', education: member.education ?? '', institution: member.institution ?? '', fieldOfStudy: member.fieldOfStudy ?? '',
            occupation: member.occupation ?? '', workplace: member.workplace ?? '', workProvince: member.workProvince ?? '', maritalStatus: member.maritalStatus ?? '',
            childrenBoys: member.childrenBoys ?? '', childrenGirls: member.childrenGirls ?? '', childrenAges: member.childrenAges ?? '',
            knowFrom: member.knowFrom ?? '', skills: member.skills ?? '', interests: member.interests ?? '', activities: member.activities ?? null,
            memberType: member.memberType ?? '', monthlyFee: member.monthlyFee ?? '',
        },
    };
}
