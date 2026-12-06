import { Request, Response } from 'express';
import { prisma } from '../lib/prisma';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { staffLockedFor, staffLoginFailed, staffLoginSucceeded } from '../lib/security';

/** Staff login token (24h). v = the account's tokenVersion, so a password change ends older tokens. */
export function signStaffToken(user: { id: string; username: string; role: string; permissions: string[]; tokenVersion: number }) {
    return jwt.sign(
        { userId: user.id, username: user.username, role: user.role, permissions: user.permissions, v: user.tokenVersion },
        process.env.JWT_SECRET as string,
        { expiresIn: '24h' }
    );
}

// compared against when the username does not exist, so both cases take the same time
const DUMMY_HASH = bcrypt.hashSync('not-a-real-password-0', 10);

export const login = async (req: Request, res: Response) => {
    try {
        const { username, password } = req.body;
        const normalizedUsername = username?.trim();

        if (!normalizedUsername || !password || typeof password !== 'string' || typeof normalizedUsername !== 'string') {
            return res.status(400).json({ error: 'กรุณากรอกชื่อผู้ใช้และรหัสผ่าน' });
        }
        const lockedMinutes = staffLockedFor(normalizedUsername);
        if (lockedMinutes) return res.status(429).json({ error: `บัญชีนี้ถูกล็อกชั่วคราวเพราะใส่รหัสผ่านผิดหลายครั้ง กรุณาลองใหม่ใน ${lockedMinutes} นาที` });

        const user = await prisma.user.findUnique({
            where: { username: normalizedUsername },
            include: { department: true, years: { include: { department: true }, orderBy: { thaiYear: 'desc' } } }
        });

        const isPasswordValid = await bcrypt.compare(password.slice(0, 128), user?.passwordHash ?? DUMMY_HASH);
        if (!user || !isPasswordValid) {
            staffLoginFailed(normalizedUsername);
            return res.status(401).json({ error: 'ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง' });
        }
        staffLoginSucceeded(normalizedUsername);

        const secret = process.env.JWT_SECRET;
        if (!secret) {
            console.error('❌ JWT_SECRET is not set in environment.');
            return res.status(500).json({ error: 'เซิร์ฟเวอร์ยังไม่พร้อมใช้งาน' });
        }

        const token = signStaffToken(user);

        // Rights shown right after login = the latest year this person works in
        // (the portal refreshes them for the year it opens; the API always re-checks)
        const isSuper = user.role === 'SUPER_ADMIN';
        const latest = isSuper ? null : user.years[0] ?? null;
        return res.json({
            token,
            user: {
                id: user.id,
                username: user.username,
                name: user.name,
                role: isSuper ? 'SUPER_ADMIN' : 'USER',
                permissions: isSuper ? user.permissions : (latest?.permissions ?? []),
                department: isSuper ? user.department?.name : latest?.department?.name,
                subDepartment: isSuper ? user.subDepartment : latest?.subDepartment,
                years: isSuper ? null : user.years.map(y => y.thaiYear),
            }
        });
    } catch (error) {
        console.error('Login error:', error);
        return res.status(500).json({ error: 'เกิดข้อผิดพลาดในการเข้าสู่ระบบ' });
    }
};
