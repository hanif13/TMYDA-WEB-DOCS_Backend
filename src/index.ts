import dotenv from 'dotenv';
// Load environment variables immediately
dotenv.config();

import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import morgan from 'morgan';

// Routes imports
import authRoutes from './routes/auth.routes';
import userRoutes from './routes/user.routes';
import documentRoutes from './routes/document.routes';
import documentRequestRoutes from './routes/documentRequest.routes';
import projectRoutes from './routes/project.routes';
import financeRoutes from './routes/finance.routes';
import committeeRoutes from './routes/committee.routes';
import departmentRoutes from './routes/department.routes';
import uploadRoutes from './routes/upload.routes';
import transliterationRoutes from './routes/transliteration.routes';
import path from 'path';



import systemSettingsRoutes from './routes/system-settings.routes';
import activityLogRoutes from './routes/activityLog.routes';
import eventRoutes from './routes/event.routes';
import memberRoutes from './routes/member.routes';
import filesRoutes from './routes/files.routes';
import mediaRoutes from './routes/media.routes';
import notificationRoutes from './routes/notification.routes';
import { memberAdminRoutes, memberRoutes as siteMemberRoutes } from './routes/site-member.routes';
import { siteAdminRoutes, sitePublicRoutes } from './routes/site.routes';

const app = express();
const PORT = process.env.PORT || 4000;

// Middleware
import { context } from './lib/context';
import { startEventReminders } from './lib/event-reminders';
import { liveStream, liveVersion, watchSiteChanges } from './lib/site-live';

// Security headers (no X-Powered-By, nosniff, HSTS …). Web 2 shows PDFs from /files inside an
// iframe, so framing is allowed for the web-2 origins only (frame-ancestors) and the CSP is kept
// minimal: a full default-src policy can stop the browser's built-in PDF viewer.
const corsOrigins = (process.env.CORS_ORIGIN || 'http://localhost:3000').split(',').map(o => o.trim());
app.disable('x-powered-by');
app.use(helmet({
    crossOriginResourcePolicy: { policy: 'cross-origin' },
    frameguard: false,
    contentSecurityPolicy: {
        useDefaults: false,
        directives: { 'default-src': helmet.contentSecurityPolicy.dangerouslyDisableDefaultSrc, 'frame-ancestors': ["'self'", ...corsOrigins], 'base-uri': ["'self'"], 'form-action': ["'self'"] },
    },
}));

app.use(cors({
    origin: corsOrigins,
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'X-Year'] // X-Year = working year (lib/year-access)
}));
app.use(morgan('dev'));
app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: true, limit: '1mb' }));

// Initialize AsyncLocalStorage for every request
app.use((req, res, next) => {
    context.run({}, next);
});

// Web 1 live updates: notice admin changes, and stream them to open web-1 pages (lib/site-live)
app.use(watchSiteChanges);
app.get('/api/public/live', liveStream);
app.get('/api/public/version', liveVersion);

// Health check
app.get('/api', (req, res) => {
    res.json({ message: 'Fityatulhak API is running (Node.js/Express)', status: 'ok' });
});

// API Routes
app.use('/api/auth', authRoutes);
app.use('/api/users', userRoutes);
app.use('/api/documents', documentRoutes);
app.use('/api/document-requests', documentRequestRoutes);
app.use('/api/projects', projectRoutes);
app.use('/api/finance', financeRoutes);
app.use('/api/departments', departmentRoutes);
app.use('/api/committee', committeeRoutes);
app.use('/api/upload', uploadRoutes);
app.use('/api/transliteration', transliterationRoutes);
app.use('/api/logs', activityLogRoutes);
app.use('/api/system-settings', systemSettingsRoutes);
app.use('/api/events', eventRoutes);
app.use('/api/notifications', notificationRoutes);
app.use('/api/members', memberRoutes);
app.use('/api/media-posts', mediaRoutes);
app.use('/api/site', siteAdminRoutes);      // จัดการเว็บไซต์หลัก (admin)
app.use('/api/site', memberAdminRoutes);    // สมาชิกเว็บไซต์ (admin)
app.use('/api/member', siteMemberRoutes);   // สมาชิกเว็บไซต์ (สมัคร/เข้าสู่ระบบ)
app.use('/api/public', sitePublicRoutes);   // เว็บไซต์หลัก (public, read-only)

// Stored files (Railway bucket) — public read via signed redirect
app.use('/files', filesRoutes);

// Serve static files from uploads folder
app.use('/uploads', express.static(path.join(process.cwd(), 'uploads')));

// Global Error Handler
app.use((err: any, req: express.Request, res: express.Response, next: express.NextFunction) => {
    console.error(`🔥 Uncaught Exception: ${err.message}`);
    console.error(err.stack);
    // details stay in the server log; clients only see them in local development
    const dev = process.env.NODE_ENV === 'development';
    res.status(err?.status && err.status < 500 ? err.status : 500).json({
        error: err?.status && err.status < 500 ? 'คำขอไม่ถูกต้อง' : 'เกิดข้อผิดพลาดภายในเซิร์ฟเวอร์',
        ...(dev ? { message: err.message, stack: err.stack } : {}),
    });
});

app.listen(PORT, () => {
    console.log(`🚀 Server is running on port ${PORT}`);
    startEventReminders(); // calendar reminders, checked once a minute
});

export default app;
