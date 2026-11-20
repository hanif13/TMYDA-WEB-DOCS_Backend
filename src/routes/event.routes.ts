import { Router } from 'express';
import { getEvents, createEvent, updateEvent, deleteEvent } from '../controllers/event.controller';
import { authenticateToken, authorizePermission } from '../middleware/auth.middleware';
import { recordInYear, yearOf } from '../lib/year-access';

const router = Router();

// All authenticated users can view events
router.get('/', authenticateToken as any, getEvents);

// Only ADMIN and SUPER_ADMIN can create/update/delete events
router.post('/', authenticateToken as any, authorizePermission('calendar.edit') as any, createEvent);
router.patch('/:id', authenticateToken as any, recordInYear(yearOf.event) as any, authorizePermission('calendar.edit') as any, updateEvent);
router.delete('/:id', authenticateToken as any, recordInYear(yearOf.event) as any, authorizePermission('calendar.edit') as any, deleteEvent);

export default router;
