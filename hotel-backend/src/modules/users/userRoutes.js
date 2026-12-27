import { Router } from 'express';
import { authenticate } from '../../middlewares/auth.js';
import { getUsers, inviteUser, updateUserRole, deleteUser } from './userController.js';
import { updateStaffContact } from './staffContact.js';
import { prisma } from '../../config/database.js';
import { successResponse, errorResponse } from '../../utils/response.js';

const router = Router();

router.get('/', authenticate, getUsers);
router.post('/invite', authenticate, inviteUser);
router.put('/:id/role', authenticate, updateUserRole);
router.put('/:id/contact', authenticate, async (req, res, next) => {
  try { return successResponse(res, await updateStaffContact(prisma, req.user, req.params.id, req.body), 'Staff contact saved'); }
  catch (error) { if (error.status) return errorResponse(res, error.message, error.status); next(error); }
});
router.delete('/:id', authenticate, deleteUser);

export default router;
