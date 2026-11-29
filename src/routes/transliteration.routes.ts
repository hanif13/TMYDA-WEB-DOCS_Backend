import { Router } from 'express';
import { authenticateToken, authorizePermission } from '../middleware/auth.middleware';

// the page (and its editing) is for people with the transliteration permission
const perm = authorizePermission('transliteration.view') as any;
import {
    getTransliterations,
    getCategories,
    createTransliteration,
    bulkCreateTransliterations,
    updateTransliteration,
    deleteTransliteration,
    bulkDeleteTransliterations,
} from '../controllers/transliteration.controller';

const router = Router();

// Public routes (authenticated)
router.get('/', authenticateToken, getTransliterations);
router.get('/categories', authenticateToken, getCategories);
router.post('/', authenticateToken, perm, createTransliteration);
router.post('/bulk', authenticateToken, perm, bulkCreateTransliterations);
router.patch('/:id', authenticateToken, perm, updateTransliteration);
router.delete('/bulk', authenticateToken, perm, bulkDeleteTransliterations);
router.delete('/:id', authenticateToken, perm, deleteTransliteration);

export default router;
