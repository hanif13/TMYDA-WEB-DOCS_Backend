import { Router } from 'express';
import {
    getMembers,
    getMemberStats,
    getMemberById,
    updateMemberStatus,
    deleteMember,
    updateMemberFee,
    addMemberPayment,
    deleteMemberPayment,
    createMemberAccount,
    memberPaymentSlip,
    reviewMemberPayment
} from '../controllers/member.controller';
import { authenticateToken, authorizePermission } from '../middleware/auth.middleware';

const router = Router();

// ─── PROTECTED ROUTES ───────────────────────────
router.get('/', authenticateToken as any, authorizePermission('members.view') as any, getMembers);
router.get('/stats', authenticateToken as any, authorizePermission('members.view') as any, getMemberStats);
router.get('/:id', authenticateToken as any, authorizePermission('members.view') as any, getMemberById);
router.patch('/:id/status', authenticateToken as any, authorizePermission('members.edit') as any, updateMemberStatus);
router.delete('/:id', authenticateToken as any, authorizePermission('members.edit') as any, deleteMember);
router.put('/:id/fee', authenticateToken as any, authorizePermission('members.edit') as any, updateMemberFee);
router.post('/:id/payments', authenticateToken as any, authorizePermission('members.edit') as any, addMemberPayment);
router.delete('/:id/payments/:paymentId', authenticateToken as any, authorizePermission('members.edit') as any, deleteMemberPayment);
router.post('/:id/account', authenticateToken as any, authorizePermission('members.edit') as any, createMemberAccount);
router.get('/:id/payments/:paymentId/slip', authenticateToken as any, authorizePermission('members.view') as any, memberPaymentSlip);
router.post('/:id/payments/:paymentId/review', authenticateToken as any, authorizePermission('members.edit') as any, reviewMemberPayment);

export default router;
