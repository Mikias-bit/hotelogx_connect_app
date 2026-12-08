import { MewsClient } from '../pms/mewsClient.js';
import { decryptToken } from '../../utils/tokenCrypto.js';

export const roomBindingMethods = ['staff-checkin-code', 'verified-stay-contact', 'email-code', 'staff'];
// The caller must validate the conversation/contact binding first. This read only
// resolves its current checked-in room; it never creates or upgrades verification.
export async function verifiedStayRoom({ db, hotelId, binding, now = new Date(), clientFactory = options => new MewsClient(options), decrypt = decryptToken }) {
  if (!binding || binding.hotelId !== hotelId || !roomBindingMethods.includes(binding.verificationMethod)
    || !binding.reservationId || !binding.customerId || (binding.expiresAt && !(new Date(binding.expiresAt) > now))) return null;
  const integration = await db.pmsIntegration.findUnique({ where: { hotelId } });
  if (integration?.provider !== 'mews' || integration.status !== 'connected' || !integration.propertyId || !integration.baseUrl) throw new Error('PMS unavailable');
  const accessToken = decrypt(integration.accessTokenEncrypted), clientToken = decrypt(integration.clientTokenEncrypted) || process.env.MEWS_CLIENT_TOKEN;
  if (!accessToken || !clientToken) throw new Error('PMS unavailable');
  const client = clientFactory({ clientToken, baseUrl: integration.baseUrl });
  const post = (path, body) => client._post(path, accessToken, { EnterpriseIds: [integration.propertyId], ...body });
  const config = await post('/configuration/get', {});
  if (config.Enterprise?.Id !== integration.propertyId) throw new Error('Enterprise mismatch');
  const data = await post('/reservations/getAll/2023-06-06', { ReservationIds: [binding.reservationId], Limitation: { Count: 100 } });
  const rows = data.Reservations?.filter(r => r.Id === binding.reservationId);
  if (data.Cursor || rows?.length !== 1) return null;
  const stay = rows[0];
  if (stay.State !== 'Started' || stay.AccountType !== 'Customer' || stay.AccountId !== binding.customerId || !stay.AssignedResourceId
    || (stay.EnterpriseId && stay.EnterpriseId !== integration.propertyId) || stay.ActualEndUtc
    || !(new Date(stay.ScheduledEndUtc) > now) || !(new Date(stay.ActualStartUtc || stay.ScheduledStartUtc) <= now)) return null;
  const resources = await post('/resources/getAll', { ResourceIds: [stay.AssignedResourceId], Extent: { Resources: true }, Limitation: { Count: 100 } });
  const rooms = resources.Resources?.filter(r => r.Id === stay.AssignedResourceId && r.EnterpriseId === integration.propertyId && r.IsActive && !r.DeletedUtc && r.Data?.Discriminator === 'Space' && r.Name);
  return !resources.Cursor && rooms?.length === 1 ? { ...binding, currentRoom: rooms[0].Name } : null;
}
