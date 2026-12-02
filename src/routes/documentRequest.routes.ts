import { Router } from 'express';
import { getDocumentRequests, createDocumentRequest, updateDocumentRequest, deleteDocumentRequest } from '../controllers/documentRequest.controller';
import { authenticateToken } from '../middleware/auth.middleware';
import * as flow from '../controllers/docflow.controller';
import { recordInYear, yearOf } from '../lib/year-access';

const router = Router();

router.get('/', authenticateToken as any, getDocumentRequests);
// Generated documents & signing
router.post('/preview', authenticateToken as any, flow.previewDraft);
router.get('/flow-settings', authenticateToken as any, flow.getFlowSettings);
router.put('/flow-settings', authenticateToken as any, flow.saveFlowSettings);
router.get('/inbox', authenticateToken as any, flow.approvalInbox);
router.get('/inbox/count', authenticateToken as any, flow.inboxCount);
router.get('/inbox/done', authenticateToken as any, flow.myDecisions);
router.get('/returned/count', authenticateToken as any, flow.returnedCount);
router.post('/steps/:id/approve', authenticateToken as any, recordInYear(yearOf.step) as any, flow.approveStep);
router.post('/steps/:id/return', authenticateToken as any, recordInYear(yearOf.step) as any, flow.returnStep);
router.get('/:id/pdf', authenticateToken as any, recordInYear(yearOf.request) as any, flow.requestPdf);
router.get('/:id/steps', authenticateToken as any, recordInYear(yearOf.request) as any, flow.requestSteps);
router.post('/:id/submit', authenticateToken as any, recordInYear(yearOf.request) as any, flow.submitRequest);
router.post('/:id/issue', authenticateToken as any, recordInYear(yearOf.request) as any, flow.issueDirect);
router.post('/:id/revise', authenticateToken as any, recordInYear(yearOf.request) as any, flow.reviseRequest);
router.post('/:id/revise/cancel', authenticateToken as any, recordInYear(yearOf.request) as any, flow.cancelRevision);
router.post('/:id/regenerate', authenticateToken as any, recordInYear(yearOf.request) as any, flow.regenerateRequest);
router.post('/', authenticateToken as any, createDocumentRequest);
router.patch('/:id', authenticateToken as any, recordInYear(yearOf.request) as any, updateDocumentRequest);
router.delete('/:id', authenticateToken as any, recordInYear(yearOf.request) as any, deleteDocumentRequest);

export default router;
