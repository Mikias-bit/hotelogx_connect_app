import { prisma } from '../../config/database.js';
import { realtimeService } from '../../services/realtimeService.js';
import { staffMessaging } from '../whatsapp/staffRuntime.js';
import { createMaintenanceOperations } from './maintenanceOperations.js';

export const maintenanceOperations = createMaintenanceOperations({ db: prisma,
  send: options => staffMessaging.send({ ...options, staffDepartment: 'Maintenance' }), broadcast: (...args) => realtimeService.broadcastToHotel(...args) });
