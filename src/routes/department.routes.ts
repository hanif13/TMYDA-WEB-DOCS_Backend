import { Router } from 'express';
import { 
    getDepartments, 
    createDepartment, 
    updateDepartment, 
    deleteDepartment, 
    reorderDepartments 
} from '../controllers/department.controller';
import { authenticateToken } from '../middleware/auth.middleware';
import { recordInYear, yearOf } from '../lib/year-access';

const router = Router();

router.get('/', authenticateToken as any, getDepartments);
router.post('/', authenticateToken, createDepartment);
router.put('/reorder', authenticateToken, reorderDepartments);
router.put('/:id', authenticateToken, recordInYear(yearOf.department) as any, updateDepartment);
router.delete('/:id', authenticateToken, recordInYear(yearOf.department) as any, deleteDepartment);

export default router;
