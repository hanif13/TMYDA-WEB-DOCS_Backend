// ============================================================
// Endpoints for generated documents and signing (see lib/docflow.ts)
// ============================================================
import { Response } from 'express';
import path from 'path';
import { prisma } from '../lib/prisma';
import { AuthRequest } from '../middleware/auth.middleware';
import { hasPermission } from '../config/permissions.config';
import { uploadFile } from '../lib/file-storage';
import { deleteUnreferencedFiles } from '../lib/storage-cleanup';
import { SIGNER_FLOW, issueRequest, renderRequest } from '../lib/docflow';
import { typeId } from '../lib/pdf/templates';

const fail = (res: Response, err: unknown, msg: string) => {
    console.error(msg, err);
    return res.status(500).json({ error: msg, details: err instanceof Error ? err.message : undefined });
};
const can = (req: AuthRequest, perm: string) => req.user?.role === 'SUPER_ADMIN' || hasPermission(req.user?.permissions ?? [], perm);
const isAdmin = (req: AuthRequest) => req.user?.role === 'SUPER_ADMIN' || req.user?.role === 'ADMIN';

function sendPdf(res: Response, pdf: Buffer, name: string) {
    res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': `inline; filename*=UTF-8''${encodeURIComponent(name)}.pdf`, 'Cache-Control': 'no-store' });
    res.send(pdf);
}

/** Who may see a request: its writer, anyone assigned a step on it, admins and document staff. */
async function loadVisible(req: AuthRequest, id: string) {
    const r = await prisma.documentRequest.findUnique({ where: { id }, include: { steps: { orderBy: { step: 'asc' } } } });
    if (!r) return null;
    const me = req.user!.userId;
    const ok = isAdmin(req) || can(req, 'documents.edit') || r.requestedById === me || r.steps.some(s => s.assigneeId === me);
    return ok ? r : null;
}

// ─── Preview while filling the form (nothing is saved) ────────
export const previewDraft = async (req: AuthRequest, res: Response) => {
    try {
        const { requestType, fields, department } = req.body ?? {};
        if (!requestType) return res.status(400).json({ error: 'ไม่ระบุประเภทเอกสาร' });
        let signer = null;
        if (typeof req.body.signerId === 'string' && req.body.signerId) {
            const u = await prisma.user.findUnique({ where: { id: req.body.signerId }, select: { name: true, position: true } });
            if (u) signer = { name: u.name, position: u.position }; // no signature on drafts
        }
        const pdf = await renderRequest({ id: 'preview', requestType, department: department ?? '', fields: fields ?? {}, requestedById: req.user!.userId }, { draft: true, signer });
        sendPdf(res, pdf, 'ตัวอย่างเอกสาร');
    } catch (e) { fail(res, e, 'สร้างตัวอย่างเอกสารไม่สำเร็จ'); }
};

// ─── PDF of a saved request: the issued file, or a fresh draft ─
export const requestPdf = async (req: AuthRequest, res: Response) => {
    try {
        const r = await loadVisible(req, String(req.params.id));
        if (!r) return res.status(404).json({ error: 'ไม่พบคำขอเอกสาร' });
        if (r.pdfPath && r.resultDocId) return res.redirect(r.pdfPath);
        const signerStep = r.steps.find(s => s.role === 'signer');
        const signerUser = signerStep?.assigneeId ? await prisma.user.findUnique({ where: { id: signerStep.assigneeId }, select: { name: true, position: true } }) : null;
        const pdf = await renderRequest(r, { draft: true, signer: signerUser ? { name: signerUser.name, position: signerUser.position } : null });
        sendPdf(res, pdf, `ร่าง-${r.requestType}`);
    } catch (e) { fail(res, e, 'สร้างเอกสารไม่สำเร็จ'); }
};

// ─── Send to the signer (also used to resubmit after "ส่งกลับแก้ไข") ─
export const submitForSigning = async (req: AuthRequest, res: Response) => {
    try {
        const r = await prisma.documentRequest.findUnique({ where: { id: String(req.params.id) }, include: { steps: true } });
        if (!r) return res.status(404).json({ error: 'ไม่พบคำขอเอกสาร' });
        if (r.requestedById !== req.user!.userId && !isAdmin(req)) return res.status(403).json({ error: 'แก้ไขได้เฉพาะผู้ขอเอกสาร' });
        if (!SIGNER_FLOW.has(typeId(r.requestType))) return res.status(400).json({ error: 'เอกสารประเภทนี้ไม่ใช้ขั้นตอนผู้ลงนาม' });
        if (r.resultDocId) return res.status(400).json({ error: 'คำขอนี้ออกเอกสารไปแล้ว' });
        const signerId = String(req.body.signerId ?? r.steps.find(s => s.role === 'signer')?.assigneeId ?? '');
        const signer = signerId ? await prisma.user.findUnique({ where: { id: signerId } }) : null;
        if (!signer || !(signer.role === 'SUPER_ADMIN' || hasPermission(signer.permissions, 'documents.sign'))) {
            return res.status(400).json({ error: 'กรุณาเลือกผู้ลงนามที่มีสิทธิ์ลงนามเอกสาร' });
        }
        await prisma.$transaction([
            prisma.approvalStep.upsert({
                where: { requestId_step: { requestId: r.id, step: 1 } },
                create: { requestId: r.id, step: 1, role: 'signer', assigneeId: signer.id, status: 'pending' },
                update: { assigneeId: signer.id, status: 'pending', actorId: null, actorName: null, actorPosition: null, signatureUrl: null, actedAt: null },
            }),
            prisma.documentRequest.update({ where: { id: r.id }, data: { status: 'รอลงนาม' } }),
        ]);
        res.json({ ok: true, status: 'รอลงนาม', signer: { id: signer.id, name: signer.name } });
    } catch (e) { fail(res, e, 'ส่งให้ผู้ลงนามไม่สำเร็จ'); }
};

// ─── Inbox: steps waiting for me ─────────────────────────────
export const approvalInbox = async (req: AuthRequest, res: Response) => {
    try {
        const steps = await prisma.approvalStep.findMany({
            where: { status: 'pending', assigneeId: req.user!.userId },
            orderBy: { createdAt: 'asc' },
            include: { request: { select: { id: true, requestType: true, department: true, requestedBy: true, fields: true, createdAt: true, status: true } } },
        });
        res.json(steps.map(s => ({
            id: s.id, step: s.step, role: s.role, createdAt: s.createdAt,
            request: { ...s.request, title: String((s.request.fields as any)?.subject || (s.request.fields as any)?.projectName || s.request.requestType), fields: undefined },
        })));
    } catch (e) { fail(res, e, 'โหลดรายการรอพิจารณาไม่สำเร็จ'); }
};

async function loadMyStep(req: AuthRequest, res: Response) {
    const step = await prisma.approvalStep.findUnique({ where: { id: String(req.params.id) } });
    if (!step || step.status !== 'pending') { res.status(404).json({ error: 'ไม่พบรายการ หรือดำเนินการไปแล้ว' }); return null; }
    if (step.assigneeId !== req.user!.userId) { res.status(403).json({ error: 'รายการนี้ไม่ได้มอบหมายให้คุณ' }); return null; }
    return step;
}

/** Signer approves: stamp their signature, number the document and file it in the registry. */
export const approveStep = async (req: AuthRequest, res: Response) => {
    try {
        const step = await loadMyStep(req, res);
        if (!step) return;
        const me = await prisma.user.findUnique({ where: { id: req.user!.userId } });
        if (!me?.signatureUrl) return res.status(400).json({ error: 'กรุณาอัปโหลดลายเซ็นในหน้าโปรไฟล์ก่อนลงนาม', code: 'no-signature' });
        // Claim the step first so a double click cannot issue twice
        const claimed = await prisma.approvalStep.updateMany({
            where: { id: step.id, status: 'pending' },
            data: { status: 'approved', actorId: me.id, actorName: me.name, actorPosition: me.position, signatureUrl: me.signatureUrl, note: typeof req.body.note === 'string' ? req.body.note.slice(0, 1000) : null, actedAt: new Date() },
        });
        if (!claimed.count) return res.status(409).json({ error: 'รายการนี้ถูกดำเนินการไปแล้ว' });
        try {
            const doc = await issueRequest(step.requestId, { name: me.name, position: me.position, signatureUrl: me.signatureUrl });
            res.json({ ok: true, docNo: doc.docNo, filePath: doc.filePath });
        } catch (e) {
            await prisma.approvalStep.update({ where: { id: step.id }, data: { status: 'pending', actorId: null, actorName: null, actorPosition: null, signatureUrl: null, actedAt: null } });
            throw e;
        }
    } catch (e) { fail(res, e, 'ลงนามเอกสารไม่สำเร็จ'); }
};

export const returnStep = async (req: AuthRequest, res: Response) => {
    try {
        const step = await loadMyStep(req, res);
        if (!step) return;
        const note = typeof req.body.note === 'string' ? req.body.note.trim().slice(0, 1000) : '';
        if (!note) return res.status(400).json({ error: 'กรุณาระบุสิ่งที่ต้องแก้ไข' });
        const me = await prisma.user.findUnique({ where: { id: req.user!.userId }, select: { name: true, position: true } });
        await prisma.$transaction([
            prisma.approvalStep.update({ where: { id: step.id }, data: { status: 'returned', note, actorId: req.user!.userId, actorName: me?.name, actorPosition: me?.position, actedAt: new Date() } }),
            prisma.documentRequest.update({ where: { id: step.requestId }, data: { status: 'ส่งกลับแก้ไข' } }),
        ]);
        res.json({ ok: true });
    } catch (e) { fail(res, e, 'ส่งกลับแก้ไขไม่สำเร็จ'); }
};

/** Steps of one request (for the timeline in the request popup). */
export const requestSteps = async (req: AuthRequest, res: Response) => {
    try {
        const r = await loadVisible(req, String(req.params.id));
        if (!r) return res.status(404).json({ error: 'ไม่พบคำขอเอกสาร' });
        const users = await prisma.user.findMany({ where: { id: { in: r.steps.map(s => s.assigneeId).filter((x): x is string => !!x) } }, select: { id: true, name: true } });
        res.json(r.steps.map(s => ({ id: s.id, step: s.step, role: s.role, status: s.status, assigneeId: s.assigneeId, assignee: users.find(u => u.id === s.assigneeId)?.name ?? null, actorName: s.actorName, actorPosition: s.actorPosition, note: s.note, actedAt: s.actedAt })));
    } catch (e) { fail(res, e, 'โหลดขั้นตอนไม่สำเร็จ'); }
};

// ─── Issue directly (project/budget documents until the approval chain lands) ─
export const issueDirect = async (req: AuthRequest, res: Response) => {
    try {
        if (!can(req, 'documents.edit')) return res.status(403).json({ error: 'ไม่มีสิทธิ์ออกเอกสาร' });
        const r = await prisma.documentRequest.findUnique({ where: { id: String(req.params.id) } });
        if (!r) return res.status(404).json({ error: 'ไม่พบคำขอเอกสาร' });
        if (SIGNER_FLOW.has(typeId(r.requestType))) return res.status(400).json({ error: 'เอกสารประเภทนี้ต้องให้ผู้ลงนามอนุมัติ' });
        const doc = await issueRequest(r.id, null);
        res.json({ ok: true, docNo: doc.docNo, filePath: doc.filePath });
    } catch (e) { fail(res, e, 'ออกเอกสารไม่สำเร็จ'); }
};

// ─── Signers and my signature ─────────────────────────────────
export const listSigners = async (_req: AuthRequest, res: Response) => {
    try {
        const users = await prisma.user.findMany({
            where: { permissions: { has: 'documents.sign' } },
            orderBy: { name: 'asc' },
            select: { id: true, name: true, position: true, signatureUrl: true, department: { select: { name: true } } },
        });
        res.json(users.map(u => ({ id: u.id, name: u.name, position: u.position, department: u.department?.name ?? null, hasSignature: !!u.signatureUrl })));
    } catch (e) { fail(res, e, 'โหลดรายชื่อผู้ลงนามไม่สำเร็จ'); }
};

export const uploadMySignature = async (req: AuthRequest, res: Response) => {
    try {
        const file = (req as any).file as Express.Multer.File | undefined;
        if (!file) return res.status(400).json({ error: 'ไม่พบไฟล์' });
        const ext = path.extname(file.originalname).toLowerCase();
        if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.mimetype) || !['.png', '.jpg', '.jpeg', '.webp'].includes(ext)) {
            return res.status(400).json({ error: 'รองรับไฟล์ PNG, JPG หรือ WEBP' });
        }
        const before = await prisma.user.findUnique({ where: { id: req.user!.userId }, select: { signatureUrl: true } });
        const url = await uploadFile(`signatures/sig-${req.user!.userId}-${Date.now()}${ext === '.jpeg' ? '.jpg' : ext}`, file.buffer, file.mimetype);
        await prisma.user.update({ where: { id: req.user!.userId }, data: { signatureUrl: url } });
        // Old signature files stay referenced by signed steps; cleanup checks references first.
        if (before?.signatureUrl) deleteUnreferencedFiles([before.signatureUrl]);
        res.json({ signatureUrl: url });
    } catch (e) { fail(res, e, 'อัปโหลดลายเซ็นไม่สำเร็จ'); }
};
