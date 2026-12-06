import { Router } from 'express';
import { login } from '../controllers/auth.controller';
import { limiter } from '../lib/security';
import { authenticateToken, AuthRequest } from '../middleware/auth.middleware';
import { prisma } from '../lib/prisma';
import { clearFileCookie, issueFileCookie } from '../lib/file-session';

const router = Router();

// 20 failed logins per IP per 15 minutes (successful logins are not counted);
// each username also locks for 15 minutes after 5 wrong passwords (auth.controller).
const loginLimiter = limiter({
    windowMs: 15 * 60 * 1000, max: 20, skipSuccessfulRequests: true,
    message: 'เข้าสู่ระบบผิดหลายครั้ง กรุณารอ 15 นาทีแล้วลองใหม่',
});

router.post('/login', loginLimiter, login);

// Cookie that lets this browser open private files (documents, finance, signatures) — see lib/file-session
router.post('/file-session', authenticateToken as any, async (req: AuthRequest, res) => {
    const u = await prisma.user.findUnique({ where: { id: req.user!.userId }, select: { id: true, tokenVersion: true } });
    if (!u) return res.status(401).json({ error: 'กรุณาเข้าสู่ระบบใหม่' });
    issueFileCookie(res, u);
    res.json({ ok: true });
});
router.delete('/file-session', (_req, res) => { clearFileCookie(res); res.json({ ok: true }); });

export default router;
