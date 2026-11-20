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

/** Types signed by one named person (the signer chosen in the form). */
export const SIGNER_FLOW = new Set([
    'announcement', 'appointment', 'invite_committee', 'cert_conduct', 'invite_external',
    'invite_speaker', 'permission_parent', 'permission_school', 'request_support',
]);

/** Approval chains, in order. */
export const CHAINS: Record<string, string[]> = {
    project_doc: ['unit_head', 'secretary', 'office_director', 'director'],
    small_project: ['unit_head', 'secretary', 'office_director', 'director'],
    budget_claim: ['unit_head', 'secretary', 'office_director', 'director', 'transfer'],
    budget_report: ['unit_head', 'secretary', 'finance', 'office_director', 'director', 'transfer'],
};

/** Permission needed to act on each step. */
export const ROLE_PERMISSION: Record<string, string> = {
    signer: 'documents.sign',
    unit_head: 'approve.unit_head',
    secretary: 'approve.secretary',
    finance: 'approve.finance',
    office_director: 'approve.office_director',
    director: 'approve.director',
    transfer: 'approve.finance',
};

/** Heading of each signature box on the PDF. */
export const ROLE_TITLE: Record<string, string> = {
    unit_head: 'หัวหน้าหน่วยงาน (ผู้เห็นชอบ)',
    secretary: 'เลขาสำนักอำนวยการ (ผู้ตรวจ)',
    finance: 'การเงินสำนักอำนวยการ (ผู้ตรวจสอบ)',
    office_director: 'ผู้อำนวยการสำนักอำนวยการ (ผู้เสนอ)',
    director: 'ผู้อำนวยการกลุ่มฟิตยะตุลฮัก (ผู้อนุมัติ)',
};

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

export const chainOf = (type: string) => CHAINS[typeId(type)] ?? null;

/** "สำนักกิจการสตรี สมาคมฯ (เลขานุการ)" → "สำนักกิจการสตรี สมาคมฯ" */
export const deptName = (raw: string | null | undefined) => String(raw ?? '').replace(/\s*\([^)]*\)\s*$/, '').trim();

/** Association units use the TMYDA letterhead; group units (สำนักอำนวยการ, ครอบครัว, ชูรอ) the group one. */
export function letterheadFor(dept: string, type: string) {
    if (['announcement', 'appointment'].includes(typeId(type))) return 'group' as const;
    return /สมาคม|สตรี/.test(dept) ? ('tmyda' as const) : ('group' as const);
}

export function documentTitle(fields: Record<string, any>, type: string) {
    return String(fields.subject || fields.projectName || DOC_TYPES[typeId(type)] || type).trim().slice(0, 250);
}

type RequestRow = { id: string; requestType: string; department: string; fields: any; requestedById: string | null };

async function personOf(userId: string | null | undefined): Promise<Person | null> {
    if (!userId) return null;
    const u = await prisma.user.findUnique({ where: { id: userId }, select: { name: true, position: true, signatureUrl: true } });
    return u ? { name: u.name, position: u.position, signatureUrl: u.signatureUrl } : null;
}

/** Signature boxes for a chain: the writer first (projects), then every step except "transfer". */
async function chainParts(req: RequestRow) {
    const chain = chainOf(req.requestType);
    if (!chain || req.id === 'preview') return { approvals: undefined as Approval[] | undefined, evidence: undefined as string[] | undefined, requester: undefined as Person | undefined };
    const steps = await prisma.approvalStep.findMany({ where: { requestId: req.id }, orderBy: { step: 'asc' } });
    const done = (role: string) => steps.find(s => s.role === role && s.status === 'approved');
    const approvals: Approval[] = chain.filter(r => r !== 'transfer').map(role => {
        const s = done(role);
        return { role: ROLE_TITLE[role] ?? role, person: s ? { name: s.actorName ?? '', position: s.actorPosition, signatureUrl: s.signatureUrl, date: s.actedAt } : null };
    });
    const fields = req.fields ?? {};
    const profile = await personOf(req.requestedById);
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
    if (req.resultDocId) throw new Error('คำขอนี้ออกเอกสารไปแล้ว');
    const type = typeId(req.requestType);
    const year = req.thaiYear || thaiYearNow();
    const dept = await prisma.department.findFirst({ where: { name: deptName(req.department), thaiYear: year } })
        ?? await prisma.department.findFirst({ where: { name: deptName(req.department) }, orderBy: { thaiYear: 'desc' } });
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
        const pdf = await renderRequest(req, { draft: false, docNo: doc.docNo, issuedAt, signer: signer ?? (SIGNER_FLOW.has(type) ? null : await personOf(req.requestedById)) });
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
