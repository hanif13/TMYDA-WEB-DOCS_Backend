import { Router } from 'express';
import { authenticateToken } from '../middleware/auth.middleware';
import { getNotificationSettings, savePrefs, sendTest, subscribe, unsubscribe } from '../controllers/notification.controller';

const router = Router();
router.get('/', authenticateToken as any, getNotificationSettings);
router.post('/subscribe', authenticateToken as any, subscribe);
router.post('/unsubscribe', authenticateToken as any, unsubscribe);
router.put('/prefs', authenticateToken as any, savePrefs);
router.post('/test', authenticateToken as any, sendTest);
export default router;
