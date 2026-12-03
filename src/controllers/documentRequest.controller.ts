import { unknownNameMessage, unknownUserNames } from '../lib/user-directory';
import { SIGNER_FLOW, chainOf, openRevision } from '../lib/docflow';
import { Response } from 'express';
import { prisma } from '../lib/prisma';
import { AuthRequest } from '../middleware/auth.middleware';
import { collectStorageUrls, deleteUnreferencedFiles } from '../lib/storage-cleanup';
import { yearFor } from '../lib/year-access';
import { hasPermission } from '../config/permissions.config';
import { notifyDocNewDirect } from '../lib/doc-notify';
import { typeId } from '../lib/pdf/templates';

/** Document managers (documents.edit) handle every request; others only their own. */
const isDocManager = (req: AuthRequest) => req.user?.role === 'SUPER_ADMIN' || hasPermission(req.user?.permissions ?? [], 'documents.edit');
async function ownOrManage(req: AuthRequest, id: string) {
    const r = await prisma.documentRequest.findUnique({ where: { id }, select: { requestedById: true } });
    if (!r) return 'missing' as const;
    return isDocManager(req) || (!!r.requestedById && r.requestedById === req.user?.userId) ? 'ok' as const : 'denied' as const;
}
// Removed unused doc-utils as createDocument logic handles numbering

export const getDocumentRequests = async (req: AuthRequest, res: Response) => {
    try {
        const { year } = req.query;
        const user = req.user;
        const where: any = {};
        
        if (year && !isNaN(parseInt(year as string))) {
            where.thaiYear = parseInt(year as string);
        }

        // Only the super admin and document staff (documents.edit) see everyone's requests
        if (user && user.role !== 'SUPER_ADMIN' && !hasPermission(user.permissions ?? [], 'documents.edit')) {
            where.requestedById = user.userId;
        }

        const requests = await prisma.documentRequest.findMany({
            where,
            include: { resultDoc: true },
            orderBy: { createdAt: 'desc' }
        });
        
        return res.json(requests);
    } catch (error) {
        console.error("Error fetching document requests:", error);
        return res.status(500).json({ 
            error: "Failed to fetch document requests"
        });
    }
};

/** The project leader of a request must be a system user (an unchanged old typed name may stay). */
async function leaderProblem(fields: any, beforeFields: any): Promise<string | null> {
    const leader = typeof fields?.leaderName === 'string' ? fields.leaderName.trim() : '';
    if (!leader) return null;
    const previous = typeof beforeFields?.leaderName === 'string' ? beforeFields.leaderName.trim() : '';
    if (leader === previous) return null;
    const unknown = await unknownUserNames([leader]);
    return unknown.length ? unknownNameMessage(unknown) : null;
}

export const createDocumentRequest = async (req: AuthRequest, res: Response) => {
    try {
        const { requestType, department, requestedBy, fields, thaiYear } = req.body;
        const user = req.user;
        const badLeader = await leaderProblem(fields, null);
        if (badLeader) return res.status(400).json({ error: badLeader });
        
        const newRequest = await prisma.documentRequest.create({
            data: {
                requestType,
                department,
                requestedBy, // The display name
                requestedById: user?.userId, // The unique identifier
                fields: fields || {},
                thaiYear: yearFor(req, thaiYear)
            }
        });
        
        // types the secretary issues directly: tell document staff (the others notify on submit)
        const type = typeId(newRequest.requestType);
        if (!SIGNER_FLOW.has(type) && !(await chainOf(type, newRequest.thaiYear))) void notifyDocNewDirect(newRequest.id, user?.userId);
        return res.status(201).json(newRequest);
    } catch (error) {
        console.error("Error creating document request:", error);
        return res.status(500).json({ error: "Failed to create document request" });
    }
};

export const updateDocumentRequest = async (req: AuthRequest, res: Response) => {
    try {
        const id = req.params.id as string;
        const { requestType, department, requestedBy, fields, status, resultDocId } = req.body;
        const access = await ownOrManage(req, id);
        if (access === 'missing') return res.status(404).json({ error: 'ไม่พบคำขอ' });
        if (access === 'denied') return res.status(403).json({ error: 'แก้ไขได้เฉพาะคำขอของตัวเอง' });
        // status and the result file are set by document managers only
        if ((status !== undefined || resultDocId !== undefined) && !isDocManager(req)) {
            return res.status(403).json({ error: 'เปลี่ยนสถานะหรือไฟล์ผลลัพธ์ได้เฉพาะผู้มีสิทธิ์จัดการเอกสาร' });
        }

        const before = fields
            ? await prisma.documentRequest.findUnique({ where: { id }, select: { fields: true, revisions: true } })
            : null;
        const badLeader = await leaderProblem(fields, before?.fields);
        if (badLeader) return res.status(400).json({ error: badLeader });

        const updatedRequest = await prisma.documentRequest.update({
            where: { id: id as string },
            data: {
                ...(requestType && { requestType }),
                ...(department && { department }),
                ...(requestedBy && { requestedBy }),
                ...(fields && { fields }),
                ...(status && { status }),
                ...(resultDocId !== undefined && { resultDocId })
            }
        });

        // during a revision the old fields may be restored (cancel), so their files stay
        if (before && !openRevision(before.revisions)) {
            const stillUsed = new Set(collectStorageUrls(updatedRequest.fields));
            const dropped = collectStorageUrls(before.fields).filter(url => !stillUsed.has(url));
            if (dropped.length > 0) await deleteUnreferencedFiles(dropped);
        }

        return res.json(updatedRequest);
    } catch (error) {
        console.error("Error updating document request:", error);
        return res.status(500).json({ 
            error: "Failed to update document request"
        });
    }
};

export const deleteDocumentRequest = async (req: AuthRequest, res: Response) => {
    try {
        const id = req.params.id as string;
        const access = await ownOrManage(req, id);
        if (access === 'missing') return res.status(404).json({ error: 'ไม่พบคำขอ' });
        if (access === 'denied') return res.status(403).json({ error: 'ลบได้เฉพาะคำขอของตัวเอง' });
        const deleted = await prisma.documentRequest.delete({
            where: { id: id as string }
        });
        const oldPdfs = Array.isArray(deleted.revisions) ? (deleted.revisions as any[]).map(v => v?.previousPdf).filter((u): u is string => typeof u === 'string') : [];
        await deleteUnreferencedFiles([deleted.pdfPath, ...oldPdfs, ...collectStorageUrls(deleted.fields)]);
        return res.json({ message: "Document request deleted successfully" });
    } catch (error) {
        console.error("Error deleting document request:", error);
        return res.status(500).json({ error: "Failed to delete document request" });
    }
};
