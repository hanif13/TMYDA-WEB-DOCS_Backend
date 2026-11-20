import { Request, Response } from 'express';
import { AuthRequest } from '../middleware/auth.middleware';
import { prisma } from '../lib/prisma';
import { uploadFile } from '../lib/file-storage';
import { deleteUnreferencedFiles } from '../lib/storage-cleanup';
import { yearFor } from '../lib/year-access';

export const getCommitteeMembers = async (req: Request, res: Response) => {
    try {
        const { year } = req.query;
        let where: any = {};
        
        if (year) {
            where.thaiYear = parseInt(year.toString());
        }

        const members = await prisma.committeeMember.findMany({
            where,
            include: { department: true },
            orderBy: { order: 'asc' }
        });
        return res.json(members);
    } catch (error) {
        console.error("Error fetching committee members:", error);
        return res.status(500).json({ error: "Failed to fetch committee members" });
    }
};

export const createCommitteeMember = async (req: AuthRequest, res: Response) => {
    try {
        const { name, position, role, departmentId, phoneNumber, email, occupation, order, thaiYear } = req.body;
        const file = req.file;

        let photoUrl = "";
        if (file) {
            const extension = file.originalname.split('.').pop() || 'tmp';
            const fileName = `comm-${Date.now()}-${Math.round(Math.random() * 1e9)}.${extension}`;
            const publicUrl = await uploadFile(`committees/${fileName}`, file.buffer, file.mimetype);
            photoUrl = publicUrl;
        }

        const newMember = await prisma.committeeMember.create({
            data: {
                name,
                position: position || role || "",
                departmentId,
                phoneNumber: phoneNumber || null,
                email: email || null,
                occupation: occupation || null,
                order: order ? parseInt(order.toString()) : 0,
                photoUrl,
                thaiYear: yearFor(req, thaiYear)
            },
            include: { department: true }
        });
        
        return res.status(201).json(newMember);
    } catch (error) {
        console.error("Error creating committee member:", error);
        return res.status(500).json({ error: "Failed to create committee member" });
    }
};

export const updateCommitteeMember = async (req: AuthRequest, res: Response) => {
    try {
        const id = req.params.id as string;
        const { name, position, role, departmentId, phoneNumber, email, occupation, order } = req.body;
        const file = req.file;

        let updateData: any = {};
        if (name) updateData.name = name;
        if (position || role) updateData.position = position || role;
        if (departmentId) updateData.departmentId = departmentId;
        if (phoneNumber !== undefined) updateData.phoneNumber = phoneNumber;
        if (email !== undefined) updateData.email = email;
        if (occupation !== undefined) updateData.occupation = occupation;
        if (order !== undefined) updateData.order = parseInt(order.toString());
        if (req.body.thaiYear !== undefined) updateData.thaiYear = yearFor(req, req.body.thaiYear);

        let replacedPhotoUrl: string | null = null;
        if (file) {
            const prev = await prisma.committeeMember.findUnique({ where: { id }, select: { photoUrl: true } });
            replacedPhotoUrl = prev?.photoUrl || null;
            const extension = file.originalname.split('.').pop() || 'tmp';
            const fileName = `comm-${Date.now()}-${Math.round(Math.random() * 1e9)}.${extension}`;
            const publicUrl = await uploadFile(`committees/${fileName}`, file.buffer, file.mimetype);
            updateData.photoUrl = publicUrl;
        }

        const updatedMember = await prisma.committeeMember.update({
            where: { id },
            data: updateData,
            include: { department: true }
        });

        if (replacedPhotoUrl) await deleteUnreferencedFiles([replacedPhotoUrl]);

        return res.json(updatedMember);
    } catch (error) {
        console.error("Error updating committee member:", error);
        return res.status(500).json({ error: "Failed to update committee member" });
    }
};

export const deleteCommitteeMember = async (req: Request, res: Response) => {
    try {
        const id = req.params.id as string;
        const deleted = await prisma.committeeMember.delete({ where: { id } });
        await deleteUnreferencedFiles([deleted.photoUrl]);
        return res.status(204).send();
    } catch (error) {
        console.error("Error deleting committee member:", error);
        return res.status(500).json({ error: "Failed to delete committee member" });
    }
};

export const createCommitteeBulk = async (req: AuthRequest, res: Response) => {
    try {
        const { committees } = req.body;
        
        if (!Array.isArray(committees)) {
            return res.status(400).json({ error: "Invalid data format" });
        }

        const result = await prisma.committeeMember.createMany({
            data: committees.map((comm: any) => ({
                name: comm.name,
                position: comm.position || comm.role || "",
                departmentId: comm.departmentId,
                phoneNumber: comm.phoneNumber || null,
                email: comm.email || null,
                photoUrl: comm.photoUrl || comm.imageUrl || "",
                order: comm.order || 0,
                thaiYear: yearFor(req, comm.thaiYear)
            }))
        });

        return res.status(201).json({ message: "Imported successfully", count: result.count });
    } catch (error) {
        console.error("Error bulk creating committee members:", error);
        return res.status(500).json({ error: "Failed to import committee members" });
    }
};

export const reorderCommitteeMembers = async (req: Request, res: Response) => {
    try {
        const { orders } = req.body; // Array of { id, order, departmentId? }
        
        if (!Array.isArray(orders)) {
            return res.status(400).json({ error: "Invalid orders format" });
        }

        await prisma.$transaction(
            orders.map((item: { id: string, order: number, departmentId?: string }) => 
                prisma.committeeMember.update({
                    where: { id: item.id },
                    data: { 
                        order: item.order,
                        departmentId: item.departmentId
                    }
                })
            )
        );

        return res.json({ message: "Reordered successfully" });
    } catch (error) {
        console.error("Error reordering committee members:", error);
        return res.status(500).json({ error: "Failed to reorder committee members" });
    }
};
