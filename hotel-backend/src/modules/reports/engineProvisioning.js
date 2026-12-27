import { randomBytes } from 'node:crypto';
import { hash } from './reportService.js';

const object = value => value && typeof value === 'object' && !Array.isArray(value);
const validId = value => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,120}$/.test(value) && !['__proto__', 'constructor', 'prototype'].includes(value);
const connectorBase = value => {
  const base = typeof value === 'string' ? value.replace(/\/+$/, '') : '';
  if (!/^https:\/\/api\.mews(?:-demo)?\.com(?:\/api\/connector\/v1)?$/.test(base)) throw new Error('Validated PMS environment required');
  return `${new URL(base).origin}/api/connector/v1`;
};

// Pure merge: retain all unrelated secret fields and hotels. The caller serializes writes.
export function mergeEngineHotel(secret, { hotel, integration, source, accessToken, clientToken, reportsUrl }) {
  const next = structuredClone(secret);
  for (const key of ['MEWS_ACCESS_TOKENS', 'CONNECT_REPORTS_TOKENS', 'CONNECT_REPORTS_HOTELS']) {
    if (next[key] !== undefined && !object(next[key])) throw new Error('Invalid reporting secret map');
  }
  next.MEWS_ACCESS_TOKENS ??= { ...(next.mews_access_tokens || {}) };
  next.CONNECT_REPORTS_TOKENS ??= {};
  next.CONNECT_REPORTS_HOTELS ??= {};
  const matchingIds = Object.keys(next.MEWS_ACCESS_TOKENS).filter(id => next.MEWS_ACCESS_TOKENS[id] === accessToken);
  if (!source && matchingIds.length > 1) throw new Error('Existing engine hotel mapping is ambiguous');
  const engineHotelId = source?.engineHotelId || matchingIds[0] || hotel.id;
  if (!validId(engineHotelId) || !accessToken || !clientToken || !integration.propertyId) throw new Error('Validated hotel credentials required');
  const entry = next.CONNECT_REPORTS_HOTELS[engineHotelId];
  if (entry?.connectHotelId && entry.connectHotelId !== hotel.id) throw new Error('Engine hotel already belongs to another account');
  const sharedClient = next.MEWS_CLIENT_TOKEN || next['mews-client_token'];
  const sharedBase = next.MEWS_BASE_URL || next.mews_base_url;
  if (sharedClient && sharedClient !== clientToken) throw new Error('Engine client token does not match the validated integration');
  const baseUrl = connectorBase(integration.baseUrl);
  if (sharedBase && connectorBase(sharedBase) !== baseUrl) throw new Error('Engine PMS environment does not match the validated integration');
  if (!/^https:\/\/[^?#]+\/api\/reports\/ingest$/.test(reportsUrl || '')) throw new Error('Reporting upload URL must be configured');
  if (next.CONNECT_REPORTS_URL && next.CONNECT_REPORTS_URL !== reportsUrl) throw new Error('Engine upload destination does not match');
  next.MEWS_CLIENT_TOKEN = clientToken;
  next.MEWS_BASE_URL = baseUrl;
  next.MEWS_ACCESS_TOKENS[engineHotelId] = accessToken;
  next.CONNECT_REPORTS_URL = reportsUrl;
  // Recover the same token after a crash between Secret Manager and the DB commit.
  const existing = next.CONNECT_REPORTS_TOKENS[engineHotelId];
  const token = /^hxr_[a-f0-9]{64}$/.test(existing || '') ? existing : `hxr_${randomBytes(32).toString('hex')}`;
  next.CONNECT_REPORTS_TOKENS[engineHotelId] = token;
  next.CONNECT_REPORTS_HOTELS[engineHotelId] = {
    ...entry, connectHotelId: hotel.id, enterpriseId: integration.propertyId,
    name: hotel.name, timezone: hotel.timezone, currency: hotel.currency, enabled: true,
  };
  return { secret: next, engineHotelId, tokenHash: hash(token) };
}

export function createEngineProvisioner({ db, secrets, decrypt, reportsUrl }) {
  async function sync(hotelId) {
    return db.$transaction(async tx => {
      // One shared JSON secret: lock across ALL hotels and backend instances.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended('report-engine-secret', 0))`;
      const [hotel, integration, source] = await Promise.all([
        tx.hotel.findUnique({ where: { id: hotelId } }),
        tx.pmsIntegration.findUnique({ where: { hotelId } }),
        tx.dailyReportSource.findUnique({ where: { hotelId } }),
      ]);
      if (!hotel) throw new Error('Hotel not found');
      if (integration?.status !== 'connected') {
        if (!source?.automatic || (!source.enabled && source.provisioningStatus === 'disconnected')) return;
        const secret = await secrets.read();
        const entry = secret.CONNECT_REPORTS_HOTELS?.[source.engineHotelId];
        if (entry?.connectHotelId === hotelId && entry.enabled) {
          entry.enabled = false;
          await secrets.write(secret);
        }
        await tx.dailyReportSource.update({ where: { hotelId }, data: { enabled: false, provisioningStatus: 'disconnected', provisionedFingerprint: null } });
        return;
      }
      const accessToken = decrypt(integration.accessTokenEncrypted);
      const clientToken = decrypt(integration.clientTokenEncrypted);
      const fingerprint = hash({ accessToken, clientToken, propertyId: integration.propertyId, baseUrl: integration.baseUrl, name: hotel.name, timezone: hotel.timezone, currency: hotel.currency, reportsUrl });
      if (source?.automatic && source.enabled && source.provisioningStatus === 'ready' && source.provisionedFingerprint === fingerprint) return;
      const before = await secrets.read();
      const merged = mergeEngineHotel(before, { hotel, integration, source, accessToken, clientToken, reportsUrl });
      const owner = await tx.dailyReportSource.findUnique({ where: { engineHotelId: merged.engineHotelId } });
      if (owner && owner.hotelId !== hotelId) throw new Error('Engine hotel already connected');
      if (JSON.stringify(before) !== JSON.stringify(merged.secret)) await secrets.write(merged.secret);
      const data = { engineHotelId: merged.engineHotelId, tokenHash: merged.tokenHash, enabled: true, automatic: true, provisioningStatus: 'ready', provisionedFingerprint: fingerprint };
      await tx.dailyReportSource.upsert({ where: { hotelId }, create: { hotelId, ...data }, update: data });
    }, { timeout: 60000, maxWait: 10000 });
  }
  return { sync };
}
