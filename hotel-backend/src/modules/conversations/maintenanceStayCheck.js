import { deliveryContext, matchDeliveryStay } from './deliveryStayCheck.js';
import { housekeepingDelivery } from './housekeepingIntent.js';

export const MAINTENANCE_PATTERNS = [
  { regex: /\b(smoke|fire|sparks?|sparking|burning smell|smell of (?:gas|burning)|gas (?:smell|leak)|exposed wir(?:e|es|ing)|electric shock|flood(?:ing)?)\b/i, issue: 'Urgent safety issue' },
  { regex: /\b(ac|air condition(?:ing|er)?|heating|hvac|thermostat|cold|hot)\b/i, issue: 'AC / Climate control issue' },
  { regex: /\b(leak|leaking|tap|faucet|drain|clogged|plumbing|flush|toilet|pipe|shower)\b/i, issue: 'Plumbing / leak issue' },
  { regex: /\b(tv|television|remote|batter(?:y|ies)|channels|wi-?fi|internet|connection)\b/i, issue: 'TV / Media connectivity issue' },
  { regex: /\b(light|bulb|lamp|electricity|power|socket|plug)\b/i, issue: 'Electrical / lighting issue' },
  { regex: /\b(lock|key|keycard|safe|door)\b/i, issue: 'Door lock / in-room safe issue' },
  { regex: /\b(broken|damage|damaged|not working|repair|fix)\b/i, issue: 'General maintenance / repair' },
];

export const maintenanceQuestion = 'I am sorry about the problem. Please tell me your room number and the full name on the reservation so we can check your stay before arranging maintenance.';
export const maintenanceHandoffReply = 'I could not confirm your room for this request. I have passed it to Front Office to check your stay and arrange the next steps. A technician visit has not been confirmed.';
export function isMaintenanceRequest(text) {
  if (MAINTENANCE_PATTERNS[0].regex.test(text)) return true;
  if (/\b(?:remote|batter(?:y|ies))\b/i.test(text) && /\b(?:dead|flat|run out|ran out|replace|replacement)\b/i.test(text)) return true;
  const fault = /\b(?:broken|not working|doesn.t work|isn.t working|won.t|does not work|leaks?|leaking|clogged|blocked|damaged|repair|fix|sparking|flickering|noisy|too loud|stuck|overflowing|no (?:hot water|heating|power))\b/i.test(text);
  // Comfort is often the reason for an item request, not evidence of broken equipment.
  if (housekeepingDelivery(text) && !fault) return false;
  const temperatureComplaint = /\b(?:room|water|shower|heating|ac)\b.{0,30}\b(?:cold|hot|freezing)\b/i.test(text);
  // Equipment nouns alone are often questions about hotel facilities or supplies.
  return (fault || temperatureComplaint) && MAINTENANCE_PATTERNS.some(p => p.regex.test(text));
}
export function maintenanceContext(db, context, now = Date.now()) {
  // A new item request must not be consumed as the name answer to an old repair prompt.
  if (housekeepingDelivery(context.messageText) && !isMaintenanceRequest(context.messageText)) return null;
  return deliveryContext(db, context, now, { isRequest: isMaintenanceRequest, questionText: maintenanceQuestion });
}

export async function maintenanceStayDecision({ binding, room, name, lookupFailed = false, lookup = matchDeliveryStay }) {
  if (lookupFailed) return { replyText: maintenanceHandoffReply, staffReview: true };
  if (binding) {
    if (!binding.currentRoom || (room && String(room).toLowerCase() !== String(binding.currentRoom).toLowerCase())) {
      return { replyText: maintenanceHandoffReply, staffReview: true };
    }
    return { room: binding.currentRoom };
  }
  if (!room || !name) return { replyText: maintenanceQuestion };
  const checked = await lookup({ room, name });
  if (!checked.room || !checked.evidence) return { replyText: maintenanceHandoffReply, staffReview: true };
  return { room: checked.room, name: checked.name, evidence: 'Name and room matched in PMS for this maintenance request only; sender not verified.' };
}

export async function saveMaintenanceReview(db, { hotelId, conversationId, messageText, urgent = false, offDuty = false }) {
  const escalation = {
    kind: urgent ? 'safety' : 'reservation_verification', department: 'Front Office', urgency: urgent ? 'Urgent' : 'High',
    raisedAt: new Date().toISOString(), reason: 'Maintenance request needs Front Office review before dispatch',
    suggested: `Check the guest's current stay and assigned room, then arrange maintenance if appropriate. No technician visit has been promised. Request: ${messageText.slice(0, 1000)}`,
  };
  if (offDuty && !urgent) { escalation.kind = 'maintenance_off_duty'; escalation.reason = 'Maintenance is off duty; Front Office assistance required'; escalation.suggested = `Review the guest request and arrange assistance or an alternative. The repair stays with Maintenance; no visit time is confirmed. Request: ${messageText.slice(0, 1000)}`; }
  if (urgent) { escalation.reason = 'Urgent safety issue needs immediate Front Office review'; escalation.suggested = `Immediately review and coordinate a safe response with Maintenance. Request: ${messageText.slice(0, 1000)}`; }
  const updated = await db.conversation.updateMany({ where: { id: conversationId, guest: { hotelId } },
    data: { aiStatus: 'escalated', escalation: JSON.stringify(escalation) } });
  if (updated.count !== 1) throw new Error('Conversation hotel mismatch');
}

export function maintenanceAcknowledgment(task, room) {
  if (task && ['Housekeeping', 'Front Office'].includes(task.department)) return `I am sorry about the problem. I have recorded a request for ${task.department} to check it in room ${room}. A visit time has not yet been confirmed.`;
  return task
    ? `I am sorry about the problem. I have recorded a maintenance request for room ${room} for the team to review. A technician visit has not yet been confirmed.`
    : 'I could not record the maintenance request. I have passed it to Front Office to check and arrange the next steps. A technician visit has not been confirmed.';
}
