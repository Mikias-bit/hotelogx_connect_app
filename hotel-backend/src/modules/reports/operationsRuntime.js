import { prisma } from '../../config/database.js';
import { realtimeService } from '../../services/realtimeService.js';
import { staffMessaging } from '../whatsapp/staffRuntime.js';
import { createHousekeepingOperations } from './housekeepingOperations.js';
export const housekeepingOperations = createHousekeepingOperations({ db: prisma,
  send: options => staffMessaging.send({ ...options, staffDepartment: 'Housekeeping' }), broadcast: (...args) => realtimeService.broadcastToHotel(...args) });
