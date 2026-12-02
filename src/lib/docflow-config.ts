// ============================================================
// Approval set-up per document type, editable by SUPER_ADMIN in web 2 (ตั้งค่าการอนุมัติเอกสาร).
// Stored as one JSON value in SiteSetting "docflowConfig" (not one of the public website keys,
// so it is never served by the public API). Anything not stored falls back to DEFAULTS below.
//
//  • chain types (projects, budgets): ordered approval steps. Each step is one approval role
//    (acted on by holders of that role's permission), the heading of its box on the PDF, and
//    optionally the units whose people may act on it (empty = any unit). หัวหน้าหน่วย is always
//    the head of the requester's own unit.
//  • signer types (letters, announcements, orders): one named signer; optionally limited to the
//    signers of some units.
//  • direct types (project reports): issued by document staff; nothing to set.
// Steps are created when a request is submitted, so a change applies to requests submitted
// afterwards; unit limits apply whenever a step is acted on.
// ============================================================
import { prisma } from './prisma';
import { DOC_TYPES } from './pdf/templates';

export const STEP_ROLES = ['unit_head', 'secretary', 'finance', 'office_director', 'director', 'transfer'] as const;
export type StepRole = (typeof STEP_ROLES)[number];

/** What each role means in the settings page. */
export const ROLE_LABEL: Record<StepRole, string> = {
    unit_head: 'หัวหน้าหน่วยงานของผู้ขอ',
    secretary: 'เลขาสำนักอำนวยการ',
    finance: 'การเงินสำนักอำนวยการ',
    office_director: 'ผู้อำนวยการสำนักอำนวยการ',
    director: 'ผู้อำนวยการกลุ่มฟิตยะตุลฮัก',
    transfer: 'โอนเงินและแนบสลิป (การเงิน)',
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

export type StepConf = { role: StepRole; title: string; departments: string[] };
export type TypeConf = { mode: 'chain' | 'signer' | 'direct'; steps: StepConf[]; signerDepartments: string[] };
export type FlowConfig = Record<string, TypeConf>;

const chain = (...roles: StepRole[]): TypeConf => ({ mode: 'chain', steps: roles.map(role => ({ role, title: DEFAULT_TITLE[role], departments: [] })), signerDepartments: [] });
const signer: TypeConf = { mode: 'signer', steps: [], signerDepartments: [] };

export const DEFAULTS: FlowConfig = {
    project_doc: chain('unit_head', 'secretary', 'office_director', 'director'),
    small_project: chain('unit_head', 'secretary', 'office_director', 'director'),
    budget_claim: chain('unit_head', 'secretary', 'office_director', 'director', 'transfer'),
    budget_report: chain('unit_head', 'secretary', 'finance', 'office_director', 'director'),
    final_report: { mode: 'direct', steps: [], signerDepartments: [] },
    announcement: signer, appointment: signer, invite_committee: signer, cert_conduct: signer, invite_external: signer,
    invite_speaker: signer, permission_parent: signer, permission_school: signer, request_support: signer,
};

const strList = (v: unknown, max = 40) =>
    Array.isArray(v) ? Array.from(new Set(v.filter((x): x is string => typeof x === 'string').map(x => x.trim()).filter(Boolean))).slice(0, max) : [];

/**
 * Validate one type against its default. The mode never changes (the document templates depend on it).
 * Returns the cleaned value or an error in Thai.
 */
function cleanType(type: string, input: any): { conf: TypeConf } | { error: string } {
    const base = DEFAULTS[type];
    const name = DOC_TYPES[type] ?? type;
    if (base.mode === 'direct') return { conf: base };
    if (base.mode === 'signer') return { conf: { ...base, signerDepartments: strList(input?.signerDepartments) } };
    const raw = Array.isArray(input?.steps) ? input.steps : [];
    const steps: StepConf[] = [];
    for (const s of raw.slice(0, 10)) {
        const role = String(s?.role ?? '') as StepRole;
        if (!STEP_ROLES.includes(role)) return { error: `${name}: ขั้นอนุมัติไม่ถูกต้อง` };
        if (steps.some(x => x.role === role)) return { error: `${name}: "${ROLE_LABEL[role]}" ใส่ได้ครั้งเดียว` };
        steps.push({ role, title: String(s?.title ?? '').trim().slice(0, 120) || DEFAULT_TITLE[role], departments: role === 'unit_head' ? [] : strList(s?.departments) });
    }
    if (!steps.some(s => s.role !== 'transfer')) return { error: `${name}: ต้องมีขั้นอนุมัติอย่างน้อย 1 ขั้น` };
    const t = steps.findIndex(s => s.role === 'transfer');
    if (t !== -1 && t !== steps.length - 1) return { error: `${name}: ขั้น "โอนเงินและแนบสลิป" ต้องอยู่ขั้นสุดท้าย` };
    return { conf: { ...base, steps } };
}

let cache: { at: number; value: FlowConfig } | null = null;

/** Stored settings merged over the defaults (cached briefly). */
export async function getFlowConfig(): Promise<FlowConfig> {
    if (cache && Date.now() - cache.at < 15_000) return cache.value;
    const row = await prisma.siteSetting.findUnique({ where: { key: 'docflowConfig' } });
    const stored = (row?.value ?? {}) as Record<string, unknown>;
    const value: FlowConfig = {};
    for (const type of Object.keys(DEFAULTS)) {
        const r = stored[type] ? cleanType(type, stored[type]) : null;
        value[type] = r && 'conf' in r ? r.conf : DEFAULTS[type];
    }
    cache = { at: Date.now(), value };
    return value;
}

/** Save the whole set-up (every type is validated first; nothing is saved on an error). */
export async function saveFlowConfig(input: unknown): Promise<{ value: FlowConfig } | { error: string }> {
    const src = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
    const value: FlowConfig = {};
    for (const type of Object.keys(DEFAULTS)) {
        const r = src[type] ? cleanType(type, src[type]) : { conf: DEFAULTS[type] };
        if ('error' in r) return r;
        value[type] = r.conf;
    }
    await prisma.siteSetting.upsert({ where: { key: 'docflowConfig' }, create: { key: 'docflowConfig', value: value as any }, update: { value: value as any } });
    cache = { at: Date.now(), value };
    return { value };
}

/** Approval steps of a type (null when the type is not an approval chain). */
export async function chainSteps(type: string): Promise<StepConf[] | null> {
    const c = (await getFlowConfig())[type];
    return c?.mode === 'chain' ? c.steps : null;
}

/** May someone of this unit act on this role for this type? (no limit set = yes) */
export async function unitMayAct(type: string, role: string, userDept: string | null | undefined, sameDept: (a: string, b: string) => boolean) {
    const c = (await getFlowConfig())[type];
    const limit = role === 'signer' ? c?.signerDepartments ?? [] : c?.steps.find(s => s.role === role)?.departments ?? [];
    return !limit.length || (!!userDept && limit.some(d => sameDept(userDept, d)));
}
