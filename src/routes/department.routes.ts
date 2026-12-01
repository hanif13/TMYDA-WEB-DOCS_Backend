import { Router } from 'express';
import { 
    getDepartments, 
    createDepartment, 
    updateDepartment, 
    deleteDepartment, 
    reorderDepartments 
} from '../controllers/department.controller';
import {
    getStructure, setDepartmentActive, deleteDepartmentStrict, addSubDepartment,
    updateSubDepartment, reorderSubDepartments, deleteSubDepartment, copyStructure
} from '../controllers/structure.controller';
import { authenticateToken, authorizeAnyPermission } from '../middleware/auth.middleware';

// units are managed from the committee and annual-projects pages (and settings)
const canEdit = authorizeAnyPermission(['committee.edit', 'annual_projects.edit', 'settings.edit']) as any;
import { recordInYear, yearOf } from '../lib/year-access';

const router = Router();

router.get('/', authenticateToken as any, getDepartments);
// organisation structure (units → sub-units) per working year
router.get('/structure', authenticateToken as any, getStructure as any);
router.post('/copy-structure', authenticateToken, canEdit, copyStructure as any);
router.put('/sub-departments/reorder', authenticateToken, canEdit, reorderSubDepartments as any);
router.put('/sub-departments/:subId', authenticateToken, canEdit, updateSubDepartment as any);
router.delete('/sub-departments/:subId', authenticateToken, canEdit, deleteSubDepartment as any);
router.post('/:id/sub-departments', authenticateToken, canEdit, recordInYear(yearOf.department) as any, addSubDepartment as any);
router.patch('/:id/active', authenticateToken, canEdit, recordInYear(yearOf.department) as any, setDepartmentActive as any);
router.delete('/:id/strict', authenticateToken, canEdit, recordInYear(yearOf.department) as any, deleteDepartmentStrict as any);
router.post('/', authenticateToken, canEdit, createDepartment);
router.put('/reorder', authenticateToken, canEdit, reorderDepartments);
router.put('/:id', authenticateToken, canEdit, recordInYear(yearOf.department) as any, updateDepartment);
router.delete('/:id', authenticateToken, canEdit, recordInYear(yearOf.department) as any, deleteDepartment);

export default router;
