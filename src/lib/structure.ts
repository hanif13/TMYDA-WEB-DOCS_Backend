// Organisation structure per working year: main units (Department) → sub-units (SubDepartment).
// Department.subDepts stays as a mirror of the ACTIVE sub-unit names (in order) so older pages keep working.
import { prisma } from './prisma';

type Db = Pick<typeof prisma, 'department' | 'subDepartment'>;

export async function syncSubDepts(deptId: string, db: Db = prisma) {
    const subs = await db.subDepartment.findMany({ where: { departmentId: deptId, isActive: true }, orderBy: [{ order: 'asc' }, { createdAt: 'asc' }] });
    await db.department.update({ where: { id: deptId }, data: { subDepts: subs.map(s => s.name) } });
}

/** Make the sub-unit rows match a plain list of names (used when an older page saves Department.subDepts). */
export async function reconcileSubDepts(deptId: string, names: string[]) {
    const clean = [...new Set(names.map(n => String(n).trim()).filter(Boolean))];
    const dept = await prisma.department.findUnique({ where: { id: deptId } });
    if (!dept) return;
    const existing = await prisma.subDepartment.findMany({ where: { departmentId: deptId } });
    for (let i = 0; i < clean.length; i++) {
        const row = existing.find(e => e.name === clean[i]);
        if (row) await prisma.subDepartment.update({ where: { id: row.id }, data: { order: i, isActive: true } });
        else await prisma.subDepartment.create({ data: { departmentId: deptId, name: clean[i], order: i } });
    }
    for (const row of existing.filter(e => !clean.includes(e.name))) {
        const used = await subUsage(dept, row.name);
        if (used.total > 0) await prisma.subDepartment.update({ where: { id: row.id }, data: { isActive: false } });
        else await prisma.subDepartment.delete({ where: { id: row.id } });
    }
    await syncSubDepts(deptId);
}

/** What is attached to a sub-unit name in this unit's year. */
export async function subUsage(dept: { id: string; thaiYear: number }, name: string) {
    const [projects, people] = await Promise.all([
        prisma.project.count({ where: { departmentId: dept.id, subDepartment: name } }),
        prisma.userYear.count({ where: { departmentId: dept.id, thaiYear: dept.thaiYear, subDepartment: name } }),
    ]);
    return { projects, people, total: projects + people };
}

export async function deptUsage(dept: { id: string; thaiYear: number }) {
    const [projects, documents, events, transactions, committee, people] = await Promise.all([
        prisma.project.count({ where: { departmentId: dept.id } }),
        prisma.document.count({ where: { departmentId: dept.id } }),
        prisma.event.count({ where: { departmentId: dept.id } }),
        prisma.transaction.count({ where: { departmentId: dept.id } }),
        prisma.committeeMember.count({ where: { departmentId: dept.id } }),
        prisma.userYear.count({ where: { departmentId: dept.id, thaiYear: dept.thaiYear } }),
    ]);
    return { projects, documents, events, transactions, committee, people, total: projects + documents + events + transactions + committee + people };
}
