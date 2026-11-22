import { Router } from 'express';
import { getAnnualPlans, getAnnualYears, createProject, createAnnualPlan, updateProject, updateAnnualPlan, deleteProject, deleteAnnualPlan, createProjectBulk, getCopySource, copyIntoPlan } from '../controllers/project.controller';
import { authenticateToken, authorizePermission } from '../middleware/auth.middleware';
import { upload } from '../middleware/upload';
import { recordInYear, yearOf } from '../lib/year-access';

const router = Router();

router.get('/plans', authenticateToken as any, getAnnualPlans);
router.get('/plans/years', authenticateToken as any, getAnnualYears);
router.get('/plans/copy-source', authenticateToken as any, getCopySource);
router.post('/plans', authenticateToken as any, authorizePermission('annual_projects.edit') as any, createAnnualPlan);
router.post('/plans/:id/copy', authenticateToken as any, copyIntoPlan);
router.patch('/plans/:id', authenticateToken as any, authorizePermission('annual_projects.edit') as any, updateAnnualPlan);
router.delete('/plans/:id', authenticateToken as any, authorizePermission('annual_projects.edit') as any, deleteAnnualPlan);
router.post('/bulk', authenticateToken as any, authorizePermission('projects.edit') as any, createProjectBulk);
router.post('/', authenticateToken as any, authorizePermission('projects.edit') as any, createProject);

// Handle multiple images for project summary
router.patch('/:id', authenticateToken as any, recordInYear(yearOf.project) as any, authorizePermission('projects.edit') as any, upload.array('images', 10), updateProject);
router.delete('/:id', authenticateToken as any, recordInYear(yearOf.project) as any, authorizePermission('projects.edit') as any, deleteProject);

export default router;
