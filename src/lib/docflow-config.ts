// ============================================================
// Who approves and signs documents — set per working year by SUPER_ADMIN in web 2
// (ระบบ → ตั้งค่าการอนุมัติเอกสาร). Positions come from that year's structure
// (unit → sub-unit/position, see lib/structure.ts), so each year can differ.
//
// Stored per year in SiteSetting "docflowConfig:<year>" (not a public website key, never served
// by the public API). A year with nothing saved uses DEFAULTS = the original permission-based flow.
//
//  • chain types (projects, budgets): ordered steps; each step is approved by
//      - unit_head  : the head of the requester's unit (positions picked in unitHeads; if none are
//                     picked for that unit, anyone there holding "approve.unit_head")
//      - positions  : anyone placed in one of the chosen positions that year
//      - role       : anyone holding the role's permission (the original way)
//      - person     : one named account picked by the super admin; their name is printed in the
//                     step's box from the start and only they can act on it (ApprovalStep.assigneeId)
//    Step "transfer" (finance sends the money and attaches the slip) is always last.
//  • signer types (letters, announcements, orders): the requester picks one signer; with
//    signerPositions set, only people in those positions are offered (otherwise holders of
//    "documents.sign").
//  • direct types (project reports): issued by document staff.
// Steps are created when a request is submitted; who may act is checked when a step is acted on.
// ============================================================
import { prisma } from './prisma';
import { DOC_TYPES } from './pdf/templates';

export const STEP_ROLES = ['unit_head', 'secretary', 'finance', 'office_director', 'director', 'transfer'] as const;
export type StepRole = (typeof STEP_ROLES)[number];

/** Permission behind each original role. */
export const ROLE_PERMISSION: Record<string, string> = {
    signer: 'documents.sign',
    unit_head: 'approve.unit_head',
    secretary: 'approve.secretary',
    finance: 'approve.finance',
    office_director: 'approve.office_director',
    director: 'approve.director',
    transfer: 'approve.finance',
};

export const ROLE_LABEL: Record<StepRole, string> = {
    unit_head: 'หัวหน้าหน่วยงานของผู้ขอ',
    secretary: 'ผู้มีสิทธิ์ "อนุมัติขั้นเลขาสำนักอำนวยการ"',
    finance: 'ผู้มีสิทธิ์ "อนุมัติขั้นการเงิน"',
    office_director: 'ผู้มีสิทธิ์ "อนุมัติขั้น ผอ.สำนักอำนวยการ"',
    director: 'ผู้มีสิทธิ์ "อนุมัติขั้น ผอ.กลุ่มฟิตยะตุลฮัก"',
    transfer: 'ผู้มีสิทธิ์ "อนุมัติขั้นการเงิน" (โอนเงิน)',
};

/** Default heading of each signature box on the PDF. */
export const DEFAULT_TITLE: Record<StepRole, string> = {
    unit_head: 'หัวหน้าหน่วยงาน (ผู้เห็นชอบ)',
    secretary: 'เลขาสำนักอำนวยการ (ผู้ตรวจ)',
    finance: 'การเงินสำนักอำนวยการ (ผู้ตรวจสอบ)',
    office_director: 'ผู้อำนวยการสำนักอำนวยการ (ผู้เสนอ)',
    director: 'ผู้อำนวยการกลุ่มฟิตยะตุลฮัก (ผู้อนุมัติ)',
    transfer: 'โอนเงินและแนบสลิป',
};

export type PositionRef = { unit: string; position: string };
export type StepConf = {
    key: string;                 // stored on ApprovalStep.role: 'unit_head', 'transfer', an original role, or 'p_…'
    title: string;               // box heading on the PDF / name in the inbox
    by: 'unit_head' | 'positions' | 'role' | 'person';
    role?: StepRole;             // by = role
    positions: PositionRef[];    // by = positions
    userId?: string;             // by = person
};
export type TypeConf = { mode: 'chain' | 'signer' | 'direct'; steps: StepConf[]; signerPositions: PositionRef[] };
export type YearFlow = { types: Record<string, TypeConf>; unitHeads: Record<string, string[]>; saved: boolean };

const roleStep = (role: StepRole): StepConf => ({ key: role, title: DEFAULT_TITLE[role], by: role === 'unit_head' ? 'unit_head' : 'role', role, positions: [] });
const chain = (...roles: StepRole[]): TypeConf => ({ mode: 'chain', steps: roles.map(roleStep), signerPositions: [] });
const signer = (): TypeConf => ({ mode: 'signer', steps: [], signerPositions: [] });

export const DEFAULT_TYPES: Record<string, TypeConf> = {
    project_doc: chain('unit_head', 'secretary', 'office_director', 'director'),
    small_project: chain('unit_head', 'secretary', 'office_director', 'director'),
    budget_claim: chain('unit_head', 'secretary', 'office_director', 'director', 'transfer'),
    budget_report: chain('unit_head', 'secretary', 'finance', 'office_director', 'director'),
    final_report: { mode: 'direct', steps: [], signerPositions: [] },
    announcement: signer(), appointment: signer(), invite_committee: signer(), cert_conduct: signer(), invite_external: signer(),
    invite_speaker: signer(), permission_parent: signer(), permission_school: signer(), request_support: signer(),
};

const text = (v: unknown, max = 200) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
function positions(v: unknown): PositionRef[] {
    if (!Array.isArray(v)) return [];
    const out: PositionRef[] = [];
    for (const p of v.slice(0, 100)) {
        const unit = text((p as any)?.unit), position = text((p as any)?.position);
        if (unit && position && !out.some(o => o.unit === unit && o.position === position)) out.push({ unit, position });
    }
    return out;
}

function cleanType(type: string, input: any): { conf: TypeConf } | { error: string } {
    const base = DEFAULT_TYPES[type];
    const name = DOC_TYPES[type] ?? type;
    if (base.mode === 'direct') return { conf: base };
    if (base.mode === 'signer') return { conf: { ...base, signerPositions: positions(input?.signerPositions) } };
    const steps: StepConf[] = [];
    for (const s of (Array.isArray(input?.steps) ? input.steps : []).slice(0, 10)) {
        const by = s?.by === 'unit_head' || s?.by === 'positions' || s?.by === 'role' || s?.by === 'person' ? s.by : null;
        if (!by) return { error: `${name}: ผู้อนุมัติของขั้นไม่ถูกต้อง` };
        const isTransfer = s?.key === 'transfer';
        let key: string;
        let role: StepRole | undefined;
        if (by === 'role') {
            role = (isTransfer ? 'transfer' : s?.role) as StepRole;
            if (!STEP_ROLES.includes(role) || role === 'unit_head') return { error: `${name}: สิทธิ์ของขั้นไม่ถูกต้อง` };
            key = role;
        } else if (by === 'unit_head') key = 'unit_head';
        else key = isTransfer ? 'transfer' : /^p_[a-z0-9]{4,20}$/.test(String(s?.key)) ? String(s.key) : `p_${Math.random().toString(36).slice(2, 10)}`;
        if (steps.some(x => x.key === key)) return { error: `${name}: มีขั้นซ้ำกัน (${key === 'unit_head' ? 'หัวหน้าหน่วยงาน' : DEFAULT_TITLE[key as StepRole] ?? key})` };
        const pos = by === 'positions' ? positions(s?.positions) : [];
        if (by === 'positions' && !pos.length) return { error: `${name}: เลือกตำแหน่งผู้อนุมัติของขั้นที่ ${steps.length + 1}` };
        const userId = by === 'person' ? text(s?.userId, 64) : '';
        if (by === 'person' && !userId) return { error: `${name}: เลือกผู้อนุมัติ (บุคคล) ของขั้นที่ ${steps.length + 1}` };
        steps.push({ key, by, role, positions: pos, ...(userId ? { userId } : {}), title: text(s?.title, 120) || (role ? DEFAULT_TITLE[role] : '') || (key === 'unit_head' ? DEFAULT_TITLE.unit_head : key === 'transfer' ? DEFAULT_TITLE.transfer : 'ผู้อนุมัติ') });
    }
    if (!steps.some(s => s.key !== 'transfer')) return { error: `${name}: ต้องมีขั้นอนุมัติอย่างน้อย 1 ขั้น` };
    const t = steps.findIndex(s => s.key === 'transfer');
    if (t !== -1 && t !== steps.length - 1) return { error: `${name}: ขั้นโอนเงินและแนบสลิปต้องอยู่ขั้นสุดท้าย` };
    return { conf: { ...base, steps } };
}

function cleanHeads(v: unknown): Record<string, string[]> {
    const out: Record<string, string[]> = {};
    if (v && typeof v === 'object') for (const [unit, list] of Object.entries(v as Record<string, unknown>).slice(0, 50)) {
        const names = Array.isArray(list) ? [...new Set(list.map(x => text(x)).filter(Boolean))].slice(0, 30) : [];
        if (text(unit) && names.length) out[text(unit)] = names;
    }
    return out;
}

const keyOf = (year: number) => `docflowConfig:${year}`;
const cache = new Map<number, { at: number; value: YearFlow }>();

/** Settings of a year (DEFAULTS when nothing was saved for it). */
export async function getYearFlow(year: number): Promise<YearFlow> {
    const hit = cache.get(year);
    if (hit && Date.now() - hit.at < 15_000) return hit.value;
    const row = await prisma.siteSetting.findUnique({ where: { key: keyOf(year) } });
    const stored = (row?.value ?? null) as any;
    const types: Record<string, TypeConf> = {};
    for (const type of Object.keys(DEFAULT_TYPES)) {
        const r = stored?.types?.[type] ? cleanType(type, stored.types[type]) : null;
        types[type] = r && 'conf' in r ? r.conf : DEFAULT_TYPES[type];
    }
    const value: YearFlow = { types, unitHeads: cleanHeads(stored?.unitHeads), saved: !!row };
    cache.set(year, { at: Date.now(), value });
    return value;
}

/** Save a year's settings (all types validated first; nothing saved on an error). */
export async function saveYearFlow(year: number, input: any): Promise<{ value: YearFlow } | { error: string }> {
    const types: Record<string, TypeConf> = {};
    for (const type of Object.keys(DEFAULT_TYPES)) {
        const r = input?.types?.[type] ? cleanType(type, input.types[type]) : { conf: DEFAULT_TYPES[type] };
        if ('error' in r) return r;
        types[type] = r.conf;
    }
    // a person step must name an existing account that works in that year
    const picked = [...new Set(Object.values(types).flatMap(t => t.steps.filter(x => x.by === 'person').map(x => x.userId!)))];
    if (picked.length) {
        // working in the year with edit access (view-only cannot approve), or a super admin
        const [rows, supers] = await Promise.all([
            prisma.userYear.findMany({ where: { thaiYear: year, userId: { in: picked }, access: { not: 'view' } }, select: { userId: true } }),
            prisma.user.findMany({ where: { id: { in: picked }, role: 'SUPER_ADMIN' }, select: { id: true } }),
        ]);
        const missing = picked.filter(id => !rows.some(o => o.userId === id) && !supers.some(u => u.id === id));
        if (missing.length) return { error: 'ผู้อนุมัติบางคนที่เลือกไม่มีในระบบ ไม่ได้อยู่ในปีการทำงานนี้ หรือมีสิทธิ์แค่ดูอย่างเดียว' };
    }
    const value = { types, unitHeads: cleanHeads(input?.unitHeads) };
    await prisma.siteSetting.upsert({ where: { key: keyOf(year) }, create: { key: keyOf(year), value: value as any }, update: { value: value as any } });
    cache.delete(year);
    return { value: { ...value, saved: true } };
}

/** Back to the original flow for a year. */
export async function resetYearFlow(year: number) {
    await prisma.siteSetting.deleteMany({ where: { key: keyOf(year) } });
    cache.delete(year);
}

export async function chainSteps(type: string, year: number): Promise<StepConf[] | null> {
    const c = (await getYearFlow(year)).types[type];
    return c?.mode === 'chain' ? c.steps : null;
}

/** A person's unit and position in a year (null = not placed that year, or view-only). */
export async function placementInYear(userId: string, year: number) {
    const m = await prisma.userYear.findUnique({
        where: { userId_thaiYear: { userId, thaiYear: year } },
        select: { access: true, subDepartment: true, permissions: true, department: { select: { name: true } } },
    });
    if (!m || m.access === 'view') return null;
    return { unit: m.department?.name ?? null, position: m.subDepartment ?? null, permissions: m.permissions };
}

const inPositions = (list: PositionRef[], unit: string | null | undefined, position: string | null | undefined) =>
    !!unit && !!position && list.some(p => p.unit === unit && p.position === position);

/**
 * May this user act on step `key` of a request (type, year, requester's unit)?
 * `sameDept` matches "unit (sub-unit)" request departments to a unit name.
 */
export async function mayActOnStep(
    user: { userId: string; isSuper: boolean; permissions: string[] },
    request: { type: string; year: number; department: string },
    key: string,
    sameDept: (requestDept: string, unit: string) => boolean,
) {
    const flow = await getYearFlow(request.year);
    const step = flow.types[request.type]?.steps.find(s => s.key === key);
    const me = await placementInYear(user.userId, request.year);
    // explicit permission, even for admins (a super admin's own permission list)
    const has = (perm: string) => (user.isSuper ? user.permissions : me?.permissions ?? []).some(p => p === perm || p === 'all');
    // a step the settings no longer have: the original role rule, or the super admin
    if (!step) return STEP_ROLES.includes(key as StepRole) ? has(ROLE_PERMISSION[key]) && (key !== 'unit_head' || (!!me?.unit && sameDept(request.department, me.unit))) : user.isSuper;
    if (step.by === 'person') return user.userId === step.userId;
    if (step.by === 'positions') return inPositions(step.positions, me?.unit, me?.position);
    if (step.by === 'role') return has(ROLE_PERMISSION[step.role ?? key]);
    // unit head of the requester's unit
    if (!me?.unit || !sameDept(request.department, me.unit)) return false;
    const heads = flow.unitHeads[me.unit];
    return heads?.length ? !!me.position && heads.includes(me.position) : has(ROLE_PERMISSION.unit_head);
}

/** May this user be chosen as the signer of a type in a year? */
export async function maySign(userId: string, type: string, year: number) {
    const conf = (await getYearFlow(year)).types[type];
    if (conf?.signerPositions.length) {
        const me = await placementInYear(userId, year);
        return inPositions(conf.signerPositions, me?.unit, me?.position);
    }
    const me = await placementInYear(userId, year);
    return !!me?.permissions.some(p => p === 'documents.sign' || p === 'all');
}

/** Box heading of a step key (current settings, else the original titles). */
export async function stepTitle(type: string, year: number, key: string) {
    const step = (await getYearFlow(year)).types[type]?.steps.find(s => s.key === key);
    return step?.title ?? DEFAULT_TITLE[key as StepRole] ?? (key === 'signer' ? 'ผู้ลงนาม' : key);
}
