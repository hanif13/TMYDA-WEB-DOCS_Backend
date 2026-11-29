import { Router } from 'express';
import { 
    getDepartments, 
    createDepartment, 
    updateDepartment, 
    deleteDepartment, 
    reorderDepartments 
} from '../controllers/department.controller';
import { authenticateToken, authorizeAnyPermission } from '../middleware/auth.middleware';

// units are managed from the committee and annual-projects pages (and settings)
const canEdit = authorizeAnyPermission(['committee.edit', 'annual_projects.edit', 'settings.edit']) as any;
import { recordInYear, yearOf } from '../lib/year-access';

const router = Router();

router.get('/', authenticateToken as any, getDepartments);
router.post('/', authenticateToken, canEdit, createDepartment);
router.put('/reorder', authenticateToken, canEdit, reorderDepartments);
router.put('/:id', authenticateToken, canEdit, recordInYear(yearOf.department) as any, updateDepartment);
router.delete('/:id', authenticateToken, canEdit, recordInYear(yearOf.department) as any, deleteDepartment);

export default router;
