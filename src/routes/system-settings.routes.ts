// ตั้งค่าระบบ (หน้า /settings ของเว็บ 2): ข้อมูลองค์กร ผู้รับผิดชอบเอกสาร และตัวเลือกการแจ้งเตือน
// Stored as one SiteSetting row ("systemSettings"); GET also reports whether the main systems answer.
import { Router, Response } from 'express';
import { prisma } from '../lib/prisma';
import { authenticateToken, authorizeAnyPermission, authorizePermission, AuthRequest } from '../middleware/auth.middleware';

const KEY = 'systemSettings';
const TEXT = ['orgName', 'orgNameEn', 'fiscalYear', 'phone', 'address', 'docApprover', 'docReviewer', 'secretary'] as const;
const BOOL = ['notifyNewRequest', 'notifyBudget', 'notifyProject'] as const;

function clean(input: any) {
    const out: Record<string, unknown> = {};
    for (const k of TEXT) if (typeof input?.[k] === 'string') out[k] = input[k].trim().slice(0, 300);
    for (const k of BOOL) if (typeof input?.[k] === 'boolean') out[k] = input[k];
    if (input?.totalBudget !== undefined && input.totalBudget !== '') {
        const n = Number(input.totalBudget);
        if (Number.isFinite(n) && n >= 0) out.totalBudget = n;
    }
    return out;
}

async function health() {
    const probe = async (fn: () => Promise<number>) => { try { return { ok: true, count: await fn() }; } catch { return { ok: false, count: 0 }; } };
    const [documents, finance, projects] = await Promise.all([
        probe(() => prisma.document.count()),
        probe(() => prisma.transaction.count()),
        probe(() => prisma.project.count()),
    ]);
    return { documents, finance, projects };
}

const router = Router();

router.get('/', authenticateToken as any, authorizeAnyPermission(['settings.view', 'settings.edit']) as any, async (_req: AuthRequest, res: Response) => {
    try {
        const row = await prisma.siteSetting.findUnique({ where: { key: KEY } });
        res.json({ settings: (row?.value as object) || null, updatedAt: row?.updatedAt ?? null, health: await health() });
    } catch (e) { console.error('system settings', e); res.status(500).json({ error: 'โหลดการตั้งค่าไม่สำเร็จ' }); }
});

router.put('/', authenticateToken as any, authorizePermission('settings.edit') as any, async (req: AuthRequest, res: Response) => {
    try {
        const old = await prisma.siteSetting.findUnique({ where: { key: KEY } });
        const value = { ...((old?.value as object) || {}), ...clean(req.body) };
        const row = await prisma.siteSetting.upsert({ where: { key: KEY }, create: { key: KEY, value }, update: { value } });
        res.json({ settings: row.value, updatedAt: row.updatedAt });
    } catch (e) { console.error('system settings', e); res.status(500).json({ error: 'บันทึกการตั้งค่าไม่สำเร็จ' }); }
});

export default router;
