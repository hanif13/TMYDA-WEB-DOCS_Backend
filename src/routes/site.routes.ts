import { Router } from 'express';
import multer from 'multer';
import { authenticateToken, authorizePermission } from '../middleware/auth.middleware';
import * as site from '../controllers/site.controller';

// ─── Admin: /api/site/* (จัดการเว็บไซต์หลัก) ────────────────
export const siteAdminRoutes = Router();
const view = [authenticateToken as any, authorizePermission('website.view') as any];
const edit = [authenticateToken as any, authorizePermission('website.edit') as any];
const pdfUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 20 * 1024 * 1024 } });

siteAdminRoutes.get('/settings', ...view, site.getSettings);
siteAdminRoutes.put('/settings/:key', ...edit, site.updateSetting);

siteAdminRoutes.get('/news', ...view, site.listNews);
siteAdminRoutes.post('/news', ...edit, site.createNews);
siteAdminRoutes.put('/news/:id', ...edit, site.updateNews);
siteAdminRoutes.delete('/news/:id', ...edit, site.deleteNews);

siteAdminRoutes.get('/announcements', ...view, site.listAnnouncements);
siteAdminRoutes.post('/announcements', ...edit, site.createAnnouncement);
siteAdminRoutes.put('/announcements/:id', ...edit, site.updateAnnouncement);
siteAdminRoutes.delete('/announcements/:id', ...edit, site.deleteAnnouncement);

siteAdminRoutes.get('/banners', ...view, site.listBanners);
siteAdminRoutes.post('/banners', ...edit, site.createBanner);
siteAdminRoutes.put('/banners/reorder', ...edit, site.reorderBanners);
siteAdminRoutes.put('/banners/:id', ...edit, site.updateBanner);
siteAdminRoutes.delete('/banners/:id', ...edit, site.deleteBanner);

siteAdminRoutes.post('/upload-pdf', ...edit, pdfUpload.single('file'), site.uploadPdf);

// ─── Public: /api/public/* (no login; read-only, published content only) ───
export const sitePublicRoutes = Router();
sitePublicRoutes.use((_req, res, next) => {
    res.set('Cache-Control', 'public, max-age=60');
    next();
});
sitePublicRoutes.get('/home', site.publicHome);
sitePublicRoutes.get('/settings', site.publicSettings);
sitePublicRoutes.get('/news', site.publicNewsList);
sitePublicRoutes.get('/news/:slug', site.publicNewsDetail);
sitePublicRoutes.get('/announcements', site.publicAnnouncements);
sitePublicRoutes.get('/announcements/:id', site.publicAnnouncementDetail);
