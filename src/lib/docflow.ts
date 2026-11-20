// ============================================================
// Document flow: request form → PDF → signer approves → numbered PDF filed in ทะเบียนเอกสาร.
// Phase 1: letters, announcements and orders are signed by the person named in the form.
// Project and budget documents keep the secretary "issue" step until the approval chain (phase 2).
// ============================================================
import { prisma } from './prisma';
import { generateNextDocNo } from './doc-utils';
import { uploadFile } from './file-storage';
import { renderPdf } from './pdf/render';
import { buildDocument, typeId, DOC_TYPES, type Person } from './pdf/templates';
import { thaiYearNow } from './pdf/thai';

/** Types signed by one named person (the signer chosen in the form). */
export const SIGNER_FLOW = new Set([
    'announcement', 'appointment', 'invite_committee', 'cert_conduct', 'invite_external',
    'invite_speaker', 'permission_parent', 'permission_school', 'request_support',
]);

export const CATEGORY_BY_TYPE: Record<string, string> = {
    project_doc: 'ประเภทเอกสารโครงการ',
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

async function personOf(userId: string | null | undefined, fallbackName?: string): Promise<Person | null> {
    if (!userId) return fallbackName ? { name: fallbackName } : null;
    const u = await prisma.user.findUnique({ where: { id: userId }, select: { name: true, position: true, signatureUrl: true } });
    return u ? { name: u.name, position: u.position, signatureUrl: u.signatureUrl } : null;
}

/** Build + render a request. Draft = watermark and no number. */
export async function renderRequest(req: RequestRow, opts: { draft: boolean; docNo?: string | null; issuedAt?: Date | null; signer?: Person | null }) {
    const built = buildDocument({ type: req.requestType, fields: req.fields ?? {}, draft: opts.draft, docNo: opts.docNo ?? null, issuedAt: opts.issuedAt ?? null, signer: opts.signer ?? undefined });
    built.page.letterhead = letterheadFor(deptName(req.department), req.requestType);
    return renderPdf(built.html, built.page);
}

/**
 * Give the request its registry number, render the final PDF (with the signer's signature when
 * given), upload it and file it in ทะเบียนเอกสาร. Returns the registry document.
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
        const pdf = await renderRequest(req, { draft: false, docNo: doc.docNo, issuedAt, signer: signer ?? (await personOf(req.requestedById)) });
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
