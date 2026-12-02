import { Request, Response } from 'express';
import { prisma } from '../lib/prisma';
import { uploadFile } from '../lib/file-storage';
import { deleteUnreferencedFiles } from '../lib/storage-cleanup';
import { syncAnnualPlanTotalUsed } from '../utils/budget.sync';
import { AuthRequest } from '../middleware/auth.middleware';
import { hasPermission } from '../config/permissions.config';
import { unknownNameMessage, unknownUserNames } from '../lib/user-directory';

const isSuper = (req: AuthRequest) => req.user?.role === 'SUPER_ADMIN';
/** Plans outside the working year are invisible to everyone but SUPER_ADMIN. */
async function planInMyYear(req: AuthRequest, planId: string) {
    if (isSuper(req)) return true;
    const plan = await prisma.annualPlan.findUnique({ where: { id: planId }, select: { thaiYear: true } });
    return !!plan && plan.thaiYear === req.user!.year;
}
/** Opening a new year copies people and units, so it needs the settings right (or SUPER_ADMIN). */
const canManageYears = (req: AuthRequest) => isSuper(req) || hasPermission(req.user?.permissions ?? [], 'settings.edit');

export const getAnnualPlans = async (req: AuthRequest, res: Response) => {
    try {
        const plans = await prisma.annualPlan.findMany({
            where: isSuper(req) ? undefined : { thaiYear: req.user!.year },
            include: {
                projects: {
                    include: { 
                        department: true,
                        documents: {
                            include: { category: true, department: true, uploadedBy: true }
                        }
                    }
                }
            },
            orderBy: { year: 'desc' }
        });
        return res.json(plans);
    } catch (error) {
        console.error("Error fetching plans:", error);
        return res.status(500).json({ error: "Failed to fetch annual plans" });
    }
};

export const getAnnualYears = async (req: AuthRequest, res: Response) => {
    try {
        // Only the years this account may open, each with its access level (edit / view)
        const memberships = isSuper(req) ? null : await prisma.userYear.findMany({ where: { userId: req.user!.userId }, select: { thaiYear: true, access: true } });
        const years = await prisma.annualPlan.findMany({
            where: memberships ? { thaiYear: { in: memberships.map(m => m.thaiYear) } } : undefined,
            select: {
                id: true,
                year: true,
                thaiYear: true,
                label: true,
                totalBudget: true,
                totalUsed: true
            },
            orderBy: { year: 'desc' }
        });
        return res.json(years.map(y => ({ ...y, access: memberships ? memberships.find(m => m.thaiYear === y.thaiYear)?.access ?? 'view' : 'edit' })));
    } catch (error) {
        console.error("Error fetching annual years:", error);
        return res.status(500).json({ error: "Failed to fetch annual years" });
    }
};

export const createProject = async (req: AuthRequest, res: Response) => {
    try {
        const { name, departmentId, subDepartment, projectType, lead, budget, quarter, annualPlanId, months, isUnplanned, projectNumber, announcementDoc } = req.body;
        if (!(await planInMyYear(req, String(annualPlanId)))) return res.status(403).json({ error: 'เพิ่มโครงการได้เฉพาะในปีทำงานของคุณ' });
        if (!String(lead ?? '').trim()) return res.status(400).json({ error: 'กรุณาเลือกผู้รับผิดชอบ' });
        const unknownLead = await unknownUserNames([lead]);
        if (unknownLead.length) return res.status(400).json({ error: unknownNameMessage(unknownLead) });
        
        const newProject = await prisma.project.create({
            data: {
                name,
                departmentId,
                subDepartment,
                projectType,
                lead: String(lead).trim(),
                budget: Number(budget),
                quarter: Number(quarter),
                annualPlanId,
                months: months || [],
                isUnplanned: Boolean(isUnplanned),
                isStarted: Boolean(isUnplanned), // Unplanned projects start immediately
                status: isUnplanned ? 'in_progress' : 'planned',
                projectNumber: projectNumber || null,
                announcementDoc: announcementDoc || null
            },
            include: {
                department: true
            }
        });

        // Update Annual Plan Total Budget
        await prisma.annualPlan.update({
            where: { id: annualPlanId },
            data: { totalBudget: { increment: Number(budget) } }
        });
        
        return res.status(201).json(newProject);
    } catch (error) {
        console.error("Error creating project:", error);
        return res.status(500).json({ error: "Failed to create project" });
    }
};

/**
 * Open a new working year. Optionally copy selected units and people from another year
 * (body: copyFromYear, departmentIds[], userIds[]). Nothing else is carried over.
 */
export const createAnnualPlan = async (req: AuthRequest, res: Response) => {
    try {
        if (!canManageYears(req)) return res.status(403).json({ error: 'ต้องมีสิทธิ์ตั้งค่าระบบจึงจะเปิดปีการทำงานใหม่ได้' });
        const { year, thaiYear, label } = req.body;
        const newYear = Number(thaiYear);
        const from = req.body.copyFromYear ? Number(req.body.copyFromYear) : null;
        const deptIds: string[] = Array.isArray(req.body.departmentIds) ? req.body.departmentIds.map(String) : [];
        const userIds: string[] = Array.isArray(req.body.userIds) ? req.body.userIds.map(String) : [];
        if (from && !isSuper(req) && !(await prisma.userYear.findUnique({ where: { userId_thaiYear: { userId: req.user!.userId, thaiYear: from } } }))) {
            return res.status(403).json({ error: `คุณไม่มีสิทธิ์ในปี ${from}` });
        }

        const result = await prisma.$transaction(async tx => {
            const newPlan = await tx.annualPlan.create({ data: { year: Number(year), thaiYear: newYear, label, totalBudget: 0, totalUsed: 0 } });
            const copied = from ? await copyIntoYear(tx, from, newYear, deptIds, userIds) : { departments: 0, people: 0 };
            // Whoever opens the year can work in it
            if (!isSuper(req)) {
                const mine = await tx.userYear.findUnique({ where: { userId_thaiYear: { userId: req.user!.userId, thaiYear: req.user!.year } } });
                if (mine) await tx.userYear.upsert({
                    where: { userId_thaiYear: { userId: mine.userId, thaiYear: newYear } },
                    create: { userId: mine.userId, thaiYear: newYear, role: mine.role, permissions: mine.permissions, access: 'edit', subDepartment: mine.subDepartment, position: mine.position },
                    update: {},
                });
            }
            return { ...newPlan, copied };
        }, { timeout: 60_000, maxWait: 10_000 });
        return res.status(201).json(result);
    } catch (error: any) {
        console.error("Error creating annual plan:", error);
        if (error.code === 'P2002') {
            return res.status(400).json({ error: "Year already exists" });
        }
        return res.status(500).json({ error: "Failed to create annual plan" });
    }
};

export const updateProject = async (req: Request, res: Response) => {
    try {
        const id = req.params.id as string;
        const data = req.body;
        const files = req.files as Express.Multer.File[];
        
        const name = data.name;
        const departmentId = data.departmentId;
        const subDepartment = data.subDepartment;
        const projectType = data.projectType;
        const lead = data.lead;
        const budget = data.budget;
        const quarter = data.quarter;
        const isStarted = data.isStarted;
        const status = data.status;
        const budgetUsed = data.budgetUsed;
        const description = data.description;
        const kpi = data.kpi;
        const targetPax = data.targetPax;
        const actualPax = data.actualPax;
        const actualDate = data.actualDate;
        const actualBudget = data.actualBudget;
        const actualBudgetExternal = data.actualBudgetExternal;
        const isUnplanned = data.isUnplanned;
        const projectNumber = data.projectNumber;
        const announcementDoc = data.announcementDoc;
        
        // a new or changed lead must be a system user; an old typed name may stay as it is
        if (lead !== undefined && String(lead).trim()) {
            const current = await prisma.project.findUnique({ where: { id }, select: { lead: true } });
            if (current && current.lead.trim() !== String(lead).trim()) {
                const unknownLead = await unknownUserNames([lead]);
                if (unknownLead.length) return res.status(400).json({ error: unknownNameMessage(unknownLead) });
            }
        }

        let months = data.months;
        if (typeof months === 'string') {
            try { months = JSON.parse(months); } catch (e) {}
        }
        
        let completedMonths = data.completedMonths;
        if (typeof completedMonths === 'string') {
            try { completedMonths = JSON.parse(completedMonths); } catch (e) {}
        }

        let bodySummaryImages = data.summaryImages;
        if (typeof bodySummaryImages === 'string') {
            try { bodySummaryImages = JSON.parse(bodySummaryImages); } catch (e) {}
        }

        // If budget is changing, we need to update the AnnualPlan totalBudget
        if (budget !== undefined && budget !== null) {
            const oldProject = await prisma.project.findUnique({
                where: { id },
                select: { budget: true, annualPlanId: true }
            });
            
            if (oldProject && oldProject.budget !== Number(budget)) {
                const diff = Number(budget) - oldProject.budget;
                await prisma.annualPlan.update({
                    where: { id: oldProject.annualPlanId },
                    data: { totalBudget: { increment: diff } }
                });
            }
        }

        // Remember current images so we can clean up any the user removed
        const imagesBefore = bodySummaryImages
            ? (await prisma.project.findUnique({ where: { id }, select: { summaryImages: true } }))?.summaryImages || []
            : [];

        let summaryImages = undefined;
        if (files && files.length > 0) {
            summaryImages = await Promise.all(files.map(async (file) => {
                const extension = file.originalname.split('.').pop() || 'tmp';
                const fileName = `prj-${Date.now()}-${Math.round(Math.random() * 1e9)}.${extension}`;
                const publicUrl = await uploadFile(`projects/${fileName}`, file.buffer, file.mimetype);
                return publicUrl;
            }));
        }

        const updated = await prisma.project.update({
            where: { id },
            data: {
                ...(name && { name }),
                ...(departmentId && { departmentId }),
                ...(subDepartment !== undefined && { subDepartment }),
                ...(projectType && { projectType }),
                ...(lead && { lead }),
                ...(budget !== undefined && { budget: Number(budget) }),
                ...(quarter !== undefined && { quarter: Number(quarter) }),
                ...(months !== undefined && { months }),
                ...(completedMonths !== undefined && { completedMonths }),
                ...(isStarted !== undefined && { isStarted: String(isStarted) === 'true' }),
                ...(status && { status }),
                ...(budgetUsed !== undefined && { budgetUsed: Number(budgetUsed) }),
                ...(description !== undefined && { description }),
                ...(kpi !== undefined && { kpi }),
                ...(targetPax !== undefined && { targetPax: Number(targetPax) }),
                ...(actualPax !== undefined && { actualPax: Number(actualPax) }),
                ...(actualDate !== undefined && { actualDate }),
                ...(actualBudget !== undefined && { actualBudget: Number(actualBudget) }),
                ...(actualBudgetExternal !== undefined && { actualBudgetExternal: Number(actualBudgetExternal) }),
                ...(isUnplanned !== undefined && { isUnplanned: String(isUnplanned) === 'true' }),
                ...(projectNumber !== undefined && { projectNumber: projectNumber || null }),
                ...(announcementDoc !== undefined && { announcementDoc: announcementDoc || null }),
                ...(bodySummaryImages && { summaryImages: bodySummaryImages }),
                ...(summaryImages && { 
                    summaryImages: {
                        push: summaryImages
                    }
                })
            },
            include: {
                department: true
            }
        });

        if (updated.annualPlanId) {
            await syncAnnualPlanTotalUsed(updated.annualPlanId);
        }

        const removedImages = imagesBefore.filter(url => !updated.summaryImages.includes(url));
        if (removedImages.length > 0) await deleteUnreferencedFiles(removedImages);

        return res.json(updated);
    } catch (error) {
        console.error("Error updating project:", error);
        return res.status(500).json({ error: "Failed to update project" });
    }
};

export const deleteProject = async (req: Request, res: Response) => {
    try {
        const id = req.params.id as string;
        
        const project = await prisma.project.findUnique({
            where: { id },
            select: { budget: true, annualPlanId: true, summaryImages: true }
        });

        if (!project) {
            return res.status(404).json({ error: "Project not found" });
        }

        const linkedSlips = await prisma.transaction.findMany({
            where: { projectId: id },
            select: { slipUrl: true }
        });

        // Delete all linked transactions first
        await prisma.transaction.deleteMany({
            where: { projectId: id }
        });

        await prisma.project.delete({
            where: { id }
        });

        await syncAnnualPlanTotalUsed(project.annualPlanId);

        await deleteUnreferencedFiles([...project.summaryImages, ...linkedSlips.map(t => t.slipUrl)]);

        return res.json({ message: "Project deleted successfully" });
    } catch (error) {
        console.error("Error deleting project:", error);
        return res.status(500).json({ error: "Failed to delete project" });
    }
};

export const updateAnnualPlan = async (req: AuthRequest, res: Response) => {
    try {
        const id = req.params.id as string;
        if (!(await planInMyYear(req, id))) return res.status(403).json({ error: 'แก้ไขได้เฉพาะปีทำงานของคุณ' });
        const { year, thaiYear, label } = req.body;
        
        const updated = await prisma.annualPlan.update({
            where: { id },
            data: {
                ...(year && { year: Number(year) }),
                ...(thaiYear && { thaiYear: Number(thaiYear) }),
                ...(label && { label })
            }
        });
        
        return res.json(updated);
    } catch (error: any) {
        console.error("Error updating annual plan:", error);
        if (error.code === 'P2002') {
            return res.status(400).json({ error: "Year already exists" });
        }
        return res.status(500).json({ error: "Failed to update annual plan" });
    }
};

export const deleteAnnualPlan = async (req: AuthRequest, res: Response) => {
    try {
        const id = req.params.id as string;
        if (!canManageYears(req) || !(await planInMyYear(req, id))) return res.status(403).json({ error: 'ลบได้เฉพาะปีทำงานของคุณ และต้องมีสิทธิ์ตั้งค่าระบบ' });
        
        // First find all project IDs in this plan to delete their transactions
        const projectIds = (await prisma.project.findMany({
            where: { annualPlanId: id },
            select: { id: true }
        })).map(p => p.id);

        await prisma.$transaction([
            // Delete transactions linked to projects in this plan
            prisma.transaction.deleteMany({ where: { projectId: { in: projectIds } } }),
            prisma.project.deleteMany({ where: { annualPlanId: id } }),
            prisma.annualPlan.delete({ where: { id } })
        ]);
        
        return res.json({ message: "Annual plan and associated projects deleted successfully" });
    } catch (error) {
        console.error("Error deleting annual plan:", error);
        return res.status(500).json({ error: "Failed to delete annual plan" });
    }
};

export const createProjectBulk = async (req: AuthRequest, res: Response) => {
    try {
        const { projects, annualPlanId } = req.body;
        if (!Array.isArray(projects) || !annualPlanId) {
            return res.status(400).json({ error: "Invalid data format or missing annualPlanId." });
        }
        if (!(await planInMyYear(req, String(annualPlanId)))) return res.status(403).json({ error: 'เพิ่มโครงการได้เฉพาะในปีทำงานของคุณ' });
        
        const missingLead = projects.filter((p: any) => !String(p?.lead ?? '').trim() || String(p.lead).trim() === '-').length;
        if (missingLead) return res.status(400).json({ error: `มี ${missingLead} โครงการที่ยังไม่ระบุผู้รับผิดชอบ (ต้องเป็นชื่อผู้ใช้งานในระบบ)` });
        const unknownLeads = await unknownUserNames(projects.map((p: any) => p?.lead));
        if (unknownLeads.length) return res.status(400).json({ error: unknownNameMessage(unknownLeads) });

        let totalBudgetToAdd = 0;
        
        const mappedProjects = projects.map((p: any) => {
            const budget = Number(p.budget) || 0;
            totalBudgetToAdd += budget;
            return {
                name: p.name,
                departmentId: p.departmentId || "admin",
                subDepartment: p.subDepartment || "",
                projectType: p.projectType || "general",
                lead: String(p.lead).trim(),
                budget,
                quarter: Number(p.quarter) || 1,
                annualPlanId,
                months: Array.isArray(p.months) ? p.months : [],
                isUnplanned: Boolean(p.isUnplanned),
                isStarted: Boolean(p.isUnplanned),
                status: p.isUnplanned ? 'in_progress' : 'planned',
                projectNumber: p.projectNumber ? String(p.projectNumber) : null,
                announcementDoc: p.announcementDoc ? String(p.announcementDoc) : null
            };
        });

        const result = await prisma.project.createMany({
            data: mappedProjects
        });

        await prisma.annualPlan.update({
            where: { id: annualPlanId },
            data: { totalBudget: { increment: totalBudgetToAdd } }
        });

        return res.status(201).json({ message: "Imported successfully", count: result.count });
    } catch (error) {
        console.error("Error bulk creating projects:", error);
        return res.status(500).json({ error: "Failed to import projects" });
    }
};

/** What can be copied into a new year: units and people of a source year (for the checklist). */
export const getCopySource = async (req: AuthRequest, res: Response) => {
    try {
        if (!canManageYears(req)) return res.status(403).json({ error: 'ต้องมีสิทธิ์ตั้งค่าระบบ' });
        const year = Number(req.query.from);
        if (!year) return res.status(400).json({ error: 'ระบุปีต้นทาง' });
        if (!isSuper(req) && !(await prisma.userYear.findUnique({ where: { userId_thaiYear: { userId: req.user!.userId, thaiYear: year } } }))) {
            return res.status(403).json({ error: `คุณไม่มีสิทธิ์ในปี ${year}` });
        }
        const [departments, people] = await Promise.all([
            prisma.department.findMany({ where: { thaiYear: year }, orderBy: { order: 'asc' }, select: { id: true, name: true, isCommitteeOnly: true } }),
            prisma.userYear.findMany({
                where: { thaiYear: year },
                select: { role: true, position: true, department: { select: { name: true } }, user: { select: { id: true, name: true, username: true } } },
            }),
        ]);
        people.sort((a, b) => a.user.name.localeCompare(b.user.name, 'th'));
        res.json({
            departments,
            users: people.map(p => ({ id: p.user.id, name: p.user.name, username: p.user.username, role: p.role, position: p.position, department: p.department?.name ?? null })),
        });
    } catch (error) {
        console.error('Error loading copy source:', error);
        res.status(500).json({ error: 'โหลดข้อมูลปีต้นทางไม่สำเร็จ' });
    }
};

/** Copy chosen units and people (with their role / permissions / unit) from one year into another. */
async function copyIntoYear(tx: any, from: number, to: number, deptIds: string[], userIds: string[]) {
    let departments = 0, people = 0;
    const srcDepts = await tx.department.findMany({ where: { thaiYear: from, id: { in: deptIds } } });
    const nameToNew = new Map<string, string>();
    for (const d of srcDepts) {
        const nd = await tx.department.upsert({
            where: { name_thaiYear: { name: d.name, thaiYear: to } },
            create: { name: d.name, subDepts: d.subDepts, theme: d.theme, order: d.order, thaiYear: to, isCommitteeOnly: d.isCommitteeOnly, isHiddenInCommittee: d.isHiddenInCommittee },
            // a unit created earlier only for the committee page becomes a normal unit
            update: d.isCommitteeOnly ? {} : { isCommitteeOnly: false, subDepts: d.subDepts, order: d.order, theme: d.theme },
        });
        nameToNew.set(d.name, nd.id);
        departments++;
    }
    const srcPeople = await tx.userYear.findMany({ where: { thaiYear: from, userId: { in: userIds } }, include: { department: { select: { name: true } } } });
    for (const m of srcPeople) {
        const deptId = m.department ? nameToNew.get(m.department.name) ?? (await tx.department.findFirst({ where: { name: m.department.name, thaiYear: to } }))?.id ?? null : null;
        await tx.userYear.upsert({
            where: { userId_thaiYear: { userId: m.userId, thaiYear: to } },
            create: { userId: m.userId, thaiYear: to, role: m.role, permissions: m.permissions, access: 'edit', departmentId: deptId, subDepartment: m.subDepartment, position: m.position },
            update: {},
        });
        people++;
    }
    return { departments, people };
}

/** POST /api/projects/plans/:id/copy — bring units / people from another year into an existing year. */
export const copyIntoPlan = async (req: AuthRequest, res: Response) => {
    try {
        if (!canManageYears(req)) return res.status(403).json({ error: 'ต้องมีสิทธิ์ตั้งค่าระบบ' });
        const plan = await prisma.annualPlan.findUnique({ where: { id: String(req.params.id) } });
        if (!plan) return res.status(404).json({ error: 'ไม่พบปีการทำงาน' });
        const from = Number(req.body?.copyFromYear);
        if (!from || from === plan.thaiYear) return res.status(400).json({ error: 'เลือกปีต้นทาง' });
        if (!isSuper(req)) {
            const mine = await prisma.userYear.findMany({ where: { userId: req.user!.userId, thaiYear: { in: [from, plan.thaiYear] } } });
            if (mine.length < 2) return res.status(403).json({ error: 'ต้องมีสิทธิ์ทั้งในปีต้นทางและปีปลายทาง' });
        }
        const deptIds: string[] = Array.isArray(req.body.departmentIds) ? req.body.departmentIds.map(String) : [];
        const userIds: string[] = Array.isArray(req.body.userIds) ? req.body.userIds.map(String) : [];
        const copied = await prisma.$transaction(tx => copyIntoYear(tx, from, plan.thaiYear, deptIds, userIds), { timeout: 60_000, maxWait: 10_000 });
        res.json({ ok: true, copied });
    } catch (error) {
        console.error('Error copying into year:', error);
        res.status(500).json({ error: 'คัดลอกข้อมูลเข้าปีไม่สำเร็จ' });
    }
};
