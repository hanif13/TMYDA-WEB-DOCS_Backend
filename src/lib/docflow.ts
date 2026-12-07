// ============================================================
// Document flow: request form → PDF → signing / approval → numbered PDF filed in ทะเบียนเอกสาร.
//  • Letters, announcements, orders: one step, signed by the person named in the form.
//  • Projects and budget documents: an approval chain; each step can be done by anyone holding
//    that step's permission (หัวหน้าหน่วย only for their own department). Budget documents end
//    with finance transferring the money and attaching the slip.
//  • Project reports (รายงานผล): issued directly by document staff.
// ============================================================
import { prisma } from './prisma';
import { generateNextDocNo } from './doc-utils';
import { uploadFile } from './file-storage';
import { renderPdf } from './pdf/render';
import { buildDocument, typeId, DOC_TYPES, type Approval, type Person } from './pdf/templates';
import { thaiYearNow } from './pdf/thai';
import { personInYear } from './year-access';
import { DEFAULT_TITLE, chainSteps, stepTitle, type StepRole } from './docflow-config';

/** Types signed by one named person (the signer chosen in the form). */
export const SIGNER_FLOW = new Set([
    'announcement', 'appointment', 'invite_committee', 'cert_conduct', 'invite_external',
    'invite_speaker', 'permission_parent', 'permission_school', 'request_support',
]);

// Approval chains (order, PDF box titles, which units may approve) are set per type by the
// super admin — see lib/docflow-config.ts.

export { ROLE_PERMISSION } from './docflow-config';


export const CATEGORY_BY_TYPE: Record<string, string> = {
    project_doc: 'ประเภทเอกสารโครงการ',
    small_project: 'ประเภทเอกสารโครงการ',
    final_report: 'ประเภทเอกสารรายงานผลการดำเนินโครงการ',
    announcement: 'ประเภทเอกสารประกาศหรือคำสั่ง',
    appointment: 'ประเภทเอกสารประกาศหรือคำสั่ง',
    budget_claim: 'ประเภทเอกสารภายใน',
    budget_report: 'ประเภทเอกสารภายใน',
    invite_committee: 'ประเภทเอกสารภายใน',
    cert_conduct: 'ประเภทเอกสารภายใน',
    invite_external: 'ประเภทเอกสารภายนอก',
    invite_speaker: 'ประเภทเอกสารภายนอก',
    permission_parent: 'ประเภทเอกสารภายนอก',
    permission_school: 'ประเภทเอกสารภายนอก',
    request_support: 'ประเภทเอกสารภายนอก',
};

/** Roles of a type's approval chain, in order (null = not an approval chain). */
export const chainOf = async (type: string, year: number) => (await chainSteps(typeId(type), year))?.map(s => s.key) ?? null;

/**
 * Drop the sub-unit the form appends in brackets:
 * "สำนักกิจการสตรี สมาคมฯ (เลขานุการ)" → "สำนักกิจการสตรี สมาคมฯ",
 * "กรรมการที่ปรึกษา (ชูรอ) (กรรมการ (ดูแลหัลกาะฮฺ))" → "กรรมการที่ปรึกษา (ชูรอ)" (brackets may nest).
 * A unit whose own name ends in brackets cannot be told apart here — use sameDept / findDepartment.
 */
export function deptName(raw: string | null | undefined) {
    const s = String(raw ?? '').trim();
    if (!s.endsWith(')')) return s;
    let depth = 0;
    for (let i = s.length - 1; i >= 0; i--) {
        if (s[i] === ')') depth++;
        else if (s[i] === '(' && --depth === 0) return s.slice(0, i).trim() || s;
    }
    return s;
}

/** Does a request's department ("unit" or "unit (sub-unit)") belong to this unit? */
export function sameDept(requestDept: string | null | undefined, unit: string | null | undefined) {
    const r = String(requestDept ?? '').trim(), u = String(unit ?? '').trim();
    return !!u && (r === u || r.startsWith(`${u} (`));
}

/** The registry unit of a request: the longest unit name the request's department starts with (that year first). */
export async function findDepartment(requestDept: string, year: number) {
    const pick = (rows: { id: string; name: string }[]) => rows.filter(d => sameDept(requestDept, d.name)).sort((a, b) => b.name.length - a.name.length)[0] ?? null;
    return pick(await prisma.department.findMany({ where: { thaiYear: year }, select: { id: true, name: true } }))
        ?? pick(await prisma.department.findMany({ select: { id: true, name: true }, orderBy: { thaiYear: 'desc' } }));
}

/** Association units use the TMYDA letterhead; group units (สำนักอำนวยการ, ครอบครัว, ชูรอ) the group one. */
export function letterheadFor(dept: string, type: string) {
    if (['announcement', 'appointment'].includes(typeId(type))) return 'group' as const;
    return /สมาคม|สตรี/.test(dept) ? ('tmyda' as const) : ('group' as const);
}

export function documentTitle(fields: Record<string, any>, type: string) {
    return String(fields.subject || fields.projectName || DOC_TYPES[typeId(type)] || type).trim().slice(0, 250);
}

type RequestRow = { id: string; requestType: string; department: string; fields: any; requestedById: string | null; thaiYear?: number };

/** Writer as of the request's year (position is per working year). */
const personOf = (userId: string | null | undefined, year?: number): Promise<Person | null> => personInYear(userId, year);

/**
 * Signature boxes for a chain: the writer first (projects), then every step except "transfer".
 * A submitted request keeps the steps it was submitted with; box titles follow the current settings.
 */
async function chainParts(req: RequestRow) {
    const type = typeId(req.requestType);
    const year = req.thaiYear || thaiYearNow();
    const conf = await chainSteps(type, year);
    if (!conf) return { approvals: undefined as Approval[] | undefined, evidence: undefined as string[] | undefined, requester: undefined as Person | undefined };
    const steps = req.id === 'preview' ? [] : await prisma.approvalStep.findMany({ where: { requestId: req.id }, orderBy: { step: 'asc' } });
    const roles = steps.length ? steps.map(s => s.role) : conf.map(s => s.key);
    const titles = new Map(await Promise.all(roles.map(async r => [r, conf.find(s => s.key === r)?.title ?? await stepTitle(type, year, r)] as const)));
    const title = (role: string) => titles.get(role) ?? DEFAULT_TITLE[role as StepRole] ?? role;
    const done = (role: string) => steps.find(s => s.role === role && s.status === 'approved');
    // Steps set to a named person show that person's name and position before they sign
    // (the step keeps the person it was submitted with; a preview follows the current settings).
    const namedId = (role: string) => (steps.length ? steps.find(s => s.role === role)?.assigneeId : conf.find(s => s.key === role && s.by === 'person')?.userId) ?? null;
    const named = new Map(await Promise.all(roles.filter(r => r !== 'transfer' && !done(r) && namedId(r)).map(async r => [r, await personInYear(namedId(r), year)] as const)));
    const approvals: Approval[] = roles.filter(r => r !== 'transfer').map(role => {
        const s = done(role);
        if (s) return { role: title(role), person: { name: s.actorName ?? '', position: s.actorPosition, signatureUrl: s.signatureUrl, date: s.actedAt } };
        const p = named.get(role);
        return { role: title(role), person: p ? { name: p.name, position: p.position } : null };
    });
    const fields = req.fields ?? {};
    const profile = req.id === 'preview' ? null : await personOf(req.requestedById, req.thaiYear);
    const requester: Person = {
        name: fields.leaderName || fields.requesterName || profile?.name || '',
        position: fields.requesterSubDept || profile?.position || 'ผู้รับผิดชอบโครงการ',
        signatureUrl: profile?.signatureUrl ?? (Array.isArray(fields.signature) ? fields.signature[0] : null),
        date: steps.find(s => s.step === 1)?.createdAt ?? new Date(),
    };
    const isProject = ['project_doc', 'small_project'].includes(typeId(req.requestType));
    return {
        approvals: isProject ? [{ role: 'ผู้รับผิดชอบโครงการ', person: requester }, ...approvals] : approvals,
        evidence: steps.find(s => s.role === 'transfer' && s.status === 'approved')?.attachmentUrls,
        requester,
    };
}

/** Build + render a request. Draft = watermark and no number; signatures collected so far are shown. */
export async function renderRequest(req: RequestRow, opts: { draft: boolean; docNo?: string | null; issuedAt?: Date | null; signer?: Person | null }) {
    const { approvals, evidence, requester } = await chainParts(req);
    const built = buildDocument({
        type: req.requestType, fields: req.fields ?? {}, draft: opts.draft, docNo: opts.docNo ?? null, issuedAt: opts.issuedAt ?? null,
        signer: opts.signer ?? undefined, approvals, evidence, requester,
    });
    built.page.letterhead = letterheadFor(deptName(req.department), req.requestType);
    return renderPdf(built.html, built.page);
}

/**
 * Give the request its registry number, render the final PDF (signatures + evidence), upload it
 * and file it in ทะเบียนเอกสาร. Returns the registry document.
 */
export async function issueRequest(requestId: string, signer: Person | null) {
    const req = await prisma.documentRequest.findUnique({ where: { id: requestId } });
    if (!req) throw new Error('ไม่พบคำขอเอกสาร');
    if (req.resultDocId) {
        // a revision keeps its registry number; anything else was issued already
        if (!openRevision(req.revisions)) throw new Error('คำขอนี้ออกเอกสารไปแล้ว');
        return reissue(req.id, signer, { closeRevision: true });
    }
    const type = typeId(req.requestType);
    const year = req.thaiYear || thaiYearNow();
    const dept = await findDepartment(req.department, year);
    if (!dept) throw new Error(`ไม่พบหน่วยงาน "${deptName(req.department)}" ในทะเบียน`);
    const category = await prisma.documentCategory.findUnique({ where: { name: CATEGORY_BY_TYPE[type] ?? 'ประเภทเอกสารอื่น ๆ' } });
    if (!category) throw new Error('ไม่พบประเภทเอกสารในทะเบียน');
    const issuedAt = new Date();

    // 1) Reserve the number (same rules as the registry page)
    let doc: { id: string; docNo: string } | null = null;
    for (let attempt = 0; attempt < 3 && !doc; attempt++) {
        try {
            doc = await prisma.$transaction(async tx => {
                const docNo = await generateNextDocNo(dept.name, category.name, year, tx);
                return tx.document.create({
                    data: { docNo, name: documentTitle(req.fields as any, type), departmentId: dept.id, categoryId: category.id, uploadedById: req.requestedById, filePath: '', thaiYear: year },
                    select: { id: true, docNo: true },
                });
            });
        } catch (e: any) { if (e?.code !== 'P2002' || attempt === 2) throw e; }
    }
    if (!doc) throw new Error('ออกเลขเอกสารไม่สำเร็จ');

    // 2) Render + upload; roll the number back if that fails so it can be reused
    try {
        const pdf = await renderRequest(req, { draft: false, docNo: doc.docNo, issuedAt, signer: signer ?? (SIGNER_FLOW.has(type) ? null : await personOf(req.requestedById, req.thaiYear)) });
        const url = await uploadFile(`documents/doc-${Date.now()}-${Math.round(Math.random() * 1e9)}.pdf`, pdf, 'application/pdf');
        await prisma.$transaction([
            prisma.document.update({ where: { id: doc.id }, data: { filePath: url } }),
            prisma.documentRequest.update({ where: { id: req.id }, data: { resultDocId: doc.id, pdfPath: url, status: 'เสร็จสิ้น', issuedAt } }),
        ]);
        return { ...doc, filePath: url };
    } catch (e) {
        await prisma.document.delete({ where: { id: doc.id } }).catch(() => undefined);
        throw e;
    }
}


// ─── Revisions: fix an issued document, keep its number ──────────────────
export type Revision = {
    no: number; reason: string; byId: string; byName: string | null; at: string;
    previousPdf: string | null; previousIssuedAt: string | null;
    /** set when the revised document has been issued */
    issuedAt?: string | null;
};
export const revisionsOf = (v: unknown): Revision[] => (Array.isArray(v) ? (v as Revision[]) : []);
/** The revision being worked on (asked for, not issued yet). */
export const openRevision = (v: unknown) => {
    const last = revisionsOf(v).at(-1);
    return last && !last.issuedAt ? last : null;
};

/** The person who signed a letter, as stored on its approved signer step. */
async function storedSigner(requestId: string): Promise<Person | null> {
    const st = await prisma.approvalStep.findFirst({ where: { requestId, role: 'signer', status: 'approved' } });
    return st ? { name: st.actorName ?? '', position: st.actorPosition, signatureUrl: st.signatureUrl } : null;
}

/**
 * Render the request again under its existing registry number and replace the registry file.
 * closeRevision: the end of a revision (new issue date); otherwise a plain regeneration that keeps
 * the original date and signatures. Earlier PDFs are kept (revision history points at them).
 */
export async function reissue(requestId: string, signer: Person | null, opts: { closeRevision: boolean }) {
    const req = await prisma.documentRequest.findUnique({ where: { id: requestId }, include: { resultDoc: { select: { id: true, docNo: true } } } });
    if (!req) throw new Error('ไม่พบคำขอเอกสาร');
    if (!req.resultDoc) throw new Error('ไม่พบเลขที่เอกสารเดิมในทะเบียน');
    const type = typeId(req.requestType);
    const issuedAt = opts.closeRevision ? new Date() : (req.issuedAt ?? new Date());
    const who = signer ?? (SIGNER_FLOW.has(type) ? await storedSigner(req.id) : await personOf(req.requestedById, req.thaiYear));
    const pdf = await renderRequest(req, { draft: false, docNo: req.resultDoc.docNo, issuedAt, signer: who });
    const url = await uploadFile(`documents/doc-${Date.now()}-${Math.round(Math.random() * 1e9)}.pdf`, pdf, 'application/pdf');
    const revisions = revisionsOf(req.revisions);
    if (opts.closeRevision && revisions.length) revisions[revisions.length - 1] = { ...revisions[revisions.length - 1], issuedAt: issuedAt.toISOString() };
    await prisma.$transaction([
        prisma.document.update({ where: { id: req.resultDoc.id }, data: { filePath: url, name: documentTitle(req.fields as any, type) } }),
        prisma.documentRequest.update({ where: { id: req.id }, data: { pdfPath: url, status: 'เสร็จสิ้น', issuedAt, revisions: revisions as any } }),
    ]);
    return { id: req.resultDoc.id, docNo: req.resultDoc.docNo, filePath: url };
}
