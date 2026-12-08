import { Router } from 'express';
import { authenticate } from '../../middlewares/auth.js';
import { getTasks, getTaskById, createTask, updateTaskStatus } from './tasksController.js';
import { prisma } from '../../config/database.js';
import { realtimeService } from '../../services/realtimeService.js';
import { successResponse, errorResponse } from '../../utils/response.js';
import { createTechnicalOperations } from './technicalOperations.js';

const router = Router();
const technical = createTechnicalOperations(prisma, (hotelId, event, data) => realtimeService.broadcastToHotel(hotelId, event, data));
const handle = fn => async (req, res, next) => {
  try { return successResponse(res, await fn(req)); }
  catch (error) { if (error.status) return errorResponse(res, error.message, error.status); next(error); }
};
router.get('/routing', authenticate, handle(req => technical.settings(req.user)));
router.put('/routing', authenticate, handle(req => technical.settings(req.user, req.body)));
router.patch('/routing/availability', authenticate, handle(req => technical.settings(req.user, req.body, true)));
router.post('/:id/maintenance', authenticate, handle(req => technical.transfer(req.user, req.params.id, req.body)));

// All Housekeeping task endpoints require a valid JWT
router.get('/', authenticate, getTasks);
router.post('/', authenticate, createTask);
router.get('/:id', authenticate, getTaskById);
router.patch('/:id/status', authenticate, updateTaskStatus);

export default router;
