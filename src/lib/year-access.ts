// ============================================================
// Working-year separation. Every request carries the working year (X-Year header from the portal).
// A user can open a year only if they have a UserYear row for it (SUPER_ADMIN: every year); their
// role, permissions, department and position come from that row. "view" access strips every
// editing permission and blocks writes for that year.
// ============================================================
import { Response, NextFunction } from 'express';
import { prisma } from './prisma';
import { PERMISSION_CATALOG } from '../config/permissions.config';
import type { AuthRequest } from '../middleware/auth.middleware';

const VIEW_KEYS = new Set(PERMISSION_CATALOG.flatMap(g => g.permissions.filter(p => p.type === 'view').map(p => p.key)));
export const viewOnly = (perms: string[]) => perms.filter(p => VIEW_KEYS.has(p));

/** Endpoints that work without access to the year (own account, list of my years). */
const PERSONAL = [/^\/api\/auth\/file-session$/, /^\/api\/events\/personal(\/|$)/, /^\/api\/events\/[^/]+\/reminders$/, /^\/api\/users\/me(\/|$)/, /^\/api\/users\/permissions-catalog$/, /^\/api\/projects\/plans\/years$/];
export const isPersonalPath = (path: string) => PERSONAL.some(re => re.test(path));

/** Endpoints allowed to name another year than the working one (they check rights themselves). */
const CROSS_YEAR = [/^\/api\/projects\/plans(\/|$)/, /^\/api\/users\/[^/]+\/years\//, /^\/api\/users\/?$/];
const isCrossYearPath = (path: string) => CROSS_YEAR.some(re => re.test(path));

export async function latestPlanYear() {
    return (await prisma.annualPlan.findFirst({ orderBy: { thaiYear: 'desc' }, select: { thaiYear: true } }))?.thaiYear ?? null;
}

/** Years this account can open. */
export async function yearsOf(user: { id: string; role: string }) {
    if (user.role === 'SUPER_ADMIN') return (await prisma.annualPlan.findMany({ select: { thaiYear: true } })).map(p => p.thaiYear).sort((a, b) => b - a);
    return (await prisma.userYear.findMany({ where: { userId: user.id }, select: { thaiYear: true } })).map(m => m.thaiYear).sort((a, b) => b - a);
}

/** Override a parsed query value (Express 5 makes req.query a getter). */
function setQuery(req: AuthRequest, key: string, value: string) {
    Object.defineProperty(req, 'query', { value: { ...req.query, [key]: value }, writable: true, configurable: true, enumerable: true });
}

/**
 * Resolve the working year and this user's rights in it. Returns false when it already answered (403).
 * Called by authenticateToken after the account is loaded.
 */
export async function applyYear(req: AuthRequest, res: Response, user: { id: string; role: string; permissions: string[] }) {
    const path = (req.baseUrl || '') + (req.path || '');
    const isSuper = user.role === 'SUPER_ADMIN';
    const header = parseInt(String(req.headers['x-year'] ?? ''), 10);
    const memberships = isSuper ? [] : await prisma.userYear.findMany({ where: { userId: user.id }, include: { department: { select: { name: true } } } });

    let year = Number.isFinite(header) ? header : NaN;
    if (!Number.isFinite(year)) {
        // No header: the latest year this person can open
        year = isSuper ? (await latestPlanYear()) ?? NaN : memberships.length ? Math.max(...memberships.map(m => m.thaiYear)) : NaN;
    }
    const m = memberships.find(x => x.thaiYear === year) ?? null;

    if (!isSuper && !m && !isPersonalPath(path)) {
        res.status(403).json({ error: Number.isFinite(year) ? `คุณไม่มีสิทธิ์เข้าถึงข้อมูลปี ${year}` : 'บัญชีนี้ยังไม่ได้รับสิทธิ์ปีการทำงานใด กรุณาติดต่อผู้ดูแลระบบ', code: 'YEAR_FORBIDDEN' });
        return false;
    }
    const access = isSuper ? 'edit' : (m?.access ?? 'view');
    const perms = isSuper ? user.permissions : m ? (access === 'view' ? viewOnly(m.permissions) : m.permissions) : [];
    req.user = {
        ...req.user!,
        role: isSuper ? 'SUPER_ADMIN' : 'USER',
        permissions: perms,
        year: Number.isFinite(year) ? year : 0,
        access,
        departmentId: m?.departmentId ?? null,
        departmentName: m?.department?.name ?? null,
    };

    if (isSuper) return true;

    if (access === 'view' && req.method !== 'GET' && !isPersonalPath(path)) {
        res.status(403).json({ error: `ปี ${year} เปิดให้คุณดูได้อย่างเดียว`, code: 'YEAR_READ_ONLY' });
        return false;
    }
    if (!isCrossYearPath(path)) {
        // Lists default to the working year; naming another year is refused
        const q = req.query?.year;
        if (q === undefined || q === '' || q === 'all') setQuery(req, 'year', String(year));
        else if (Number(q) !== year) { res.status(403).json({ error: `คุณไม่มีสิทธิ์เข้าถึงข้อมูลปี ${q}`, code: 'YEAR_FORBIDDEN' }); return false; }
        const b = (req.body as any)?.thaiYear;
        if (b !== undefined && b !== null && b !== '' && Number(b) !== year) { res.status(403).json({ error: `บันทึกข้อมูลข้ามปีไม่ได้ (ปีทำงาน ${year})`, code: 'YEAR_FORBIDDEN' }); return false; }
    }
    return true;
}

/** The year to store on a new record: the working year (SUPER_ADMIN may name another). */
export function yearFor(req: AuthRequest, bodyYear?: unknown) {
    const n = Number(bodyYear);
    if (req.user?.role === 'SUPER_ADMIN' && Number.isFinite(n) && n > 2400) return n;
    return req.user!.year;
}

/** Route guard for /:id routes: the record must belong to the working year. */
export const recordInYear = (findYear: (id: string) => Promise<number | null | undefined>, param = 'id') =>
    async (req: AuthRequest, res: Response, next: NextFunction) => {
        if (req.user?.role === 'SUPER_ADMIN') return next();
        try {
            const y = await findYear(String(req.params[param]));
            if (y !== null && y !== undefined && y !== req.user!.year) {
                return res.status(403).json({ error: `รายการนี้เป็นข้อมูลปี ${y} ซึ่งไม่ใช่ปีทำงานของคุณ`, code: 'YEAR_FORBIDDEN' });
            }
            next();
        } catch { next(); }
    };

export const yearOf = {
    document: (id: string) => prisma.document.findUnique({ where: { id }, select: { thaiYear: true } }).then(r => r?.thaiYear),
    transaction: (id: string) => prisma.transaction.findUnique({ where: { id }, select: { thaiYear: true } }).then(r => r?.thaiYear),
    request: (id: string) => prisma.documentRequest.findUnique({ where: { id }, select: { thaiYear: true } }).then(r => r?.thaiYear),
    step: (id: string) => prisma.approvalStep.findUnique({ where: { id }, select: { request: { select: { thaiYear: true } } } }).then(r => r?.request.thaiYear),
    event: (id: string) => prisma.event.findUnique({ where: { id }, select: { thaiYear: true } }).then(r => r?.thaiYear),
    committee: (id: string) => prisma.committeeMember.findUnique({ where: { id }, select: { thaiYear: true } }).then(r => r?.thaiYear),
    project: (id: string) => prisma.project.findUnique({ where: { id }, select: { annualPlan: { select: { thaiYear: true } } } }).then(r => r?.annualPlan.thaiYear),
    department: (id: string) => prisma.department.findUnique({ where: { id }, select: { thaiYear: true } }).then(r => r?.thaiYear),
};

/** Name / position / signature of a person as of a year (position is per year; signature is personal). */
export async function personInYear(userId: string | null | undefined, year: number | null | undefined) {
    if (!userId) return null;
    const u = await prisma.user.findUnique({ where: { id: userId }, select: { name: true, position: true, signatureUrl: true, role: true } });
    if (!u) return null;
    const m = year ? await prisma.userYear.findUnique({ where: { userId_thaiYear: { userId, thaiYear: year } }, select: { position: true } }) : null;
    return { name: u.name, position: m?.position ?? u.position, signatureUrl: u.signatureUrl };
}

/** Does this user hold a permission in a given year? */
export async function userCanInYear(userId: string, year: number, perm: string) {
    const u = await prisma.user.findUnique({ where: { id: userId }, select: { role: true } });
    if (!u) return false;
    if (u.role === 'SUPER_ADMIN') return true;
    const m = await prisma.userYear.findUnique({ where: { userId_thaiYear: { userId, thaiYear: year } } });
    if (!m) return false;
    const perms = m.access === 'view' ? viewOnly(m.permissions) : m.permissions;
    return perms.includes(perm) || perms.includes('all');
}
