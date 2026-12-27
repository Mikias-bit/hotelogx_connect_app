import { prisma } from '../../config/database.js';
import { realtimeService } from '../../services/realtimeService.js';
import { createMetaClient } from './MetaClient.js';
import { WhatsAppMessagingService } from './WhatsAppMessagingService.js';
import { createStaffConversations } from './staffConversations.js';

export const staffConversations = createStaffConversations({ db: prisma,
  send: options => staffMessaging.send(options),
  broadcast: (...args) => realtimeService.broadcastToHotel(...args),
});
export const staffMessaging = new WhatsAppMessagingService({ db: prisma, request: createMetaClient(), staffLog: staffConversations });
