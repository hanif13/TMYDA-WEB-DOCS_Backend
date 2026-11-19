import { Router } from 'express';
import { isSafeStoragePath, isUsingS3, signedDownloadUrl } from '../lib/file-storage';

const router = Router();

// GET /files/<folder>/<file>
// The Railway bucket is private, so we redirect to a short-lived signed link.
// Files were publicly readable on Supabase before, so this keeps the same access level.
router.get('/:folder/:file', async (req, res) => {
    const path = `${req.params.folder}/${req.params.file}`;
    if (!isUsingS3) return res.status(404).json({ error: 'File storage is not configured' });
    if (!isSafeStoragePath(path)) return res.status(400).json({ error: 'Invalid file path' });

    try {
        const url = await signedDownloadUrl(path, 3600);
        res.set('Cache-Control', 'private, max-age=600');
        return res.redirect(302, url);
    } catch (error: any) {
        console.error('File redirect error:', path, error?.message);
        return res.status(500).json({ error: 'ไม่สามารถเปิดไฟล์ได้' });
    }
});

export default router;
