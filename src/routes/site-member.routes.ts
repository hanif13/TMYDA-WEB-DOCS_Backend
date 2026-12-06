import { Router } from 'express';
import { globalLimiter, limiter, proxyConfigured } from '../lib/security';
import multer from 'multer';
import { authenticateToken, authorizePermission } from '../middleware/auth.middleware';
import * as emailTpl from '../controllers/email-template.controller';
import { memberAuth, requireApproved } from '../lib/member-auth';
import * as m from '../controllers/site-member.controller';
import * as admin from '../controllers/site-member-admin.controller';
import * as mailing from '../controllers/site-mailing.controller';
import { memberCourseDetail } from '../controllers/site-content.controller';

// Requests come from the public website server; the key includes the email so one
// busy network does not block everyone, while repeated attempts on one account are slowed.
const limit = (max: number) => limiter({ windowMs: 15 * 60 * 1000, max, extraKey: req => String(req.body?.email || '').toLowerCase() });
// Routes that send an email also have a site-wide daily cap (protects the mail quota).
const DAY = 24 * 60 * 60 * 1000;
const mailCap = (max: number) => globalLimiter({ windowMs: DAY, max });
// per visitor, any email — only once web 1 passes the visitor's address (PROXY_SHARED_SECRET);
// before that every visitor arrives from Vercel's address and would share this limit
const perIp = (max: number) => proxyConfigured ? limiter({ windowMs: 60 * 60 * 1000, max }) : ((_req: unknown, _res: unknown, next: () => void) => next());

// ─── /api/member/* (สมาชิกเว็บไซต์) ─────────────────────────
export const memberRoutes = Router();
memberRoutes.post('/register', perIp(5), limit(10), mailCap(60), m.register);
memberRoutes.post('/verify', limit(30), m.verifyEmail);
memberRoutes.post('/resend-verification', perIp(10), limit(5), mailCap(40), m.resendVerification);
memberRoutes.post('/login', limit(20), m.login);
memberRoutes.post('/forgot-password', perIp(10), limit(5), mailCap(40), m.forgotPassword);
memberRoutes.post('/reset-password', limit(10), m.resetPassword);

memberRoutes.post('/unsubscribe', limit(20), mailing.unsubscribe);
memberRoutes.get('/me', memberAuth as any, m.me);
memberRoutes.put('/me', memberAuth as any, m.updateMe);
memberRoutes.put('/me/fee', memberAuth as any, m.updateMyFee);
memberRoutes.put('/me/application', memberAuth as any, m.updateMyApplication);
memberRoutes.get('/me/bookmarks', memberAuth as any, m.listBookmarks);
memberRoutes.post('/me/bookmarks', memberAuth as any, m.addBookmark);
memberRoutes.delete('/me/bookmarks', memberAuth as any, m.removeBookmark);
// slip images are compressed by the website first; the hard cap stops anything large reaching storage
const slipUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: m.SLIP_MAX_BYTES, files: 1 } });
memberRoutes.post('/me/payments', memberAuth as any, (req, res, next) => slipUpload.single('slip')(req, res, (err: any) =>
    err ? res.status(400).json({ error: err.code === 'LIMIT_FILE_SIZE' ? 'ไฟล์สลิปใหญ่เกิน 1 MB' : 'อัปโหลดไฟล์ไม่สำเร็จ' }) : next()), m.submitMyPayment as any);
memberRoutes.post('/me/password', memberAuth as any, m.changePassword);
memberRoutes.post('/me/resubmit', memberAuth as any, m.resubmit);
memberRoutes.post('/me/cancel', memberAuth as any, m.cancelMyMembership);
memberRoutes.get('/me/activity', memberAuth as any, m.myActivity);
memberRoutes.get('/courses/:slug', memberAuth as any, requireApproved as any, memberCourseDetail);
memberRoutes.post('/threads', memberAuth as any, requireApproved as any, m.createThread);
memberRoutes.post('/threads/:id/comments', memberAuth as any, requireApproved as any, m.createComment);

// ─── /api/site/members/* (เว็บ 2) ───────────────────────────
export const memberAdminRoutes = Router();
const view = [authenticateToken as any, authorizePermission('site_members.view') as any];
const edit = [authenticateToken as any, authorizePermission('site_members.edit') as any];
memberAdminRoutes.get('/members', ...view, admin.listMembers);
memberAdminRoutes.get('/members/:id', ...view, admin.getMember);
memberAdminRoutes.post('/members/:id/approve', ...edit, admin.approveMember);
memberAdminRoutes.post('/members/:id/reject', ...edit, admin.rejectMember);
memberAdminRoutes.post('/members/:id/suspend', ...edit, admin.suspendMember);
memberAdminRoutes.post('/members/:id/cancel', ...edit, admin.cancelMember);
memberAdminRoutes.post('/members/:id/reactivate', ...edit, admin.reactivateMember);
memberAdminRoutes.post('/members/:id/resend-verification', ...edit, admin.resendVerificationAdmin);
memberAdminRoutes.put('/members/:id/note', ...edit, admin.updateAdminNote);
memberAdminRoutes.delete('/members/:id', ...edit, admin.deleteMember);
// อีเมลข่าวสารถึงสมาชิก
// อีเมลอัตโนมัติถึงสมาชิก (ข้อความแก้ได้ใน เว็บ 2)
memberAdminRoutes.get('/email-templates', ...view, emailTpl.listEmailTemplates);
memberAdminRoutes.post('/email-templates/preview', ...view, emailTpl.previewEmailTemplate);
memberAdminRoutes.put('/email-templates/:kind', ...edit, emailTpl.saveEmailTemplate);
memberAdminRoutes.delete('/email-templates/:kind', ...edit, emailTpl.resetEmailTemplate);

memberAdminRoutes.get('/mailings', ...view, mailing.listMailings);
memberAdminRoutes.get('/mailings/meta', ...view, mailing.mailingMeta);
memberAdminRoutes.post('/mailings/count', ...view, mailing.audienceCount);
memberAdminRoutes.post('/mailings/preview', ...view, mailing.previewMailing);
memberAdminRoutes.get('/mailings/:id', ...view, mailing.getMailing);
memberAdminRoutes.post('/mailings', ...edit, mailing.createMailing);
memberAdminRoutes.put('/mailings/:id', ...edit, mailing.updateMailing);
memberAdminRoutes.delete('/mailings/:id', ...edit, mailing.deleteMailing);
memberAdminRoutes.post('/mailings/:id/test', ...edit, mailing.testMailing);
memberAdminRoutes.post('/mailings/:id/send', ...edit, mailing.sendMailing);
memberAdminRoutes.get('/emails', ...view, admin.listEmails);
memberAdminRoutes.get('/emails/:id', ...view, admin.getEmail);
