import { Router } from 'express';
import { login } from '../controllers/auth.controller';
import { limiter } from '../lib/security';

const router = Router();

// 20 failed logins per IP per 15 minutes (successful logins are not counted);
// each username also locks for 15 minutes after 5 wrong passwords (auth.controller).
const loginLimiter = limiter({
    windowMs: 15 * 60 * 1000, max: 20, skipSuccessfulRequests: true,
    message: 'เข้าสู่ระบบผิดหลายครั้ง กรุณารอ 15 นาทีแล้วลองใหม่',
});

router.post('/login', loginLimiter, login);

export default router;
