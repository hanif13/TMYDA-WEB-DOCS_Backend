// ============================================================
// Endpoints for generated documents, signing and approval chains (see lib/docflow.ts)
// ============================================================
import { Response } from 'express';
import path from 'path';
import { prisma } from '../lib/prisma';
import { AuthRequest } from '../middleware/auth.middleware';
import { hasPermission } from '../config/permissions.config';
import { personInYear } from '../lib/year-access';
import { storagePathFromUrl, uploadFile } from '../lib/file-storage';
import { deleteUnreferencedFiles } from '../lib/storage-cleanup';
import { SIGNER_FLOW, chainOf, issueRequest, openRevision, reissue, renderRequest, revisionsOf, sameDept, type Revision } from '../lib/docflow';
import { DOC_TYPES, typeId } from '../lib/pdf/templates';
import { notifyIssued, notifyPending, notifyReturned } from '../lib/doc-notify';
import { DEFAULT_TITLE, DEFAULT_TYPES, ROLE_LABEL, ROLE_PERMISSION, STEP_ROLES, chainSteps, getYearFlow, maySign, mayActOnStep, resetYearFlow, saveYearFlow, stepTitle } from '../lib/docflow-config';

const fail = (res: Response, err: unknown, msg: string) => {
    console.error(msg, err);
    return res.status(500).json({ error: msg });
};
const can = (req: AuthRequest, perm: string) => req.user?.role === 'SUPER_ADMIN' || hasPermission(req.user?.permissions ?? [], perm);
/** The super admin, or document staff (documents.edit). */
const isAdmin = (req: AuthRequest) => req.user?.role === 'SUPER_ADMIN' || hasPermission(req.user?.permissions ?? [], 'documents.edit');

function sendPdf(res: Response, pdf: Buffer, name: string) {
    res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': `inline; filename*=UTF-8''${encodeURIComponent(name)}.pdf`, 'Cache-Control': 'no-store' });
    res.send(pdf);
}

/** The department name of the signed-in user (for หัวหน้าหน่วย scope). */
async function myDepartment(req: AuthRequest) {
    return req.user!.departmentName; // department of the working year
}

/**
 * May this user act on this step? The assigned signer, or whoever the year's approval settings
 * name for the step (positions, the requester's unit head, or a permission) — lib/docflow-config.
 */
async function mayAct(req: AuthRequest, step: { role: string; assigneeId: string | null }, request: { department: string; requestType: string; thaiYear: number }) {
    if (step.assigneeId) return step.assigneeId === req.user!.userId;
    return mayActOnStep(
        { userId: req.user!.userId, isSuper: req.user!.role === 'SUPER_ADMIN', permissions: req.user?.permissions ?? [] },
        { type: typeId(request.requestType), year: request.thaiYear, department: request.department },
        step.role, sameDept,
    );
}

/** Who may see a request: its writer, anyone who can act on one of its steps, admins and document staff. */
async function loadVisible(req: AuthRequest, id: string) {
    const r = await prisma.documentRequest.findUnique({ where: { id }, include: { steps: { orderBy: { step: 'asc' } } } });
    if (!r) return null;
    const me = req.user!.userId;
    if (isAdmin(req) || can(req, 'documents.edit') || r.requestedById === me || r.steps.some(s => s.assigneeId === me || s.actorId === me)) return r;
    for (const s of r.steps) if (s.status === 'pending' && await mayAct(req, s, r)) return r;
    return null;
}

// ─── Preview while filling the form (nothing is saved) ────────
export const previewDraft = async (req: AuthRequest, res: Response) => {
    try {
        const { requestType, fields, department } = req.body ?? {};
        if (!requestType) return res.status(400).json({ error: 'ไม่ระบุประเภทเอกสาร' });
        let signer = null;
        if (typeof req.body.signerId === 'string' && req.body.signerId) {
            const u = await personInYear(req.body.signerId, req.user!.year);
            if (u) signer = { name: u.name, position: u.position }; // no signature on drafts
        }
        const pdf = await renderRequest({ id: 'preview', requestType, department: department ?? '', fields: fields ?? {}, requestedById: req.user!.userId, thaiYear: req.user!.year }, { draft: true, signer });
        sendPdf(res, pdf, 'ตัวอย่างเอกสาร');
    } catch (e) { fail(res, e, 'สร้างตัวอย่างเอกสารไม่สำเร็จ'); }
};

// ─── PDF of a saved request: the issued file, or a fresh draft ─
export const requestPdf = async (req: AuthRequest, res: Response) => {
    try {
        const r = await loadVisible(req, String(req.params.id));
        if (!r) return res.status(404).json({ error: 'ไม่พบคำขอเอกสาร' });
        // issued: the final PDF (kept on the request even if its registry entry was later removed)
        const revising = openRevision(r.revisions);
        if (!revising && r.pdfPath && (r.resultDocId || r.issuedAt || r.status === "เสร็จสิ้น")) return res.redirect(r.pdfPath);
        const signerStep = r.steps.find(s => s.role === 'signer');
        const signerUser = signerStep?.assigneeId ? await personInYear(signerStep.assigneeId, r.thaiYear) : null;
        // during a revision the draft already carries the number it keeps
        const docNo = revising && r.resultDocId ? (await prisma.document.findUnique({ where: { id: r.resultDocId }, select: { docNo: true } }))?.docNo : null;
        const pdf = await renderRequest(r, { draft: true, docNo, signer: signerUser ? { name: signerUser.name, position: signerUser.position } : null });
        sendPdf(res, pdf, `ร่าง-${r.requestType}`);
    } catch (e) { fail(res, e, 'สร้างเอกสารไม่สำเร็จ'); }
};

// ─── Submit (or resubmit after "ส่งกลับแก้ไข") ──────────────────
export const submitRequest = async (req: AuthRequest, res: Response) => {
    try {
        const r = await prisma.documentRequest.findUnique({ where: { id: String(req.params.id) }, include: { steps: { orderBy: { step: 'asc' } } } });
        if (!r) return res.status(404).json({ error: 'ไม่พบคำขอเอกสาร' });
        if (r.requestedById !== req.user!.userId && !isAdmin(req)) return res.status(403).json({ error: 'ส่งได้เฉพาะผู้ขอเอกสาร' });
        if (r.resultDocId && !openRevision(r.revisions)) return res.status(400).json({ error: 'คำขอนี้ออกเอกสารไปแล้ว' });
        const type = typeId(r.requestType);

        if (SIGNER_FLOW.has(type)) {
            const signerId = String(req.body.signerId ?? r.steps.find(s => s.role === 'signer')?.assigneeId ?? '');
            const signer = signerId ? await prisma.user.findUnique({ where: { id: signerId } }) : null;
            if (!signer || !(await maySign(signer.id, type, r.thaiYear))) return res.status(400).json({ error: 'กรุณาเลือกผู้ลงนามที่ลงนามเอกสารประเภทนี้ได้' });
            await prisma.$transaction([
                prisma.approvalStep.upsert({
                    where: { requestId_step: { requestId: r.id, step: 1 } },
                    create: { requestId: r.id, step: 1, role: 'signer', assigneeId: signer.id, status: 'pending' },
                    update: { assigneeId: signer.id, status: 'pending', actorId: null, actorName: null, actorPosition: null, signatureUrl: null, actedAt: null },
                }),
                prisma.documentRequest.update({ where: { id: r.id }, data: { status: 'รอลงนาม' } }),
            ]);
            void notifyPending(r.id, req.user!.userId);
            return res.json({ ok: true, status: 'รอลงนาม', signer: { id: signer.id, name: signer.name } });
        }

        const chain = await chainOf(type, r.thaiYear);
        if (!chain) return res.status(400).json({ error: 'เอกสารประเภทนี้ให้ฝ่ายเลขาออกเอกสารโดยตรง' });
        if (!r.steps.length) {
            // First submission: build the chain, first step waits for approval.
            // Steps set to a named person are assigned to that account (only they can act on it).
            const conf = (await chainSteps(type, r.thaiYear)) ?? [];
            const assignee = (role: string) => conf.find(c => c.key === role && c.by === 'person')?.userId ?? null;
            const named = chain.map(assignee).filter((x): x is string => !!x);
            if (named.length) {
                const found = await prisma.user.findMany({ where: { id: { in: named } }, select: { id: true } });
                if (found.length !== new Set(named).size) return res.status(400).json({ error: 'ผู้อนุมัติที่ตั้งไว้บางคนไม่มีในระบบแล้ว กรุณาแจ้งผู้ดูแลระบบให้แก้การตั้งค่าการอนุมัติ' });
            }
            await prisma.$transaction([
                ...chain.map((role, i) => prisma.approvalStep.create({ data: { requestId: r.id, step: i + 1, role, assigneeId: assignee(role), status: i === 0 ? 'pending' : 'waiting' } })),
                prisma.documentRequest.update({ where: { id: r.id }, data: { status: 'รออนุมัติ' } }),
            ]);
        } else {
            // Resubmission: the step that sent it back gets it again; earlier approvals stay
            const returned = r.steps.find(s => s.status === 'returned');
            if (!returned) return res.status(400).json({ error: 'คำขอนี้อยู่ระหว่างการพิจารณา' });
            if (returned.restart) {
                // Substantial change: every step signs again, starting from step 1
                const clear = { actorId: null, actorName: null, actorPosition: null, signatureUrl: null, actedAt: null, note: null, attachmentUrls: [], restart: false };
                await prisma.$transaction([
                    ...r.steps.map(s => prisma.approvalStep.update({ where: { id: s.id }, data: { ...clear, status: s.step === 1 ? 'pending' : 'waiting' } })),
                    prisma.documentRequest.update({ where: { id: r.id }, data: { status: 'รออนุมัติ' } }),
                ]);
                void notifyPending(r.id, req.user!.userId);
                return res.json({ ok: true, status: 'รออนุมัติ', restarted: true });
            }
            await prisma.$transaction([
                prisma.approvalStep.update({ where: { id: returned.id }, data: { status: 'pending', actorId: null, actorName: null, actorPosition: null, signatureUrl: null, actedAt: null } }),
                prisma.documentRequest.update({ where: { id: r.id }, data: { status: 'รออนุมัติ' } }),
            ]);
        }
        void notifyPending(r.id, req.user!.userId);
        res.json({ ok: true, status: 'รออนุมัติ' });
    } catch (e) { fail(res, e, 'ส่งคำขอไม่สำเร็จ'); }
};

// ─── Inbox: steps waiting for me ─────────────────────────────
export const approvalInbox = async (req: AuthRequest, res: Response) => {
    try {
        // every waiting step of the working year, kept when the year's settings let me act on it
        const steps = await prisma.approvalStep.findMany({
            where: { status: 'pending', request: { thaiYear: req.user!.year }, OR: [{ assigneeId: req.user!.userId }, { assigneeId: null }] },
            orderBy: { createdAt: 'asc' },
            include: { request: { select: { id: true, requestType: true, department: true, requestedBy: true, fields: true, createdAt: true, status: true, thaiYear: true, _count: { select: { steps: true } } } } },
        });
        const mine: typeof steps = [];
        for (const s of steps) if (s.assigneeId || await mayAct(req, s, s.request)) mine.push(s);
        const titles = await Promise.all(mine.map(s => stepTitle(typeId(s.request.requestType), s.request.thaiYear, s.role)));
        res.json(mine.map((s, i) => ({
            id: s.id, step: s.step, totalSteps: s.request._count.steps, role: s.role, roleTitle: titles[i], createdAt: s.createdAt,
            request: { id: s.request.id, requestType: s.request.requestType, department: s.request.department, requestedBy: s.request.requestedBy, createdAt: s.request.createdAt, status: s.request.status, title: String((s.request.fields as any)?.subject || (s.request.fields as any)?.projectName || s.request.requestType) },
        })));
    } catch (e) { fail(res, e, 'โหลดรายการรอพิจารณาไม่สำเร็จ'); }
};

/** My requests that were sent back to me (sidebar badge on ประวัติคำขอเอกสาร). */
export const returnedCount = async (req: AuthRequest, res: Response) => {
    try {
        res.json({ count: await prisma.documentRequest.count({ where: { requestedById: req.user!.userId, status: 'ส่งกลับแก้ไข', thaiYear: req.user!.year } }) });
    } catch (e) { fail(res, e, 'โหลดจำนวนไม่สำเร็จ'); }
};

/** Steps I signed / approved / sent back in the working year, newest first — with the issued PDF when done. */
export const myDecisions = async (req: AuthRequest, res: Response) => {
    try {
        const steps = await prisma.approvalStep.findMany({
            where: { actorId: req.user!.userId, status: { in: ['approved', 'returned'] }, request: { thaiYear: req.user!.year } },
            orderBy: { actedAt: 'desc' },
            take: 200,
            include: { request: { select: { id: true, requestType: true, department: true, requestedBy: true, fields: true, status: true, pdfPath: true, resultDoc: { select: { docNo: true, filePath: true } }, _count: { select: { steps: true } } } } },
        });
        res.json(steps.map(s => ({
            id: s.id, step: s.step, totalSteps: s.request._count.steps, role: s.role, status: s.status, note: s.note, actedAt: s.actedAt,
            request: {
                id: s.request.id, requestType: s.request.requestType, department: s.request.department, requestedBy: s.request.requestedBy,
                status: s.request.status, docNo: s.request.resultDoc?.docNo ?? null, filePath: s.request.resultDoc?.filePath ?? s.request.pdfPath ?? null,
                title: String((s.request.fields as any)?.subject || (s.request.fields as any)?.projectName || s.request.requestType),
            },
        })));
    } catch (e) { fail(res, e, 'โหลดประวัติการพิจารณาไม่สำเร็จ'); }
};

export const inboxCount = async (req: AuthRequest, res: Response) => {
    // Reuse the inbox logic and only return the number (for the sidebar badge)
    const json = res.json.bind(res);
    (res as any).json = (body: unknown) => json({ count: Array.isArray(body) ? body.length : 0 });
    return approvalInbox(req, res);
};

async function loadActionableStep(req: AuthRequest, res: Response) {
    const step = await prisma.approvalStep.findUnique({ where: { id: String(req.params.id) }, include: { request: { select: { department: true, requestType: true, thaiYear: true } } } });
    if (!step || step.status !== 'pending') { res.status(404).json({ error: 'ไม่พบรายการ หรือดำเนินการไปแล้ว' }); return null; }
    if (!(await mayAct(req, step, step.request))) { res.status(403).json({ error: 'คุณไม่มีสิทธิ์พิจารณาขั้นตอนนี้' }); return null; }
    return step;
}

/** Only accept files from our own storage as evidence. */
const ownFile = (u: unknown): u is string => typeof u === 'string' && !!storagePathFromUrl(u);

/**
 * Approve / sign a step. Signer & approver steps stamp the profile signature;
 * the transfer step needs at least one slip. The last step issues the document.
 */
export const approveStep = async (req: AuthRequest, res: Response) => {
    try {
        const step = await loadActionableStep(req, res);
        if (!step) return;
        const me = await prisma.user.findUnique({ where: { id: req.user!.userId } });
        if (!me) return res.status(401).json({ error: 'กรุณาเข้าสู่ระบบใหม่' });
        const myPosition = (await personInYear(me.id, req.user!.year))?.position ?? me.position;
        const slips: string[] = Array.isArray(req.body.attachmentUrls) ? req.body.attachmentUrls.filter(ownFile).slice(0, 10) : [];
        if (step.role === 'transfer') {
            if (!slips.length) return res.status(400).json({ error: 'กรุณาแนบสลิปการโอนเงินอย่างน้อย 1 รูป' });
        } else if (!me.signatureUrl) {
            return res.status(400).json({ error: 'กรุณาอัปโหลดลายเซ็นในหน้าโปรไฟล์ก่อนลงนาม', code: 'no-signature' });
        }
        const note = typeof req.body.note === 'string' ? req.body.note.trim().slice(0, 1000) || null : null;

        // Claim the step first so a double click cannot act twice
        const claimed = await prisma.approvalStep.updateMany({
            where: { id: step.id, status: 'pending' },
            data: { status: 'approved', actorId: me.id, actorName: me.name, actorPosition: myPosition, signatureUrl: step.role === 'transfer' ? null : me.signatureUrl, note, attachmentUrls: slips, actedAt: new Date() },
        });
        if (!claimed.count) return res.status(409).json({ error: 'รายการนี้ถูกดำเนินการไปแล้ว' });

        // Steps a chain no longer has (e.g. the old transfer step of budget reports) are dropped
        const reqRow = await prisma.documentRequest.findUnique({ where: { id: step.requestId }, select: { requestType: true, thaiYear: true } });
        const chain = await chainOf(reqRow?.requestType ?? '', reqRow?.thaiYear ?? req.user!.year);
        if (chain) await prisma.approvalStep.deleteMany({ where: { requestId: step.requestId, step: { gt: step.step }, status: 'waiting', role: { notIn: chain } } });
        const next = await prisma.approvalStep.findFirst({ where: { requestId: step.requestId, step: { gt: step.step } }, orderBy: { step: 'asc' } });
        if (next) {
            await prisma.approvalStep.update({ where: { id: next.id }, data: { status: 'pending' } });
            void notifyPending(step.requestId, me.id);
            return res.json({ ok: true, next: next.role });
        }
        try {
            const doc = await issueRequest(step.requestId, step.role === 'signer' ? { name: me.name, position: myPosition, signatureUrl: me.signatureUrl } : null);
            void notifyIssued(step.requestId, me.id);
            res.json({ ok: true, docNo: doc.docNo, filePath: doc.filePath });
        } catch (e) {
            await prisma.approvalStep.update({ where: { id: step.id }, data: { status: 'pending', actorId: null, actorName: null, actorPosition: null, signatureUrl: null, note: null, attachmentUrls: [], actedAt: null } });
            throw e;
        }
    } catch (e) { fail(res, e, 'ดำเนินการไม่สำเร็จ'); }
};

export const returnStep = async (req: AuthRequest, res: Response) => {
    try {
        const step = await loadActionableStep(req, res);
        if (!step) return;
        const note = typeof req.body.note === 'string' ? req.body.note.trim().slice(0, 1000) : '';
        if (!note) return res.status(400).json({ error: 'กรุณาระบุสิ่งที่ต้องแก้ไข' });
        // restart = after the fix, approval starts again from step 1 (earlier signatures are cleared)
        const restart = req.body.restart === true && step.step > 1;
        const me = await personInYear(req.user!.userId, req.user!.year);
        await prisma.$transaction([
            prisma.approvalStep.update({ where: { id: step.id }, data: { status: 'returned', note, restart, actorId: req.user!.userId, actorName: me?.name, actorPosition: me?.position, actedAt: new Date() } }),
            prisma.documentRequest.update({ where: { id: step.requestId }, data: { status: 'ส่งกลับแก้ไข' } }),
        ]);
        void notifyReturned(step.requestId, note, me?.name, req.user!.userId);
        res.json({ ok: true, restart });
    } catch (e) { fail(res, e, 'ส่งกลับแก้ไขไม่สำเร็จ'); }
};

/** Steps of one request (timeline in the request popup). */
export const requestSteps = async (req: AuthRequest, res: Response) => {
    try {
        const r = await loadVisible(req, String(req.params.id));
        if (!r) return res.status(404).json({ error: 'ไม่พบคำขอเอกสาร' });
        const users = await prisma.user.findMany({ where: { id: { in: r.steps.map(s => s.assigneeId).filter((x): x is string => !!x) } }, select: { id: true, name: true } });
        const titles = await Promise.all(r.steps.map(s => stepTitle(typeId(r.requestType), r.thaiYear, s.role)));
        res.json(r.steps.map((s, i) => ({
            id: s.id, step: s.step, role: s.role, roleTitle: titles[i], status: s.status, assigneeId: s.assigneeId, assignee: users.find(u => u.id === s.assigneeId)?.name ?? null,
            actorName: s.actorName, actorPosition: s.actorPosition, note: s.note, restart: s.restart, attachmentUrls: s.attachmentUrls, actedAt: s.actedAt,
        })));
    } catch (e) { fail(res, e, 'โหลดขั้นตอนไม่สำเร็จ'); }
};

// ─── Issue directly (project reports and older requests) ─────
export const issueDirect = async (req: AuthRequest, res: Response) => {
    try {
        if (!can(req, 'documents.edit')) return res.status(403).json({ error: 'ไม่มีสิทธิ์ออกเอกสาร' });
        const r = await prisma.documentRequest.findUnique({ where: { id: String(req.params.id) }, include: { steps: true } });
        if (!r) return res.status(404).json({ error: 'ไม่พบคำขอเอกสาร' });
        const type = typeId(r.requestType);
        if (SIGNER_FLOW.has(type)) return res.status(400).json({ error: 'เอกสารประเภทนี้ต้องให้ผู้ลงนามอนุมัติ' });
        if ((await chainOf(type, r.thaiYear)) && r.steps.length) return res.status(400).json({ error: 'เอกสารนี้อยู่ในขั้นตอนอนุมัติ' });
        const doc = await issueRequest(r.id, null);
        void notifyIssued(r.id, req.user!.userId);
        res.json({ ok: true, docNo: doc.docNo, filePath: doc.filePath });
    } catch (e) { fail(res, e, 'ออกเอกสารไม่สำเร็จ'); }
};

// ─── Revise an issued document (keeps its number) ────────────
/** Ask to fix an issued document: it goes back to its writer, then through approval again. */
export const reviseRequest = async (req: AuthRequest, res: Response) => {
    try {
        const r = await prisma.documentRequest.findUnique({ where: { id: String(req.params.id) }, include: { steps: { orderBy: { step: 'asc' } } } });
        if (!r) return res.status(404).json({ error: 'ไม่พบคำขอเอกสาร' });
        if (r.requestedById !== req.user!.userId && !isAdmin(req)) return res.status(403).json({ error: 'ขอแก้ไขได้เฉพาะผู้ขอเอกสารหรือผู้ดูแลเอกสาร' });
        if (r.status !== 'เสร็จสิ้น' || !r.resultDocId) return res.status(400).json({ error: 'ขอแก้ไขได้เฉพาะเอกสารที่ออกเลขแล้ว' });
        if (openRevision(r.revisions)) return res.status(400).json({ error: 'เอกสารนี้มีการขอแก้ไขค้างอยู่แล้ว' });
        const reason = typeof req.body.reason === 'string' ? req.body.reason.trim().slice(0, 1000) : '';
        if (!reason) return res.status(400).json({ error: 'กรุณาระบุเหตุผลที่ขอแก้ไข' });
        const me = await personInYear(req.user!.userId, req.user!.year);
        const last = r.steps.at(-1);
        const revisions = revisionsOf(r.revisions);
        const entry: Revision & { previousFields: unknown; stepBefore: unknown } = {
            no: revisions.length + 1, reason, byId: req.user!.userId, byName: me?.name ?? null, at: new Date().toISOString(),
            previousPdf: r.pdfPath, previousIssuedAt: r.issuedAt?.toISOString() ?? null,
            // kept so the request can be put back if the revision is cancelled before it is resubmitted
            previousFields: r.fields,
            stepBefore: last ? { id: last.id, status: last.status, note: last.note, restart: last.restart, actorId: last.actorId, actorName: last.actorName, actorPosition: last.actorPosition, actedAt: last.actedAt } : null,
        };
        await prisma.$transaction([
            // the last step "returns" it with restart: on resubmission every step signs again
            ...(last ? [prisma.approvalStep.update({ where: { id: last.id }, data: { status: 'returned', note: `ขอแก้ไขเอกสาร: ${reason}`, restart: true, actorId: req.user!.userId, actorName: me?.name, actorPosition: me?.position, actedAt: new Date() } })] : []),
            prisma.documentRequest.update({ where: { id: r.id }, data: { status: 'ส่งกลับแก้ไข', revisions: [...revisions, entry] as any } }),
        ]);
        void notifyReturned(r.id, reason, me?.name, req.user!.userId, true);
        res.json({ ok: true, revision: entry.no });
    } catch (e) { fail(res, e, 'ขอแก้ไขเอกสารไม่สำเร็จ'); }
};

/** Undo a revision request that has not been resubmitted yet (the issued document stays as it was). */
export const cancelRevision = async (req: AuthRequest, res: Response) => {
    try {
        const r = await prisma.documentRequest.findUnique({ where: { id: String(req.params.id) } });
        if (!r) return res.status(404).json({ error: 'ไม่พบคำขอเอกสาร' });
        if (r.requestedById !== req.user!.userId && !isAdmin(req)) return res.status(403).json({ error: 'ไม่มีสิทธิ์ยกเลิกการขอแก้ไข' });
        const open = openRevision(r.revisions) as (Revision & { previousFields?: unknown; stepBefore?: any }) | null;
        if (!open) return res.status(400).json({ error: 'ไม่มีการขอแก้ไขค้างอยู่' });
        if (r.status !== 'ส่งกลับแก้ไข') return res.status(400).json({ error: 'ส่งเข้าขั้นอนุมัติแล้ว ยกเลิกไม่ได้' });
        const st = open.stepBefore;
        const stepExists = st?.id ? await prisma.approvalStep.findUnique({ where: { id: st.id }, select: { id: true } }) : null;
        await prisma.$transaction([
            ...(stepExists ? [prisma.approvalStep.update({ where: { id: st.id }, data: { status: st.status, note: st.note, restart: st.restart, actorId: st.actorId, actorName: st.actorName, actorPosition: st.actorPosition, actedAt: st.actedAt } })] : []),
            prisma.documentRequest.update({ where: { id: r.id }, data: { status: 'เสร็จสิ้น', fields: (open.previousFields ?? r.fields) as any, revisions: revisionsOf(r.revisions).slice(0, -1) as any } }),
        ]);
        res.json({ ok: true });
    } catch (e) { fail(res, e, 'ยกเลิกการขอแก้ไขไม่สำเร็จ'); }
};

/** SUPER_ADMIN: render an issued document again with the current layout — same number, date and signatures. */
export const regenerateRequest = async (req: AuthRequest, res: Response) => {
    try {
        if (req.user!.role !== 'SUPER_ADMIN') return res.status(403).json({ error: 'เฉพาะผู้ดูแลระบบ' });
        const r = await prisma.documentRequest.findUnique({ where: { id: String(req.params.id) }, select: { id: true, status: true, resultDocId: true, revisions: true } });
        if (!r) return res.status(404).json({ error: 'ไม่พบคำขอเอกสาร' });
        if (r.status !== 'เสร็จสิ้น' || !r.resultDocId || openRevision(r.revisions)) return res.status(400).json({ error: 'สร้างใหม่ได้เฉพาะเอกสารที่ออกเลขแล้ว' });
        const doc = await reissue(r.id, null, { closeRevision: false });
        res.json({ ok: true, docNo: doc.docNo, filePath: doc.filePath });
    } catch (e) { fail(res, e, 'สร้าง PDF ใหม่ไม่สำเร็จ'); }
};

// ─── Signers and my signature ─────────────────────────────────
export const listSigners = async (req: AuthRequest, res: Response) => {
    try {
        // Signers of the working year (a person who signed last year is not offered this year).
        // With a document type whose signer positions are set, only people in those positions.
        const year = req.user!.year;
        const type = typeof req.query.type === 'string' ? typeId(req.query.type) : '';
        const positions = type ? (await getYearFlow(year)).types[type]?.signerPositions ?? [] : [];
        const select = { position: true, subDepartment: true, department: { select: { name: true } }, user: { select: { id: true, name: true, position: true, signatureUrl: true } } } as const;
        const rows = positions.length
            ? (await prisma.userYear.findMany({ where: { thaiYear: year, access: 'edit', department: { name: { in: positions.map(p => p.unit) } } }, select }))
                .filter(r => positions.some(p => p.unit === r.department?.name && p.position === r.subDepartment))
            : await prisma.userYear.findMany({ where: { thaiYear: year, access: 'edit', permissions: { has: 'documents.sign' } }, select });
        rows.sort((a, b) => a.user.name.localeCompare(b.user.name, 'th'));
        res.json(rows.map(r => ({ id: r.user.id, name: r.user.name, position: r.position ?? r.user.position, department: r.department?.name ?? null, hasSignature: !!r.user.signatureUrl })));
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

// ─── Approval set-up per year (SUPER_ADMIN edits; everyone signed in may read their year) ───
const yearParam = (req: AuthRequest) => {
    const y = parseInt(String(req.query.year ?? req.body?.year ?? ''), 10);
    return Number.isFinite(y) && y > 2400 && y < 2700 ? y : req.user!.year;
};

async function flowPayload(year: number) {
    const [flow, units, savedRows, people] = await Promise.all([
        getYearFlow(year),
        prisma.department.findMany({
            where: { thaiYear: year, isActive: true },
            orderBy: [{ order: 'asc' }, { name: 'asc' }],
            select: { name: true, subDepartments: { where: { isActive: true }, orderBy: [{ order: 'asc' }, { createdAt: 'asc' }], select: { name: true } } },
        }),
        prisma.siteSetting.findMany({ where: { key: { startsWith: 'docflowConfig:' } }, select: { key: true } }),
        // everyone working in the year — for steps set to a named person
        prisma.userYear.findMany({
            where: { thaiYear: year },
            select: { access: true, position: true, subDepartment: true, permissions: true, department: { select: { name: true } }, user: { select: { id: true, name: true, role: true, position: true, signatureUrl: true } } },
        }),
    ]);
    const approvalPerms = new Set(['documents.sign', ...Object.values(ROLE_PERMISSION)]);
    const supers = await prisma.user.findMany({ where: { role: 'SUPER_ADMIN' }, select: { id: true, name: true, position: true, signatureUrl: true } });
    return {
        year,
        saved: flow.saved,
        config: { types: flow.types, unitHeads: flow.unitHeads },
        defaults: DEFAULT_TYPES,
        types: Object.entries(DOC_TYPES).map(([id, label]) => ({ id, label })),
        roles: STEP_ROLES.filter(r => r !== 'unit_head').map(role => ({ role, label: ROLE_LABEL[role], defaultTitle: DEFAULT_TITLE[role], permission: ROLE_PERMISSION[role] })),
        /** the year's structure: units and their positions */
        units: units.map(u => ({ name: u.name, positions: u.subDepartments.map(s => s.name) })),
        /** people of the year who can be named on a step, with their unit, position and approval rights */
        people: [
            ...people.filter(p => p.user.name.trim()).map(p => ({
                id: p.user.id, name: p.user.name.trim(), unit: p.department?.name ?? null,
                position: p.position || p.subDepartment || p.user.position || null,
                viewOnly: p.access === 'view', hasSignature: !!p.user.signatureUrl, superAdmin: p.user.role === 'SUPER_ADMIN',
                rights: p.access === 'view' ? [] : p.permissions.filter(x => approvalPerms.has(x) || x === 'all'),
            })),
            // super admins work in every year even without a row for it
            ...supers.filter(s => !people.some(p => p.user.id === s.id)).map(s => ({
                id: s.id, name: s.name.trim(), unit: null, position: s.position, viewOnly: false, hasSignature: !!s.signatureUrl, superAdmin: true, rights: ['all'],
            })),
        ].sort((a, b) => a.name.localeCompare(b.name, 'th')),
        /** years that have their own settings (to copy from) */
        savedYears: savedRows.map(r => parseInt(r.key.split(':')[1], 10)).filter(Number.isFinite).sort((a, b) => b - a),
    };
}

export const getFlowSettings = async (req: AuthRequest, res: Response) => {
    try {
        // others always get their working year; only the super admin may look at another year
        const year = req.user?.role === 'SUPER_ADMIN' ? yearParam(req) : req.user!.year;
        res.json(await flowPayload(year));
    } catch (e) { fail(res, e, 'โหลดการตั้งค่าการอนุมัติไม่สำเร็จ'); }
};

export const saveFlowSettings = async (req: AuthRequest, res: Response) => {
    try {
        if (req.user?.role !== 'SUPER_ADMIN') return res.status(403).json({ error: 'เฉพาะผู้ดูแลระบบสูงสุด (Super Admin) เท่านั้น' });
        const year = yearParam(req);
        if (req.body?.reset === true) await resetYearFlow(year);
        else {
            const r = await saveYearFlow(year, req.body?.config);
            if ('error' in r) return res.status(400).json({ error: r.error });
        }
        res.json(await flowPayload(year));
    } catch (e) { fail(res, e, 'บันทึกการตั้งค่าการอนุมัติไม่สำเร็จ'); }
};
