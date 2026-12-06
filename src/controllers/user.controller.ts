import { Request, Response } from 'express';
// Updated schema: adding subDepartment support
import { prisma } from '../lib/prisma';
import bcrypt from 'bcryptjs';
import { AuthRequest } from '../middleware/auth.middleware';
import { parse } from 'csv-parse/sync';
import { getDefaultPermissions, hasPermission, normalizeRole, PERMISSION_CATALOG, PERMISSION_PRESETS, ROLE_LABELS, ROLE_PRESETS, ROLES } from '../config/permissions.config';
import { yearsOf } from '../lib/year-access';
import { passwordProblem } from '../lib/security';
import { signStaffToken } from './auth.controller';
import { userDirectory } from '../lib/user-directory';

/**
 * A non-super admin may only hand out permissions they hold themselves (in their working year),
 * so users.edit cannot be used to climb to finance, settings, etc. Returns the ones not allowed.
 */
function notGrantable(req: AuthRequest, perms: string[]): string[] {
    if (req.user?.role === 'SUPER_ADMIN') return [];
    return perms.filter(p => !hasPermission(req.user!.permissions, p));
}

const MAX_SUPER_ADMINS = 3;


// ════════════════════════════════════════════════════════════
// Users are shared (login, name, contact, signature); role, permissions, unit, position and
// access level live per working year in UserYear. The fields role/permissions/department/
// subDepartment/position in these endpoints always mean "in the working year (X-Year)".
// ════════════════════════════════════════════════════════════
// Two roles: SUPER_ADMIN (whole system) and USER (what the super admin ticked, per year).
const isSuper = (req: AuthRequest) => req.user?.role === 'SUPER_ADMIN';

/** Resolve a unit (id or name) to the department record of a given year. */
async function deptInYear(value: unknown, year: number) {
    const v = typeof value === 'string' ? value.trim() : '';
    if (!v) return null;
    const byId = await prisma.department.findUnique({ where: { id: v } }).catch(() => null);
    if (byId) return byId.thaiYear === year ? byId : await prisma.department.findFirst({ where: { name: byId.name, thaiYear: year } });
    return prisma.department.findFirst({ where: { name: v, thaiYear: year } });
}

type UserWithYears = Awaited<ReturnType<typeof loadUsers>>[number];
function loadUsers(where: any) {
    return prisma.user.findMany({
        where,
        include: { years: { include: { department: true }, orderBy: { thaiYear: 'desc' } } },
        orderBy: { createdAt: 'desc' },
    });
}

/** A user as seen from one working year. */
function asOfYear(u: UserWithYears, year: number, full: boolean) {
    const m = u.years.find(y => y.thaiYear === year);
    const superAdmin = u.role === 'SUPER_ADMIN';
    const base = {
        id: u.id, name: u.name, username: u.username,
        role: superAdmin ? 'SUPER_ADMIN' : 'USER',
        department: m?.department ?? null,
        createdAt: u.createdAt,
    };
    if (!full) return base;
    return {
        ...base,
        permissions: superAdmin ? u.permissions : (m?.permissions ?? []),
        departmentId: m?.departmentId ?? null,
        subDepartment: m?.subDepartment ?? null,
        position: m?.position ?? u.position,
        access: superAdmin ? 'edit' : (m?.access ?? null),
        email: u.email, phoneNumber: u.phoneNumber, facebook: u.facebook,
        signatureUrl: u.signatureUrl,
        years: u.years.map(y => ({ thaiYear: y.thaiYear, access: y.access, role: 'USER', department: y.department?.name ?? null })),
    };
}

/** Can the caller manage users of this year? (SUPER_ADMIN, or users.edit with edit access in that year) */
async function canManageYear(req: AuthRequest, year: number) {
    if (isSuper(req)) return true;
    if (year === req.user!.year) return hasPermission(req.user!.permissions, 'users.edit');
    const m = await prisma.userYear.findUnique({ where: { userId_thaiYear: { userId: req.user!.userId, thaiYear: year } } });
    return !!m && m.access === 'edit' && hasPermission(m.permissions, 'users.edit');
}

/** Non-super admins may only touch accounts that belong to their working year (and never a SUPER_ADMIN). */
async function targetInMyYear(req: AuthRequest, id: string) {
    const u = await prisma.user.findUnique({ where: { id }, include: { years: { select: { thaiYear: true } } } });
    if (!u) return { user: null, ok: false };
    if (isSuper(req)) return { user: u, ok: true };
    return { user: u, ok: u.role !== 'SUPER_ADMIN' && u.years.some(y => y.thaiYear === req.user!.year) };
}

/**
 * Take a person out of a year. Someone who requested documents in that year keeps read-only access,
 * so their own request history (ประวัติคำขอเอกสาร) of that year stays visible to them.
 */
async function leaveYear(userId: string, year: number) {
    const history = await prisma.documentRequest.count({ where: { requestedById: userId, thaiYear: year } });
    if (history > 0) {
        await prisma.userYear.updateMany({ where: { userId, thaiYear: year }, data: { access: 'view' } });
        return { keptViewOnly: true, history };
    }
    await prisma.userYear.deleteMany({ where: { userId, thaiYear: year } });
    return { keptViewOnly: false, history: 0 };
}

// GET /api/users            → people of the working year (+ SUPER_ADMINs)
// GET /api/users?scope=all  → every account, short form (to add someone back into this year)
export const getUsers = async (req: AuthRequest, res: Response) => {
    try {
        const year = req.user!.year;
        const full = isSuper(req) || hasPermission(req.user!.permissions, 'users.view');
        if (req.query.scope === 'all') {
            if (!full) return res.status(403).json({ error: 'ไม่มีสิทธิ์' });
            const all = await loadUsers({});
            return res.json(all.map(u => ({ id: u.id, name: u.name, username: u.username, superAdmin: u.role === 'SUPER_ADMIN', years: u.years.map(y => y.thaiYear) })));
        }
        const users = await loadUsers({ OR: [{ years: { some: { thaiYear: year } } }, { role: 'SUPER_ADMIN' }] });
        return res.json(users.map(u => asOfYear(u, year, full)));
    } catch (error) {
        console.error("Error fetching users:", error);
        return res.status(500).json({ error: "Failed to fetch users" });
    }
};

export const getProfile = async (req: AuthRequest, res: Response) => {
    try {
        const userId = req.user?.userId;
        if (!userId) return res.status(401).json({ error: 'Unauthorized' });
        const [user] = await loadUsers({ id: userId });
        if (!user) return res.status(404).json({ error: 'User not found' });
        const v = asOfYear(user, req.user!.year, true) as any;
        return res.json({
            ...v,
            roleLabel: ROLE_LABELS[v.role] || v.role,
            // effective rights in the working year (view-only years have editing rights removed)
            permissions: req.user!.permissions,
            department: v.department?.name ?? null,
            year: req.user!.year,
            availableYears: await yearsOf({ id: user.id, role: user.role }),
        });
    } catch (error) {
        console.error("Error fetching profile:", error);
        return res.status(500).json({ error: "Failed to fetch profile" });
    }
};

export const createUser = async (req: AuthRequest, res: Response) => {
    try {
        const { username, password, role, permissions, name, department, departmentId: bodyDeptId, email, phoneNumber, facebook, subDepartment, position, access } = req.body;
        const year = req.user!.year;
        const targetRole = normalizeRole(role);
        if (targetRole === 'SUPER_ADMIN') {
            if (!isSuper(req)) return res.status(403).json({ error: 'เฉพาะผู้ดูแลระบบเท่านั้นที่ตั้งผู้ดูแลระบบได้' });
            if ((await prisma.user.count({ where: { role: 'SUPER_ADMIN' } })) >= MAX_SUPER_ADMINS) return res.status(400).json({ error: `ไม่สามารถสร้างผู้ดูแลระบบได้มากกว่า ${MAX_SUPER_ADMINS} คน` });
        }
        const dept = await deptInYear(bodyDeptId || department, year);
        const perms = Array.isArray(permissions) ? permissions.map(String) : getDefaultPermissions(targetRole);
        const pwErr = passwordProblem(password);
        if (pwErr) return res.status(400).json({ error: pwErr });
        const extra = notGrantable(req, perms);
        if (extra.length) return res.status(403).json({ error: `คุณให้สิทธิ์ที่ตัวเองไม่มีไม่ได้: ${extra.join(', ')}` });
        const passwordHash = await bcrypt.hash(password, 10);

        const newUser = await prisma.user.create({
            data: {
                username, passwordHash, name: name || username,
                role: targetRole, permissions: perms, // legacy mirror; authority is UserYear (except SUPER_ADMIN)
                departmentId: dept?.id ?? null, subDepartment: subDepartment || null, position: position || null,
                email: email || null, phoneNumber: phoneNumber || null, facebook: facebook || null,
                years: targetRole === 'SUPER_ADMIN' ? undefined : {
                    create: { thaiYear: year, role: targetRole, permissions: perms, access: access === 'view' ? 'view' : 'edit', departmentId: dept?.id ?? null, subDepartment: subDepartment || null, position: position || null },
                },
            },
        });
        const [u] = await loadUsers({ id: newUser.id });
        return res.status(201).json(asOfYear(u, year, true));
    } catch (error: any) {
        console.error("Error creating user:", error);
        if (error.code === 'P2002') return res.status(400).json({ error: "ชื่อผู้ใช้นี้มีอยู่แล้ว" });
        return res.status(500).json({ error: "Failed to create user" });
    }
};

/** Update account fields + this year's role / permissions / unit / position / access. */
export const updateUser = async (req: AuthRequest, res: Response) => {
    try {
        const id = req.params.id as string;
        const year = req.user!.year;
        const { user: target, ok } = await targetInMyYear(req, id);
        if (!target) return res.status(404).json({ error: 'ไม่พบผู้ใช้' });
        if (!ok) return res.status(403).json({ error: `ผู้ใช้นี้ไม่ได้อยู่ในปี ${year}` });
        const { username, password, role: rawRole, permissions, name, department, departmentId: bodyDeptId, email, phoneNumber, facebook, subDepartment, position, access } = req.body;
        const role = rawRole ? normalizeRole(rawRole) : undefined;

        const account: any = {};
        if (username) account.username = username;
        if (name) account.name = name;
        if (email !== undefined) account.email = email;
        if (phoneNumber !== undefined) account.phoneNumber = phoneNumber;
        if (facebook !== undefined) account.facebook = facebook;
        if (password) {
            const pwErr = passwordProblem(password);
            if (pwErr) return res.status(400).json({ error: pwErr });
            account.passwordHash = await bcrypt.hash(password, 10);
            account.tokenVersion = { increment: 1 }; // signs the person out everywhere
        }
        // nobody raises their own role / permissions (a super admin does that for them)
        if (id === req.user!.userId && !isSuper(req) && (role || Array.isArray(permissions))) {
            return res.status(403).json({ error: 'แก้ไขระดับสิทธิ์ของตัวเองไม่ได้ กรุณาให้ผู้ดูแลระบบดำเนินการ' });
        }
        {
            const wanted = Array.isArray(permissions) ? permissions.map(String) : [];
            const extra = notGrantable(req, wanted);
            if (extra.length) return res.status(403).json({ error: `คุณให้สิทธิ์ที่ตัวเองไม่มีไม่ได้: ${extra.join(', ')}` });
        }

        if (role) {
            const toSuper = role === 'SUPER_ADMIN', wasSuper = target.role === 'SUPER_ADMIN';
            if ((toSuper || wasSuper) && toSuper !== wasSuper) {
                if (!isSuper(req)) return res.status(403).json({ error: 'เฉพาะผู้ดูแลระบบเท่านั้นที่เปลี่ยนสถานะผู้ดูแลระบบได้' });
                if (toSuper && (await prisma.user.count({ where: { role: 'SUPER_ADMIN' } })) >= MAX_SUPER_ADMINS) return res.status(400).json({ error: `ไม่สามารถมีผู้ดูแลระบบได้มากกว่า ${MAX_SUPER_ADMINS} คน` });
                if (wasSuper && (await prisma.user.count({ where: { role: 'SUPER_ADMIN' } })) <= 1) return res.status(400).json({ error: 'ต้องมีผู้ดูแลระบบอย่างน้อย 1 คน' });
            }
            account.role = role;
        }

        const yearData: any = {};
        if (role === 'USER') yearData.role = 'USER';
        if (Array.isArray(permissions)) yearData.permissions = permissions.map(String);
        // a super admin becoming a user starts from "พื้นฐาน" unless permissions were ticked
        else if (role === 'USER' && target.role === 'SUPER_ADMIN') yearData.permissions = getDefaultPermissions('USER');
        if (bodyDeptId !== undefined || department !== undefined) yearData.departmentId = (await deptInYear(bodyDeptId || department, year))?.id ?? null;
        if (subDepartment !== undefined) yearData.subDepartment = subDepartment || null;
        if (position !== undefined) yearData.position = typeof position === 'string' ? position.trim().slice(0, 200) || null : null;
        if (access === 'view' || access === 'edit') {
            if (id === req.user!.userId && access === 'view' && !isSuper(req)) return res.status(400).json({ error: 'ตั้งปีนี้ของตัวเองเป็นดูอย่างเดียวไม่ได้' });
            yearData.access = access;
        }

        await prisma.$transaction(async tx => {
            if (Object.keys(account).length) await tx.user.update({ where: { id }, data: account });
            if (Object.keys(yearData).length && (account.role ?? target.role) !== 'SUPER_ADMIN') {
                await tx.userYear.upsert({
                    where: { userId_thaiYear: { userId: id, thaiYear: year } },
                    create: { userId: id, thaiYear: year, role: 'USER', permissions: yearData.permissions ?? getDefaultPermissions('USER'), ...yearData },
                    update: yearData,
                });
            }
        });
        const [u] = await loadUsers({ id });
        return res.json(asOfYear(u, year, true));
    } catch (error: any) {
        console.error("Error updating user:", error);
        if (error.code === 'P2002') return res.status(400).json({ error: "ชื่อผู้ใช้นี้มีอยู่แล้ว" });
        return res.status(500).json({ error: "Failed to update user" });
    }
};

/** Own profile: contact details for the account; unit/position for the working year. */
export const updateMe = async (req: AuthRequest, res: Response) => {
    try {
        const userId = req.user?.userId;
        if (!userId) return res.status(401).json({ error: 'Unauthorized' });
        const year = req.user!.year;
        const { name, email, phoneNumber, facebook, departmentId, subDepartment, position } = req.body;

        const account: any = {};
        if (name) account.name = name;
        if (email !== undefined) account.email = email;
        if (phoneNumber !== undefined) account.phoneNumber = phoneNumber;
        if (facebook !== undefined) account.facebook = facebook;
        if (Object.keys(account).length) await prisma.user.update({ where: { id: userId }, data: account });

        const m = year ? await prisma.userYear.findUnique({ where: { userId_thaiYear: { userId, thaiYear: year } } }) : null;
        if (m) {
            const data: any = {};
            if (subDepartment !== undefined) data.subDepartment = subDepartment || null;
            if (position !== undefined) data.position = typeof position === 'string' ? position.trim().slice(0, 200) || null : null;
            // The unit decides หัวหน้าหน่วย approvals, so a user may only pick it while it is still empty
            if (departmentId && !m.departmentId) data.departmentId = (await deptInYear(departmentId, year))?.id ?? null;
            if (Object.keys(data).length) await prisma.userYear.update({ where: { id: m.id }, data });
        } else if (position !== undefined) {
            await prisma.user.update({ where: { id: userId }, data: { position: typeof position === 'string' ? position.trim().slice(0, 200) || null : null } });
        }
        return getProfile(req, res);
    } catch (error) {
        console.error("Error updating profile:", error);
        return res.status(500).json({ error: "Failed to update profile" });
    }
};

export const changePassword = async (req: AuthRequest, res: Response) => {
    try {
        const userId = req.user?.userId;
        if (!userId) return res.status(401).json({ error: 'Unauthorized' });

        const { currentPassword, newPassword } = req.body;

        if (!currentPassword || !newPassword) {
            return res.status(400).json({ error: 'กรุณากรอกรหัสผ่านเก่าและรหัสผ่านใหม่' });
        }

        const pwErr = passwordProblem(newPassword);
        if (pwErr) return res.status(400).json({ error: pwErr });

        const user = await prisma.user.findUnique({ where: { id: userId } });
        if (!user) return res.status(404).json({ error: 'ไม่พบผู้ใช้' });

        const isValid = await bcrypt.compare(currentPassword, user.passwordHash);
        if (!isValid) {
            return res.status(400).json({ error: 'รหัสผ่านเก่าไม่ถูกต้อง' });
        }

        const newHash = await bcrypt.hash(newPassword, 10);
        // other devices are signed out; this one gets a fresh token
        const updated = await prisma.user.update({
            where: { id: userId },
            data: { passwordHash: newHash, tokenVersion: { increment: 1 } }
        });

        return res.json({ message: 'เปลี่ยนรหัสผ่านสำเร็จ', token: signStaffToken(updated) });
    } catch (error) {
        console.error("Error changing password:", error);
        return res.status(500).json({ error: "Failed to change password" });
    }
};

/**
 * DELETE /api/users/:id → take the person out of the working year (their account and other years stay).
 * DELETE /api/users/:id?everywhere=1 → delete the account itself (SUPER_ADMIN only).
 */
export const deleteUser = async (req: AuthRequest, res: Response) => {
    try {
        const id = req.params.id as string;
        if (id === req.user?.userId) return res.status(400).json({ error: "ไม่สามารถลบตัวเองได้" });
        const { user: target, ok } = await targetInMyYear(req, id);
        if (!target) return res.status(404).json({ error: "ไม่พบผู้ใช้" });
        if (!ok) return res.status(403).json({ error: `ผู้ใช้นี้ไม่ได้อยู่ในปี ${req.user!.year}` });

        if (req.query.everywhere === '1') {
            if (!isSuper(req)) return res.status(403).json({ error: 'ลบบัญชีถาวรได้เฉพาะผู้ดูแลระบบ' });
            if (target.role === 'SUPER_ADMIN' && (await prisma.user.count({ where: { role: 'SUPER_ADMIN' } })) <= 1) {
                return res.status(400).json({ error: "ไม่สามารถลบผู้ดูแลระบบคนสุดท้ายได้" });
            }
            await prisma.user.delete({ where: { id } });
            return res.status(204).send();
        }
        if (target.role === 'SUPER_ADMIN') return res.status(400).json({ error: 'ผู้ดูแลระบบเข้าได้ทุกปี — ใช้ "ลบบัญชีถาวร" แทน' });
        const r = await leaveYear(id, req.user!.year);
        return res.json({ ok: true, ...r });
    } catch (error: any) {
        console.error("Error deleting user:", error);
        return res.status(500).json({ error: "Failed to delete user" });
    }
};

export const updatePermissions = async (req: AuthRequest, res: Response) => {
    try {
        const id = req.params.id as string;
        const { permissions } = req.body;
        if (!Array.isArray(permissions)) return res.status(400).json({ error: "Permissions must be an array" });
        const { user: target, ok } = await targetInMyYear(req, id);
        if (!target) return res.status(404).json({ error: 'ไม่พบผู้ใช้' });
        if (!ok) return res.status(403).json({ error: `ผู้ใช้นี้ไม่ได้อยู่ในปี ${req.user!.year}` });
        if (id === req.user!.userId && !isSuper(req)) return res.status(403).json({ error: 'แก้ไขสิทธิ์ของตัวเองไม่ได้ กรุณาให้ผู้ดูแลระบบดำเนินการ' });
        const extra = notGrantable(req, permissions.map(String));
        if (extra.length) return res.status(403).json({ error: `คุณให้สิทธิ์ที่ตัวเองไม่มีไม่ได้: ${extra.join(', ')}` });
        if (target.role === 'SUPER_ADMIN') {
            await prisma.user.update({ where: { id }, data: { permissions } });
        } else {
            await prisma.userYear.update({ where: { userId_thaiYear: { userId: id, thaiYear: req.user!.year } }, data: { permissions: permissions.map(String) } });
        }
        const [u] = await loadUsers({ id });
        return res.json(asOfYear(u, req.user!.year, true));
    } catch (error) {
        console.error("Error updating permissions:", error);
        return res.status(500).json({ error: "Failed to update permissions" });
    }
};

/**
 * PUT /api/users/:id/years/:year  body: { access?: 'edit'|'view' }
 * Give a person access to a year (copying role/permissions/unit from their latest year), or change
 * the access level. DELETE removes the year. Needs users.edit in THAT year (or SUPER_ADMIN).
 */
export const setUserYear = async (req: AuthRequest, res: Response) => {
    try {
        const id = String(req.params.id), year = Number(req.params.year);
        if (!year) return res.status(400).json({ error: 'ระบุปี' });
        if (!(await prisma.annualPlan.findUnique({ where: { thaiYear: year } }))) return res.status(400).json({ error: `ยังไม่มีปีการทำงาน ${year}` });
        if (!(await canManageYear(req, year))) return res.status(403).json({ error: `คุณไม่มีสิทธิ์จัดการผู้ใช้ของปี ${year}` });
        const target = await prisma.user.findUnique({ where: { id }, include: { years: { include: { department: true }, orderBy: { thaiYear: 'desc' } } } });
        if (!target) return res.status(404).json({ error: 'ไม่พบผู้ใช้' });
        if (target.role === 'SUPER_ADMIN') return res.status(400).json({ error: 'ผู้ดูแลระบบเข้าได้ทุกปีอยู่แล้ว' });
        const access = req.body?.access === 'view' ? 'view' : 'edit';
        if (id === req.user!.userId && access === 'view' && !isSuper(req)) return res.status(400).json({ error: 'ตั้งปีของตัวเองเป็นดูอย่างเดียวไม่ได้' });
        const existing = target.years.find(y => y.thaiYear === year);
        if (existing) {
            await prisma.userYear.update({ where: { id: existing.id }, data: { access } });
        } else {
            // Start from the nearest year they already have (same unit name in the new year, if it exists)
            const src = [...target.years].sort((a, b) => Math.abs(a.thaiYear - year) - Math.abs(b.thaiYear - year))[0];
            const dept = src?.department ? await prisma.department.findFirst({ where: { name: src.department.name, thaiYear: year } }) : null;
            await prisma.userYear.create({
                data: {
                    userId: id, thaiYear: year, access,
                    role: 'USER', permissions: src?.permissions ?? getDefaultPermissions('USER'),
                    departmentId: dept?.id ?? null, subDepartment: src?.subDepartment ?? null, position: src?.position ?? null,
                },
            });
        }
        const [u] = await loadUsers({ id });
        return res.json(asOfYear(u, req.user!.year, true));
    } catch (error) {
        console.error('Error setting user year:', error);
        return res.status(500).json({ error: 'บันทึกปีการทำงานของผู้ใช้ไม่สำเร็จ' });
    }
};

export const removeUserYear = async (req: AuthRequest, res: Response) => {
    try {
        const id = String(req.params.id), year = Number(req.params.year);
        if (!(await canManageYear(req, year))) return res.status(403).json({ error: `คุณไม่มีสิทธิ์จัดการผู้ใช้ของปี ${year}` });
        if (id === req.user!.userId && year === req.user!.year && !isSuper(req)) return res.status(400).json({ error: 'นำตัวเองออกจากปีที่กำลังทำงานอยู่ไม่ได้' });
        const r = await leaveYear(id, year);
        const [u] = await loadUsers({ id });
        return u ? res.json({ ...asOfYear(u, req.user!.year, true), ...r }) : res.status(404).json({ error: 'ไม่พบผู้ใช้' });
    } catch (error) {
        console.error('Error removing user year:', error);
        return res.status(500).json({ error: 'นำผู้ใช้ออกจากปีไม่สำเร็จ' });
    }
};

export const bulkUploadUsers = async (req: AuthRequest, res: Response) => {
    try {
        if (!req.file) {
            return res.status(400).json({ error: "ไม่มีไฟล์อัปโหลด" });
        }

        const records = parse(req.file.buffer, {
            columns: true,
            skip_empty_lines: true,
            trim: true
        });

        // role column: ผู้ดูแลระบบ / SUPER_ADMIN, or a permission set for a ผู้ใช้งาน (old role names still work)
        const ROLE_MAP: Record<string, { role: string; preset: string }> = {
            'ผู้ดูแลระบบ': { role: 'SUPER_ADMIN', preset: 'SUPER_ADMIN' }, SUPER_ADMIN: { role: 'SUPER_ADMIN', preset: 'SUPER_ADMIN' },
            'ผู้ใช้งาน': { role: 'USER', preset: 'USER' }, USER: { role: 'USER', preset: 'USER' },
            'เจ้าหน้าที่': { role: 'USER', preset: 'ADMIN' }, ADMIN: { role: 'USER', preset: 'ADMIN' },
            'ผู้จัดการการเงิน': { role: 'USER', preset: 'FINANCE' }, 'การเงิน': { role: 'USER', preset: 'FINANCE' }, FINANCE: { role: 'USER', preset: 'FINANCE' },
            'ผู้ใช้ทั่วไป': { role: 'USER', preset: 'VIEWER' }, VIEWER: { role: 'USER', preset: 'VIEWER' },
        };

        const results = {
            total: records.length,
            success: 0,
            updated: 0,
            failed: 0,
            errors: [] as any[]
        };

        // Cache departments for performance
        // Units of the working year only; every row lands in the working year
        const year = req.user!.year;
        const allDepts = await prisma.department.findMany({ where: { thaiYear: year } });
        const putInYear = (userId: string, role: string, permissions: string[], departmentId: string | null, subDepartment: string | null) =>
            role === 'SUPER_ADMIN' ? Promise.resolve() : prisma.userYear.upsert({
                where: { userId_thaiYear: { userId, thaiYear: year } },
                create: { userId, thaiYear: year, role, permissions, departmentId, subDepartment },
                update: { role, permissions, ...(departmentId ? { departmentId } : {}), ...(subDepartment ? { subDepartment } : {}) },
            });

        for (const [index, record] of (records as any[]).entries()) {
            try {
                const username = record.username || record['ชื่อผู้ใช้'];
                const password = record.password || record['รหัสผ่าน'] || '';
                const name = record.name || record['ชื่อ'];
                const deptName = record.department || record['หน่วยงาน'];
                const subDeptName = record.subDepartment || record['สังกัด'];
                const roleInput = record.role || record['ระดับสิทธิ์'] || 'ผู้ใช้งาน';

                if (!username) {
                    results.failed++;
                    results.errors.push({ row: index + 2, error: "ไม่มีชื่อผู้ใช้" });
                    continue;
                }

                const mapped = ROLE_MAP[roleInput] ?? { role: 'USER', preset: 'USER' };
                const targetRole = mapped.role;

                // Resolve department
                let deptId = null;
                if (deptName) {
                    const dept = allDepts.find(d => d.name === deptName);
                    if (dept) deptId = dept.id;
                }

                // an existing account keeps its password unless the file gives a new one;
                // a new account needs a password that meets the rule (no default password)
                const existing0 = await prisma.user.findUnique({ where: { username }, select: { id: true } });
                if (password || !existing0) {
                    const pwErr = passwordProblem(password);
                    if (pwErr) { results.failed++; results.errors.push({ row: index + 2, error: pwErr }); continue; }
                }
                const passwordHash = password ? await bcrypt.hash(password, 10) : null;
                const permissions = getDefaultPermissions(mapped.preset);
                const extraPerms = notGrantable(req, permissions);
                if (extraPerms.length) { results.failed++; results.errors.push({ row: index + 2, error: `ให้สิทธิ์ที่ตัวเองไม่มีไม่ได้ (${roleInput})` }); continue; }

                // Check for existing user
                const existingUser = await prisma.user.findUnique({ where: { username } });
                if (req.user!.role !== 'SUPER_ADMIN' && (targetRole === 'SUPER_ADMIN' || existingUser?.role === 'SUPER_ADMIN')) {
                    results.failed++;
                    results.errors.push({ row: index + 2, error: 'เฉพาะผู้ดูแลระบบเท่านั้นที่จัดการบัญชีผู้ดูแลระบบได้' });
                    continue;
                }

                if (existingUser) {
                    // Update
                    await prisma.user.update({
                        where: { id: existingUser.id },
                        data: {
                            name: name || username,
                            ...(passwordHash ? { passwordHash, tokenVersion: { increment: 1 } } : {}),
                            role: targetRole,
                            departmentId: deptId || existingUser.departmentId,
                            subDepartment: subDeptName || existingUser.subDepartment,
                            permissions
                        }
                    });
                    await putInYear(existingUser.id, targetRole, permissions, deptId, subDeptName || null);
                    results.updated++;
                    results.success++;
                } else {
                    // Create
                    if (targetRole === 'SUPER_ADMIN') {
                        const count = await prisma.user.count({ where: { role: 'SUPER_ADMIN' } });
                        if (count >= MAX_SUPER_ADMINS) {
                            results.failed++;
                            results.errors.push({ row: index + 2, error: `ไม่สามารถสร้างผู้ดูแลระบบเพิ่มได้ (ครบ ${MAX_SUPER_ADMINS} คนแล้ว)` });
                            continue;
                        }
                    }

                    const created = await prisma.user.create({
                        data: {
                            username,
                            passwordHash: passwordHash!, // required above for new accounts
                            name: name || username,
                            role: targetRole,
                            departmentId: deptId,
                            subDepartment: subDeptName || null,
                            permissions
                        }
                    });
                    await putInYear(created.id, targetRole, permissions, deptId, subDeptName || null);
                    results.success++;
                }
            } catch (err: any) {
                console.error(`Row ${index + 2} error:`, err);
                results.failed++;
                results.errors.push({ row: index + 2, error: err.message });
            }
        }

        return res.json(results);
    } catch (error) {
        console.error("Bulk upload error:", error);
        return res.status(500).json({ error: "การอัปโหลดไฟล์ล้มเหลว" });
    }
};

// ═══ Get Permissions Catalog (for frontend UI) ═══
export const getPermissionsCatalog = async (_req: Request, res: Response) => {
    try {
        return res.json({
            catalog: PERMISSION_CATALOG,
            roles: ROLES.map(r => ({ role: r, label: ROLE_LABELS[r] })),
            presets: PERMISSION_PRESETS,
            rolePresets: ROLE_PRESETS, // older clients
        });
    } catch (error) {
        console.error('Error fetching permissions catalog:', error);
        return res.status(500).json({ error: 'Failed to fetch permissions catalog' });
    }
};

// Names of system users for responsible-person pickers (any signed-in user).
// ?year= sorts that year's people first and shows their position there; defaults to the working year.
export const getUserDirectory = async (req: AuthRequest, res: Response) => {
    try {
        const y = parseInt(String(req.query.year ?? ''), 10);
        const year = Number.isFinite(y) && y > 2400 && y < 2700 ? y : req.user!.year;
        res.json(await userDirectory(year));
    } catch (error) {
        console.error('Error loading user directory:', error);
        res.status(500).json({ error: 'โหลดรายชื่อผู้ใช้งานไม่สำเร็จ' });
    }
};
