import { Router } from 'express';
import { isSafeStoragePath, isUsingS3, signedDownloadUrl } from '../lib/file-storage';
import { PRIVATE_FOLDERS, staffCanReadFiles } from '../lib/file-session';

const router = Router();

// GET /files/<folder>/<file>
// The Railway bucket is private, so we redirect to a short-lived signed link.
// Website files (website, images, committees, projects) are public; documents, finance receipts
// and signatures need a staff login (cookie from POST /api/auth/file-session, or a Bearer token).
router.get('/:folder/:file', async (req, res) => {
    const path = `${req.params.folder}/${req.params.file}`;
    if (!isUsingS3) return res.status(404).json({ error: 'File storage is not configured' });
    if (!isSafeStoragePath(path)) return res.status(400).json({ error: 'Invalid file path' });

    const isPrivate = PRIVATE_FOLDERS.has(req.params.folder);
    try {
        if (isPrivate && !(await staffCanReadFiles(req))) {
            res.set('Cache-Control', 'no-store');
            return res.status(401).type('html').send('<!doctype html><meta charset="utf-8"><title>ต้องเข้าสู่ระบบ</title><p style="font-family:sans-serif;padding:24px">ไฟล์นี้เปิดได้เฉพาะเจ้าหน้าที่ที่เข้าสู่ระบบเว็บ 2 แล้ว กรุณาเข้าสู่ระบบแล้วเปิดลิงก์อีกครั้ง</p>');
        }
        const url = await signedDownloadUrl(path, isPrivate ? 300 : 3600);
        // private files must not sit in shared caches; the signed link itself expires quickly
        res.set('Cache-Control', isPrivate ? 'private, no-store' : 'private, max-age=600');
        if (isPrivate) res.set('Vary', 'Cookie, Authorization');
        return res.redirect(302, url);
    } catch (error: any) {
        console.error('File redirect error:', path, error?.message);
        return res.status(500).json({ error: 'ไม่สามารถเปิดไฟล์ได้' });
    }
});

export default router;
