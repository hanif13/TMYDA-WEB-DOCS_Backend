import { Router } from 'express';
import { 
    getUsers, createUser, updatePermissions, deleteUser, 
    updateUser, changePassword, getProfile, updateMe,
    bulkUploadUsers, getPermissionsCatalog, setUserYear, removeUserYear, getUserDirectory
} from '../controllers/user.controller';
import { authenticateToken, authorizePermission, authorizeSuperAdmin } from '../middleware/auth.middleware';
import multer from 'multer';
import { listSigners, uploadMySignature } from '../controllers/docflow.controller';

const router = Router();
const upload = multer({ storage: multer.memoryStorage() });

// Permissions catalog (any authenticated user)
router.get('/permissions-catalog', authenticateToken as any, getPermissionsCatalog);

// Self-service routes (any authenticated user)
router.get('/me', authenticateToken as any, getProfile);
router.put('/me', authenticateToken as any, updateMe);
router.put('/me/password', authenticateToken as any, changePassword);
router.post('/me/signature', authenticateToken as any, multer({ storage: multer.memoryStorage(), limits: { fileSize: 2 * 1024 * 1024 } }).single('file'), uploadMySignature);
router.get('/signers', authenticateToken as any, listSigners);
router.get('/directory', authenticateToken as any, getUserDirectory);

// Admin routes (GET for users.view, others for users.edit)
router.get('/', authenticateToken as any, authorizePermission('users.view') as any, getUsers);
router.post('/', authenticateToken as any, authorizeSuperAdmin as any, createUser);
router.post('/upload', authenticateToken as any, authorizeSuperAdmin as any, upload.single('file'), bulkUploadUsers);
router.put('/:id', authenticateToken as any, authorizeSuperAdmin as any, updateUser);
router.delete('/:id', authenticateToken as any, authorizeSuperAdmin as any, deleteUser);
// Year access (rights checked against the target year inside the controller)
router.put('/:id/years/:year', authenticateToken as any, authorizeSuperAdmin as any, setUserYear);
router.delete('/:id/years/:year', authenticateToken as any, authorizeSuperAdmin as any, removeUserYear);
router.patch('/:id/permissions', authenticateToken as any, authorizeSuperAdmin as any, updatePermissions);

export default router;
