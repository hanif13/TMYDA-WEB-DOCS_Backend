import { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';

import { prisma } from '../lib/prisma';
import { context } from '../lib/context';
import { hasPermission as checkPermission } from '../config/permissions.config';
import { applyYear } from '../lib/year-access';

// Extend Express Request to include user
export interface AuthRequest extends Request {
    user?: {
        userId: string;
        username: string;
        role: string;
        permissions: string[];
        /** working year (X-Year) and this user's rights in it — see lib/year-access */
        year: number;
        access: string;
        departmentId: string | null;
        departmentName: string | null;
    };
}

export const authenticateToken = async (req: AuthRequest, res: Response, next: NextFunction) => {
    const authHeader = req.headers['authorization'];
    const token = authHeader && authHeader.split(' ')[1];

    if (!token) {
        return res.status(401).json({ error: 'กรุณาเข้าสู่ระบบก่อนดำเนินการ' });
    }

    try {
        const secret = process.env.JWT_SECRET;
        if (!secret) {
            console.error('❌ JWT_SECRET is not set in environment.');
            return res.status(500).json({ error: 'เซิร์ฟเวอร์ยังไม่พร้อมใช้งาน' });
        }

        const decoded = jwt.verify(token, secret) as any;
        
        // 🚨 Security Fix: Verify that the user still exists in the database!
        const userInDb = await prisma.user.findUnique({
            where: { id: decoded.userId }
        });

        if (!userInDb) {
            return res.status(403).json({ error: 'บัญชีผู้ใช้นี้ถูกระงับหรือลบออกจากระบบแล้ว' });
        }

        // Sync fresh data from DB (in case admin changed their role mid-session)
        req.user = {
            userId: userInDb.id,
            username: userInDb.username,
            role: userInDb.role,
            permissions: userInDb.permissions,
            year: 0, access: 'view', departmentId: null, departmentName: null,
        };
        // Role / permissions / department of the working year (403 if the year is not granted)
        try {
            if (!(await applyYear(req, res, userInDb))) return;
        } catch (e) {
            console.error('Working-year check failed:', e);
            return res.status(500).json({ error: 'ตรวจสอบสิทธิ์ปีการทำงานไม่สำเร็จ' });
        }
        
        const store = context.getStore();
        if (store) {
            store.userId = userInDb.id;
            store.username = userInDb.username;
        }
        
        next();
    } catch (err) {
        console.error('JWT verification error:', err);
        return res.status(401).json({ error: 'เซสชันหมดอายุ กรุณาเข้าสู่ระบบใหม่' });
    }
};

// Allow SUPER_ADMIN and ADMIN (backward compatible)
export const authorizeAdmin = async (req: AuthRequest, res: Response, next: NextFunction) => {
    const user = req.user;
    // Backward compatible: check role OR granular permissions
    if (user?.role === 'SUPER_ADMIN' || user?.role === 'ADMIN') {
        return next();
    }
    return res.status(403).json({ error: 'คุณไม่มีสิทธิ์ในการดำเนินการนี้ (Admin Only)' });
};

// Allow SUPER_ADMIN and FINANCE for finance write operations
export const authorizeFinance = async (req: AuthRequest, res: Response, next: NextFunction) => {
    const user = req.user;
    if (user?.role === 'FINANCE' || user?.role === 'SUPER_ADMIN') {
        return next();
    }
    // Also check granular permission
    if (user?.permissions && checkPermission(user.permissions, 'income_expense.edit')) {
        return next();
    }
    return res.status(403).json({ error: 'คุณไม่มีสิทธิ์ในการดำเนินการนี้ (Finance Only)' });
};

// Allow SUPER_ADMIN only
export const authorizeSuperAdmin = async (req: AuthRequest, res: Response, next: NextFunction) => {
    const user = req.user;
    if (user?.role !== 'SUPER_ADMIN') {
        return res.status(403).json({ error: 'คุณไม่มีสิทธิ์ในการดำเนินการนี้ (Super Admin Only)' });
    }
    next();
};

/** Passes when the user holds any one of these permissions (or is SUPER_ADMIN). */
export const authorizeAnyPermission = (permissions: string[]) => {
    return async (req: AuthRequest, res: Response, next: NextFunction) => {
        const user = req.user;
        if (!user) return res.status(401).json({ error: 'กรุณาเข้าสู่ระบบก่อน' });
        if (user.role === 'SUPER_ADMIN' || permissions.some(p => checkPermission(user.permissions, p))) return next();
        return res.status(403).json({ error: `คุณไม่มีสิทธิ์ในการดำเนินการนี้ (${permissions.join(' / ')})` });
    };
};

// Granular permission check — checks user.permissions array
export const authorizePermission = (permission: string) => {
    return async (req: AuthRequest, res: Response, next: NextFunction) => {
        const user = req.user;
        if (!user) {
            return res.status(401).json({ error: 'กรุณาเข้าสู่ระบบก่อน' });
        }
        // SUPER_ADMIN always passes
        if (user.role === 'SUPER_ADMIN') {
            return next();
        }
        // Check granular permissions
        if (checkPermission(user.permissions, permission)) {
            return next();
        }
        return res.status(403).json({ error: `คุณไม่มีสิทธิ์ในการเข้าถึง (${permission})` });
    };
};

