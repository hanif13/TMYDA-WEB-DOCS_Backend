import { Router } from 'express';
import { getDocumentRequests, createDocumentRequest, updateDocumentRequest, deleteDocumentRequest } from '../controllers/documentRequest.controller';
import { authenticateToken } from '../middleware/auth.middleware';
import * as flow from '../controllers/docflow.controller';

const router = Router();

router.get('/', authenticateToken as any, getDocumentRequests);
// Generated documents & signing
router.post('/preview', authenticateToken as any, flow.previewDraft);
router.get('/inbox', authenticateToken as any, flow.approvalInbox);
router.get('/inbox/count', authenticateToken as any, flow.inboxCount);
router.get('/returned/count', authenticateToken as any, flow.returnedCount);
router.post('/steps/:id/approve', authenticateToken as any, flow.approveStep);
router.post('/steps/:id/return', authenticateToken as any, flow.returnStep);
router.get('/:id/pdf', authenticateToken as any, flow.requestPdf);
router.get('/:id/steps', authenticateToken as any, flow.requestSteps);
router.post('/:id/submit', authenticateToken as any, flow.submitRequest);
router.post('/:id/issue', authenticateToken as any, flow.issueDirect);
router.post('/', authenticateToken as any, createDocumentRequest);
router.patch('/:id', authenticateToken as any, updateDocumentRequest);
router.delete('/:id', authenticateToken as any, deleteDocumentRequest);

export default router;
