import { Router } from 'express';
import * as media from '../controllers/media.controller';
import { authenticateToken, authorizePermission } from '../middleware/auth.middleware';

const router = Router();
const auth = authenticateToken as any;
const submitter = authorizePermission('media.submit') as any;
const reviewer = authorizePermission('media.review') as any;

// Submitters see their own posts and the shared schedule; reviewers see everything.
router.get('/', auth, media.listPosts);
router.get('/calendar', auth, media.calendar);
router.get('/channels', auth, media.listChannels);
router.get('/clashes', auth, media.checkClashes);
router.get('/review/count', auth, media.reviewCount);
router.get('/:id', auth, media.getPost);
router.post('/', auth, submitter, media.createPost);
router.patch('/:id', auth, media.updatePost);
router.post('/:id/submit', auth, submitter, media.submitPost);
router.post('/:id/approve', auth, reviewer, media.approvePost);
router.post('/:id/return', auth, reviewer, media.returnPost);
router.post('/:id/published', auth, media.markPublished);
router.delete('/:id', auth, media.deletePost);

export default router;
