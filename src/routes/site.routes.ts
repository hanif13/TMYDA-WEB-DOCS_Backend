import { Router } from 'express';
import multer from 'multer';
import { limiter, rejectUnsafeLinks } from '../lib/security';
import { resolveFacebookLinks } from '../lib/facebook-video';
import { authenticateToken, authorizePermission } from '../middleware/auth.middleware';
import * as site from '../controllers/site.controller';
import * as content from '../controllers/site-content.controller';

// ─── Admin: /api/site/* (จัดการเว็บไซต์หลัก) ────────────────
export const siteAdminRoutes = Router();
// every link an admin types (buttons, partners, map, banners, social pages) must be a safe web link
siteAdminRoutes.use(rejectUnsafeLinks);
const view = [authenticateToken as any, authorizePermission('website.view') as any];
// signed-in editors only; Facebook share links in video fields become the real address (lib/facebook-video)
const edit = [authenticateToken as any, authorizePermission('website.edit') as any, resolveFacebookLinks as any];
const pdfUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 20 * 1024 * 1024 } });

siteAdminRoutes.get('/settings', ...view, site.getSettings);
siteAdminRoutes.put('/settings/:key', ...edit, site.updateSetting);

siteAdminRoutes.get('/news', ...view, site.listNews);
siteAdminRoutes.post('/news', ...edit, site.createNews);
siteAdminRoutes.put('/news/:id', ...edit, site.updateNews);
siteAdminRoutes.delete('/news/:id', ...edit, site.deleteNews);
siteAdminRoutes.post('/news/:id/move', ...edit, site.moveNewsToKnowledge);
siteAdminRoutes.post('/content/:id/move-to-news', ...edit, site.moveArticleToNews);

siteAdminRoutes.get('/announcements', ...view, site.listAnnouncements);
siteAdminRoutes.post('/announcements', ...edit, site.createAnnouncement);
siteAdminRoutes.put('/announcements/:id', ...edit, site.updateAnnouncement);
siteAdminRoutes.delete('/announcements/:id', ...edit, site.deleteAnnouncement);

siteAdminRoutes.get('/banners', ...view, site.listBanners);
siteAdminRoutes.post('/banners', ...edit, site.createBanner);
siteAdminRoutes.put('/banners/reorder', ...edit, site.reorderBanners);
siteAdminRoutes.put('/banners/:id', ...edit, site.updateBanner);
siteAdminRoutes.delete('/banners/:id', ...edit, site.deleteBanner);

siteAdminRoutes.get('/registry-announcements', ...view, site.listRegistryAnnouncements);
siteAdminRoutes.put('/registry-announcements', ...edit, site.setRegistryAnnouncementVisibility);
siteAdminRoutes.put('/registry-announcements/:id', ...edit, site.setRegistryAnnouncementVisibility);

siteAdminRoutes.post('/upload-pdf', ...edit, pdfUpload.single('file'), site.uploadPdf);

siteAdminRoutes.get('/categories', ...view, content.getCategories);
siteAdminRoutes.put('/categories/:type', ...edit, content.putCategories);
siteAdminRoutes.post('/categories/:type/rename', ...edit, content.renameCategory);
siteAdminRoutes.post('/categories/:type/delete', ...edit, content.deleteCategory);
siteAdminRoutes.get('/video-programs', ...view, content.listVideoPrograms);
siteAdminRoutes.put('/video-programs', ...edit, content.putVideoPrograms);
siteAdminRoutes.post('/video-programs/rename', ...edit, content.renameVideoProgram);
siteAdminRoutes.post('/video-programs/delete', ...edit, content.deleteVideoProgram);
siteAdminRoutes.post('/video-programs/episodes-from-tags', ...edit, content.videoEpisodesFromTags);
siteAdminRoutes.get('/content', ...view, content.listContent);
siteAdminRoutes.post('/content', ...edit, content.createContent);
siteAdminRoutes.put('/content/reorder', ...edit, content.reorderContent);
siteAdminRoutes.put('/content/:id', ...edit, content.updateContent);
siteAdminRoutes.delete('/content/:id', ...edit, content.deleteContent);

siteAdminRoutes.get('/threads', ...view, content.listThreads);
siteAdminRoutes.post('/threads', ...edit, content.createThread);
siteAdminRoutes.get('/threads/:id', ...view, content.getThread);
siteAdminRoutes.put('/threads/:id', ...edit, content.updateThread);
siteAdminRoutes.delete('/threads/:id', ...edit, content.deleteThread);
siteAdminRoutes.post('/threads/:id/comments', ...edit, content.createComment);
siteAdminRoutes.put('/comments/:id', ...edit, content.updateComment);
siteAdminRoutes.delete('/comments/:id', ...edit, content.deleteComment);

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
sitePublicRoutes.get('/announcements/:id/file', site.publicAnnouncementFile);
sitePublicRoutes.get('/committee', site.publicCommittee);
sitePublicRoutes.get('/categories', content.getCategories);
sitePublicRoutes.get('/video-programs', content.listVideoPrograms);
sitePublicRoutes.get('/views/:type', content.publicViewCounts);
sitePublicRoutes.get('/content/:type', content.publicContentList);
sitePublicRoutes.get('/content/:type/:slug', content.publicContentDetail);
// one visitor cannot inflate the counter: 60 counts / 10 min per IP
sitePublicRoutes.post('/content/:type/:slug/view', limiter({ windowMs: 10 * 60_000, max: 60 }), content.countView);
sitePublicRoutes.get('/webboard/:board', content.publicThreads);
sitePublicRoutes.get('/webboard/:board/:id', content.publicThreadDetail);
