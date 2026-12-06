import { Router } from 'express';
import {
    getEvents, createEvent, updateEvent, deleteEvent,
    createPersonalEvent, updatePersonalEvent, deletePersonalEvent, setMyReminders,
} from '../controllers/event.controller';
import { authenticateToken, authorizePermission } from '../middleware/auth.middleware';
import { recordInYear, yearOf } from '../lib/year-access';

const router = Router();

// Unit events of the working year + my private events and those shared with me
router.get('/', authenticateToken as any, getEvents);

// Private events: anyone signed in (also in a view-only year — they are personal); owner-only edits
router.post('/personal', authenticateToken as any, createPersonalEvent);
router.patch('/personal/:id', authenticateToken as any, updatePersonalEvent);
router.delete('/personal/:id', authenticateToken as any, deletePersonalEvent);

// My own reminders for any event I can see
router.put('/:id/reminders', authenticateToken as any, setMyReminders);

// Unit calendar: calendar.edit
router.post('/', authenticateToken as any, authorizePermission('calendar.edit') as any, createEvent);
router.patch('/:id', authenticateToken as any, recordInYear(yearOf.event) as any, authorizePermission('calendar.edit') as any, updateEvent);
router.delete('/:id', authenticateToken as any, recordInYear(yearOf.event) as any, authorizePermission('calendar.edit') as any, deleteEvent);

export default router;
