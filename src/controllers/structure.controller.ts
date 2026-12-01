import { Response } from 'express';
import { AuthRequest } from '../middleware/auth.middleware';
import { prisma } from '../lib/prisma';
import { yearFor } from '../lib/year-access';
import { syncSubDepts, subUsage, deptUsage } from '../lib/structure';

const fail = (res: Response, e: unknown, msg: string) => { console.error(msg, e); return res.status(500).json({ error: msg }); };

/** GET /api/departments/structure — the working year's tree (active and inactive) with what is attached to each node. */
export const getStructure = async (req: AuthRequest, res: Response) => {
    try {
        const year = yearFor(req, req.query.year);
        const depts = await prisma.department.findMany({
            where: { thaiYear: year, isCommitteeOnly: false },
            orderBy: [{ order: 'asc' }, { name: 'asc' }],
            include: { subDepartments: { orderBy: [{ order: 'asc' }, { createdAt: 'asc' }] } },
        });
        const out = [];
        for (const d of depts) {
            out.push({
                id: d.id, name: d.name, isActive: d.isActive, order: d.order, thaiYear: d.thaiYear,
                usage: await deptUsage(d),
                subDepartments: await Promise.all(d.subDepartments.map(async s => ({ id: s.id, name: s.name, isActive: s.isActive, order: s.order, usage: await subUsage(d, s.name) }))),
            });
        }
        return res.json({ year, departments: out });
    } catch (e) { return fail(res, e, 'Failed to load structure'); }
};

/** PATCH /api/departments/:id/active { isActive } */
export const setDepartmentActive = async (req: AuthRequest, res: Response) => {
    try {
        const d = await prisma.department.update({ where: { id: String(req.params.id) }, data: { isActive: req.body.isActive === true } });
        return res.json(d);
    } catch (e) { return fail(res, e, 'Failed to update department'); }
};

/** DELETE /api/departments/:id/strict — only when nothing is attached; otherwise 409 with the counts (deactivate instead). */
export const deleteDepartmentStrict = async (req: AuthRequest, res: Response) => {
    try {
        const d = await prisma.department.findUnique({ where: { id: String(req.params.id) } });
        if (!d) return res.status(404).json({ error: 'ไม่พบหน่วยงาน' });
        const usage = await deptUsage(d);
        if (usage.total > 0) return res.status(409).json({ error: 'มีข้อมูลผูกกับหน่วยงานนี้อยู่ ลบไม่ได้ ให้ปิดใช้งานแทน', usage });
        await prisma.department.delete({ where: { id: d.id } });
        return res.status(204).send();
    } catch (e) { return fail(res, e, 'Failed to delete department'); }
};

/** POST /api/departments/:id/sub-departments { name } */
export const addSubDepartment = async (req: AuthRequest, res: Response) => {
    try {
        const name = String(req.body.name ?? '').trim();
        if (!name) return res.status(400).json({ error: 'กรุณากรอกชื่อหน่วยงานย่อย' });
        const deptId = String(req.params.id);
        const dup = await prisma.subDepartment.findUnique({ where: { departmentId_name: { departmentId: deptId, name } } });
        if (dup) return res.status(409).json({ error: 'มีหน่วยงานย่อยชื่อนี้แล้ว' });
        const last = await prisma.subDepartment.findFirst({ where: { departmentId: deptId }, orderBy: { order: 'desc' } });
        const sub = await prisma.subDepartment.create({ data: { departmentId: deptId, name, order: (last?.order ?? -1) + 1 } });
        await syncSubDepts(deptId);
        return res.status(201).json(sub);
    } catch (e) { return fail(res, e, 'Failed to add sub-department'); }
};

/** PUT /api/departments/sub-departments/:subId { name?, isActive?, order?, departmentId? } — a rename also renames it on projects/people of that year. */
export const updateSubDepartment = async (req: AuthRequest, res: Response) => {
    try {
        const sub = await prisma.subDepartment.findUnique({ where: { id: String(req.params.subId) }, include: { department: true } });
        if (!sub) return res.status(404).json({ error: 'ไม่พบหน่วยงานย่อย' });
        const { name, isActive, order, departmentId } = req.body;
        const newName = name !== undefined ? String(name).trim() : sub.name;
        if (!newName) return res.status(400).json({ error: 'กรุณากรอกชื่อหน่วยงานย่อย' });
        const targetDept = departmentId && departmentId !== sub.departmentId
            ? await prisma.department.findUnique({ where: { id: String(departmentId) } }) : sub.department;
        if (!targetDept || targetDept.thaiYear !== sub.department.thaiYear) return res.status(400).json({ error: 'ย้ายได้เฉพาะภายในปีเดียวกัน' });
        const clash = await prisma.subDepartment.findFirst({ where: { departmentId: targetDept.id, name: newName, NOT: { id: sub.id } } });
        if (clash) return res.status(409).json({ error: 'มีหน่วยงานย่อยชื่อนี้ในหน่วยงานปลายทางแล้ว' });

        await prisma.$transaction(async tx => {
            await tx.subDepartment.update({ where: { id: sub.id }, data: {
                name: newName, departmentId: targetDept.id,
                ...(isActive !== undefined ? { isActive: isActive === true } : {}),
                ...(order !== undefined ? { order: parseInt(String(order), 10) } : {}),
            } });
            if (newName !== sub.name || targetDept.id !== sub.departmentId) {
                await tx.project.updateMany({ where: { departmentId: sub.departmentId, subDepartment: sub.name }, data: { subDepartment: newName, departmentId: targetDept.id } });
                await tx.userYear.updateMany({ where: { departmentId: sub.departmentId, thaiYear: sub.department.thaiYear, subDepartment: sub.name }, data: { subDepartment: newName, departmentId: targetDept.id } });
            }
            await syncSubDepts(sub.departmentId, tx as any);
            if (targetDept.id !== sub.departmentId) await syncSubDepts(targetDept.id, tx as any);
        });
        return res.json({ ok: true });
    } catch (e) { return fail(res, e, 'Failed to update sub-department'); }
};

/** PUT /api/departments/sub-departments/reorder { orders: [{id, order}] } */
export const reorderSubDepartments = async (req: AuthRequest, res: Response) => {
    try {
        const orders = req.body.orders;
        if (!Array.isArray(orders)) return res.status(400).json({ error: 'Invalid orders format' });
        const rows = await prisma.subDepartment.findMany({ where: { id: { in: orders.map((o: any) => String(o.id)) } }, select: { departmentId: true } });
        await prisma.$transaction(orders.map((o: any) => prisma.subDepartment.update({ where: { id: String(o.id) }, data: { order: parseInt(String(o.order), 10) } })));
        for (const id of new Set(rows.map(r => r.departmentId))) await syncSubDepts(id);
        return res.json({ ok: true });
    } catch (e) { return fail(res, e, 'Failed to reorder'); }
};

/** DELETE /api/departments/sub-departments/:subId — only when nothing is attached (otherwise 409: deactivate instead). */
export const deleteSubDepartment = async (req: AuthRequest, res: Response) => {
    try {
        const sub = await prisma.subDepartment.findUnique({ where: { id: String(req.params.subId) }, include: { department: true } });
        if (!sub) return res.status(404).json({ error: 'ไม่พบหน่วยงานย่อย' });
        const usage = await subUsage(sub.department, sub.name);
        if (usage.total > 0) return res.status(409).json({ error: 'มีข้อมูลผูกกับหน่วยงานย่อยนี้อยู่ ลบไม่ได้ ให้ปิดใช้งานแทน', usage });
        await prisma.subDepartment.delete({ where: { id: sub.id } });
        await syncSubDepts(sub.departmentId);
        return res.status(204).send();
    } catch (e) { return fail(res, e, 'Failed to delete sub-department'); }
};

/** POST /api/departments/copy-structure { fromYear, departmentIds? } — bring units (with their sub-units) from another year; names already present are skipped. */
export const copyStructure = async (req: AuthRequest, res: Response) => {
    try {
        const to = yearFor(req, req.body.toYear);
        const from = Number(req.body.fromYear);
        if (!Number.isFinite(from) || from === to) return res.status(400).json({ error: 'เลือกปีต้นทางที่ต่างจากปีนี้' });
        const ids: string[] | undefined = Array.isArray(req.body.departmentIds) ? req.body.departmentIds.map(String) : undefined;
        const src = await prisma.department.findMany({
            where: { thaiYear: from, isCommitteeOnly: false, ...(ids ? { id: { in: ids } } : {}) },
            include: { subDepartments: { orderBy: { order: 'asc' } } }, orderBy: { order: 'asc' },
        });
        let created = 0, skipped = 0;
        for (const d of src) {
            const exists = await prisma.department.findUnique({ where: { name_thaiYear: { name: d.name, thaiYear: to } } });
            if (exists) { skipped++; continue; }
            const nd = await prisma.department.create({ data: { name: d.name, theme: d.theme, order: d.order, thaiYear: to, isActive: d.isActive } });
            for (const s of d.subDepartments.filter(s => s.isActive)) await prisma.subDepartment.create({ data: { departmentId: nd.id, name: s.name, order: s.order } });
            await syncSubDepts(nd.id);
            created++;
        }
        return res.json({ created, skipped });
    } catch (e) { return fail(res, e, 'Failed to copy structure'); }
};
