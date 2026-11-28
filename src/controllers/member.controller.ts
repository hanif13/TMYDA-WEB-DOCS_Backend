import { Request, Response } from 'express';
import { prisma } from '../lib/prisma';
import { uploadFile } from '../lib/file-storage';
import { deleteUnreferencedFiles } from '../lib/storage-cleanup';
import path from 'path';
import bcrypt from 'bcryptjs';
import { mail } from '../lib/site-mail';
import { readSettings } from './site.controller';
import { validateFee } from '../lib/member-application';
import { removeFiles, signedDownloadUrl } from '../lib/file-storage';

const accountSelect = { select: { id: true, email: true, status: true, lastLoginAt: true, mustChangePassword: true, emailVerifiedAt: true } };

// ─── PUBLIC: Register a new member (No Auth Required) ─────────
export const registerMember = async (req: Request, res: Response) => {
    try {
        const {
            // 1. ข้อมูลส่วนตัว
            fullName,
            nickname,
            birthDate,
            age,
            bloodType,
            // 2. ข้อมูลติดต่อ
            address,
            phoneNumber,
            email,
            facebook,
            lineId,
            emergencyContact,
            // 3. การศึกษา
            education,
            institution,
            fieldOfStudy,
            // 4. อาชีพ/ข้อมูลครอบครัว
            occupation,
            workplace,
            workProvince,
            maritalStatus,
            childrenBoys,
            childrenGirls,
            childrenAges,
            // 5. ความเกี่ยวข้องกับกลุ่มองค์กร
            knowFrom,
            activities,
            // 6. ข้อมูลเพิ่มเติม
            skills,
            interests
        } = req.body;

        // Validate required fields
        if (!fullName || !phoneNumber) {
            return res.status(400).json({ 
                error: 'กรุณากรอกข้อมูลที่จำเป็น (ชื่อ-สกุล, เบอร์โทร)' 
            });
        }

        // Parse activities if it's a string (from FormData)
        let parsedActivities = activities;
        if (typeof activities === 'string') {
            try {
                parsedActivities = JSON.parse(activities);
            } catch {
                parsedActivities = null;
            }
        }

        // Handle photo upload to Supabase Storage
        let photoUrl: string | null = null;
        const file = (req as any).file as Express.Multer.File | undefined;
        if (file) {
            const ext = path.extname(file.originalname);
            const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1e9);
            const fileName = `member-${uniqueSuffix}${ext}`;

            try {
                photoUrl = await uploadFile(`members/${fileName}`, file.buffer, file.mimetype);
            } catch (error) {
                console.error('Upload error for member photo:', error);
                // Don't fail the whole registration, just skip the photo
            }
        }

        const member = await prisma.member.create({
            data: {
                fullName,
                nickname: nickname || null,
                birthDate: birthDate ? new Date(birthDate) : null,
                age: age ? parseInt(age) : null,
                bloodType: bloodType || null,
                address: address || null,
                phoneNumber,
                email: email || null,
                facebook: facebook || null,
                lineId: lineId || null,
                emergencyContact: emergencyContact || null,
                education: education || null,
                institution: institution || null,
                fieldOfStudy: fieldOfStudy || null,
                occupation: occupation || null,
                workplace: workplace || null,
                workProvince: workProvince || null,
                maritalStatus: maritalStatus || null,
                childrenBoys: childrenBoys != null ? parseInt(childrenBoys) : null,
                childrenGirls: childrenGirls != null ? parseInt(childrenGirls) : null,
                childrenAges: childrenAges || null,
                knowFrom: knowFrom || null,
                activities: parsedActivities || null,
                skills: skills || null,
                interests: interests || null,
                photoUrl,
                status: 'รอตรวจสอบ'
            }
        });

        return res.status(201).json({ 
            message: 'สมัครสมาชิกสำเร็จ',
            member 
        });
    } catch (error) {
        console.error('Error registering member:', error);
        return res.status(500).json({ error: 'เกิดข้อผิดพลาดในการสมัครสมาชิก' });
    }
};

// ─── PROTECTED: Get all members with search, filter, pagination ─────
export const getMembers = async (req: Request, res: Response) => {
    try {
        const { 
            search, 
            status, 
            province, 
            page = '1', 
            limit = '20' 
        } = req.query;

        const pageNum = parseInt(page as string) || 1;
        const limitNum = parseInt(limit as string) || 20;
        const skip = (pageNum - 1) * limitNum;

        const where: any = {};

        if (search) {
            const searchStr = search as string;
            where.OR = [
                { fullName: { contains: searchStr, mode: 'insensitive' } },
                { nickname: { contains: searchStr, mode: 'insensitive' } },
                { phoneNumber: { contains: searchStr } },
                { email: { contains: searchStr, mode: 'insensitive' } },
            ];
        }

        if (status) {
            where.status = status as string;
        }
        if (req.query.slips === 'pending') where.payments = { some: { status: 'pending' } };

        if (province) {
            where.workProvince = province as string;
        }

        const [members, total] = await Promise.all([
            prisma.member.findMany({
                where,
                orderBy: { createdAt: 'desc' },
                skip,
                take: limitNum,
                include: { account: accountSelect, payments: { select: { amount: true, paidAt: true, status: true }, orderBy: { paidAt: 'desc' }, take: 1 }, _count: { select: { payments: { where: { status: 'pending' } } } } },
            }),
            prisma.member.count({ where })
        ]);

        return res.json({
            members,
            pagination: {
                page: pageNum,
                limit: limitNum,
                total,
                totalPages: Math.ceil(total / limitNum)
            }
        });
    } catch (error) {
        console.error('Error fetching members:', error);
        return res.status(500).json({ error: 'เกิดข้อผิดพลาดในการดึงข้อมูลสมาชิก' });
    }
};

// ─── PROTECTED: Get member stats ─────────────────────────────────
export const getMemberStats = async (req: Request, res: Response) => {
    try {
        const [total, pending, approved, rejected, pendingSlips] = await Promise.all([
            prisma.member.count(),
            prisma.member.count({ where: { status: 'รอตรวจสอบ' } }),
            prisma.member.count({ where: { status: 'อนุมัติ' } }),
            prisma.member.count({ where: { status: 'ไม่อนุมัติ' } }),
            prisma.memberPayment.count({ where: { status: 'pending' } }),
        ]);

        return res.json({
            total,
            pending,
            approved,
            rejected,
            pendingSlips,
        });
    } catch (error) {
        console.error('Error fetching member stats:', error);
        return res.status(500).json({ error: 'เกิดข้อผิดพลาดในการดึงสถิติ' });
    }
};

// ─── PROTECTED: Get member by ID ─────────────────────────────────
export const getMemberById = async (req: Request, res: Response) => {
    try {
        const { id } = req.params;

        const member = await prisma.member.findUnique({
            where: { id: id as string },
            include: { account: accountSelect, payments: { orderBy: { paidAt: 'desc' } } },
        });

        if (!member) {
            return res.status(404).json({ error: 'ไม่พบข้อมูลสมาชิก' });
        }

        return res.json(member);
    } catch (error) {
        console.error('Error fetching member:', error);
        return res.status(500).json({ error: 'เกิดข้อผิดพลาดในการดึงข้อมูลสมาชิก' });
    }
};

// ─── PROTECTED: Update member status ─────────────────────────────
export const updateMemberStatus = async (req: Request, res: Response) => {
    try {
        const { id } = req.params;
        const { status, note } = req.body;

        const validStatuses = ['รอตรวจสอบ', 'อนุมัติ', 'ไม่อนุมัติ', 'ยกเลิก'];
        if (!validStatuses.includes(status)) {
            return res.status(400).json({ error: 'สถานะไม่ถูกต้อง' });
        }

        const before = await prisma.member.findUnique({ where: { id: id as string }, include: { account: true } });
        if (!before) return res.status(404).json({ error: 'ไม่พบข้อมูลสมาชิก' });
        const member = await prisma.member.update({
            where: { id: id as string },
            data: {
                status,
                ...(note !== undefined && { note })
            }
        });

        // The web 1 login follows the register decision (only once the email is verified).
        const acc = before.account;
        if (acc && acc.status !== 'unverified' && before.status !== status) {
            const who = (req as any).user?.name || (req as any).user?.username || null;
            if (status === 'อนุมัติ' && acc.status !== 'approved' && acc.status !== 'suspended') { // pending, rejected or cancelled
                const m = await prisma.siteMember.update({ where: { id: acc.id }, data: { status: 'approved', reviewedAt: new Date(), reviewedBy: who, reviewNote: null } });
                await mail.approved(m, ((await readSettings()).membership as any)?.approvedMessage ?? '');
            } else if (status === 'ไม่อนุมัติ' && acc.status !== 'rejected') {
                const m = await prisma.siteMember.update({ where: { id: acc.id }, data: { status: 'rejected', reviewedAt: new Date(), reviewedBy: who, reviewNote: note || null } });
                await mail.rejected(m, note || '');
            } else if (status === 'ยกเลิก' && acc.status !== 'cancelled') {
                const m = await prisma.siteMember.update({ where: { id: acc.id }, data: { status: 'cancelled', reviewedAt: new Date(), reviewedBy: who, reviewNote: note || null, tokenVersion: { increment: 1 } } });
                await mail.cancelled(m, note || '', true);
            } else if (status === 'รอตรวจสอบ' && acc.status !== 'pending') {
                await prisma.siteMember.update({ where: { id: acc.id }, data: { status: 'pending' } });
            }
        }

        return res.json(member);
    } catch (error) {
        console.error('Error updating member status:', error);
        return res.status(500).json({ error: 'เกิดข้อผิดพลาดในการอัปเดตสถานะ' });
    }
};

// ─── PROTECTED: Delete member ────────────────────────────────────
export const deleteMember = async (req: Request, res: Response) => {
    try {
        const { id } = req.params;
        await prisma.siteMember.deleteMany({ where: { memberId: id as string } }); // the web 1 login goes with the record
        const deleted = await prisma.member.delete({ where: { id: id as string } });
        await deleteUnreferencedFiles([deleted.photoUrl]);
        return res.status(204).send();
    } catch (error) {
        console.error('Error deleting member:', error);
        return res.status(500).json({ error: 'เกิดข้อผิดพลาดในการลบข้อมูลสมาชิก' });
    }
};

// ─── Fees, payments and the web 1 login (กลุ่มงานสมาชิก) ─────────
const who = (req: Request) => (req as any).user?.name || (req as any).user?.username || null;

/** PUT /api/members/:id/fee  { memberType, monthlyFee } */
export const updateMemberFee = async (req: Request, res: Response) => {
    try {
        const f = validateFee(req.body.memberType, req.body.monthlyFee);
        if ('error' in f) return res.status(400).json({ error: f.error });
        res.json(await prisma.member.update({ where: { id: String(req.params.id) }, data: f }));
    } catch (e) { console.error(e); res.status(500).json({ error: 'บันทึกค่าบำรุงไม่สำเร็จ' }); }
};

/** POST /api/members/:id/payments  { amount, months, periodStart (YYYY-MM), paidAt (YYYY-MM-DD), method, note } */
export const addMemberPayment = async (req: Request, res: Response) => {
    try {
        const amount = parseInt(String(req.body.amount), 10);
        const months = parseInt(String(req.body.months ?? 1), 10);
        if (!Number.isFinite(amount) || amount <= 0 || amount > 1_000_000) return res.status(400).json({ error: 'จำนวนเงินไม่ถูกต้อง' });
        if (!Number.isFinite(months) || months < 1 || months > 120) return res.status(400).json({ error: 'จำนวนเดือนไม่ถูกต้อง' });
        const paid = String(req.body.paidAt || '');
        const paidAt = /^\d{4}-\d{2}-\d{2}$/.test(paid) ? new Date(`${paid}T12:00:00+07:00`) : new Date();
        const period = String(req.body.periodStart || '');
        const periodStart = /^\d{4}-\d{2}$/.test(period) ? new Date(`${period}-01T00:00:00+07:00`) : null;
        const member = await prisma.member.findUnique({ where: { id: String(req.params.id) } });
        if (!member) return res.status(404).json({ error: 'ไม่พบข้อมูลสมาชิก' });
        const p = await prisma.memberPayment.create({
            data: {
                memberId: member.id, amount, months, paidAt, periodStart,
                method: String(req.body.method || '').trim().slice(0, 40) || null,
                note: String(req.body.note || '').trim().slice(0, 300) || null,
                recordedBy: who(req),
            },
        });
        res.status(201).json(p);
    } catch (e) { console.error(e); res.status(500).json({ error: 'บันทึกการชำระไม่สำเร็จ' }); }
};

export const deleteMemberPayment = async (req: Request, res: Response) => {
    try {
        const p = await prisma.memberPayment.findFirst({ where: { id: String(req.params.paymentId), memberId: String(req.params.id) } });
        if (!p) return res.status(404).json({ error: 'ไม่พบรายการ' });
        await prisma.memberPayment.delete({ where: { id: p.id } });
        if (p.slipPath) await removeFiles([p.slipPath]);
        res.status(204).send();
    } catch (e) { console.error(e); res.status(500).json({ error: 'ลบรายการไม่สำเร็จ' }); }
};

/**
 * POST /api/members/:id/account — create the web 1 login for an approved register record.
 * Login = the record's email, first password = its phone number (digits); the member must set a new one.
 */
export const createMemberAccount = async (req: Request, res: Response) => {
    try {
        const member = await prisma.member.findUnique({ where: { id: String(req.params.id) }, include: { account: true } });
        if (!member) return res.status(404).json({ error: 'ไม่พบข้อมูลสมาชิก' });
        if (member.account) return res.status(409).json({ error: 'สมาชิกคนนี้มีบัญชีเว็บไซต์แล้ว' });
        if (member.status !== 'อนุมัติ') return res.status(400).json({ error: 'สร้างบัญชีได้เฉพาะสมาชิกที่อนุมัติแล้ว' });
        const email = (member.email || '').trim().toLowerCase();
        const phone = (member.phoneNumber || '').replace(/\D/g, '');
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) return res.status(400).json({ error: 'ข้อมูลสมาชิกไม่มีอีเมลที่ใช้ได้' });
        if (phone.length < 9) return res.status(400).json({ error: 'ข้อมูลสมาชิกไม่มีเบอร์โทรที่ใช้เป็นรหัสผ่านเริ่มต้นได้' });
        if (await prisma.siteMember.findUnique({ where: { email } })) return res.status(409).json({ error: 'อีเมลนี้มีบัญชีเว็บไซต์อยู่แล้ว' });
        const now = new Date();
        const acc = await prisma.siteMember.create({
            data: {
                email, passwordHash: await bcrypt.hash(phone, 10), name: member.fullName, phone, province: member.workProvince, birthdate: member.birthDate,
                status: 'approved', emailVerifiedAt: now, submittedAt: member.createdAt, reviewedAt: now, reviewedBy: who(req),
                memberId: member.id, mustChangePassword: true, accepted: ['ข้อบังคับองค์กร'],
            },
            select: accountSelect.select,
        });
        res.status(201).json(acc);
    } catch (e) { console.error(e); res.status(500).json({ error: 'สร้างบัญชีไม่สำเร็จ' }); }
};

/** GET /api/members/:id/payments/:paymentId/slip — the slip image (private; short-lived link). */
export const memberPaymentSlip = async (req: Request, res: Response) => {
    try {
        const p = await prisma.memberPayment.findFirst({ where: { id: String(req.params.paymentId), memberId: String(req.params.id) } });
        // slips live one level deeper than public files (member-slips/<memberId>/<file>), so the public /files route cannot serve them
        if (!p?.slipPath || !/^member-slips\/[0-9a-f-]{36}\/[A-Za-z0-9._-]+$/.test(p.slipPath)) return res.status(404).json({ error: 'ไม่พบสลิป' });
        res.set('Cache-Control', 'private, no-store');
        res.json({ url: await signedDownloadUrl(p.slipPath, 300) });
    } catch (e) { console.error(e); res.status(500).json({ error: 'เปิดสลิปไม่สำเร็จ' }); }
};

/** POST /api/members/:id/payments/:paymentId/review  { action: 'confirm' | 'reject', reason? } */
export const reviewMemberPayment = async (req: Request, res: Response) => {
    try {
        const action = String(req.body.action);
        if (action !== 'confirm' && action !== 'reject') return res.status(400).json({ error: 'คำสั่งไม่ถูกต้อง' });
        const reason = String(req.body.reason || '').trim().slice(0, 300);
        if (action === 'reject' && !reason) return res.status(400).json({ error: 'กรุณาระบุเหตุผล (สมาชิกจะเห็นข้อความนี้)' });
        const p = await prisma.memberPayment.findFirst({ where: { id: String(req.params.paymentId), memberId: String(req.params.id) } });
        if (!p) return res.status(404).json({ error: 'ไม่พบรายการ' });
        if (p.status !== 'pending') return res.status(400).json({ error: 'รายการนี้ตรวจสอบไปแล้ว' });
        const amount = req.body.amount !== undefined ? parseInt(String(req.body.amount), 10) : p.amount; // the team may correct the amount from the slip
        if (!Number.isFinite(amount) || amount <= 0) return res.status(400).json({ error: 'จำนวนเงินไม่ถูกต้อง' });
        res.json(await prisma.memberPayment.update({
            where: { id: p.id },
            data: { status: action === 'confirm' ? 'confirmed' : 'rejected', amount, reviewedAt: new Date(), reviewedBy: who(req), rejectReason: action === 'reject' ? reason : null },
        }));
    } catch (e) { console.error(e); res.status(500).json({ error: 'บันทึกผลไม่สำเร็จ' }); }
};
