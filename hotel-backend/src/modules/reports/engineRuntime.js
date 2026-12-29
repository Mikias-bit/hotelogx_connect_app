import { prisma } from '../../config/database.js';
import { decryptToken } from '../../utils/tokenCrypto.js';
import { createEngineSecretStore } from './engineSecret.js';
import { createEngineProvisioner } from './engineProvisioning.js';
import { publishPendingReportingRules } from './reportingRulesRuntime.js';

export const automaticReportingEnabled = () => process.env.REPORT_ENGINE_AUTO_PROVISION === 'true';
let running = false;
const safeProvisioningErrors = new Set([
  'Reporting service configuration is incomplete', 'Reporting service identity unavailable',
  'Reporting secret access failed', 'Reporting secret must contain a JSON object',
  'Invalid reporting secret map', 'Existing engine hotel mapping is ambiguous',
  'Validated hotel credentials required', 'Engine hotel already belongs to another account',
  'Engine client token does not match the validated integration', 'Validated PMS environment required',
  'Engine PMS environment does not match the validated integration',
  'Reporting upload URL must be configured', 'Engine upload destination does not match',
  'Engine hotel already connected', 'Hotel not found',
]);

export async function provisionHotelReporting(hotelId) {
  if (!automaticReportingEnabled()) return;
  try {
    await createEngineProvisioner({ db: prisma, secrets: createEngineSecretStore(), decrypt: decryptToken, reportsUrl: process.env.CONNECT_REPORTS_URL }).sync(hotelId);
  } catch (error) {
    // Credentials and provider response bodies must never reach browser errors or logs.
    await prisma.dailyReportSource.updateMany({ where: { hotelId }, data: { provisioningStatus: 'retrying', provisionedFingerprint: null } }).catch(() => {});
    console.warn('[Reporting] Hotel provisioning will retry', {
      hotelId,
      reason: safeProvisioningErrors.has(error.message) ? error.message : 'Unexpected provisioning failure',
      code: /^P\d{4}$/.test(error.code || '') ? error.code : undefined,
    });
  }
}

export async function reconcileHotelReporting() {
  if (!automaticReportingEnabled() || running) return;
  running = true;
  try {
    const [integrations, sources] = await Promise.all([
      prisma.pmsIntegration.findMany({ where: { provider: 'mews', status: 'connected' }, select: { hotelId: true } }),
      prisma.dailyReportSource.findMany({ where: { automatic: true, provisioningStatus: { not: 'disconnected' } }, select: { hotelId: true } }),
    ]);
    for (const hotelId of new Set([...integrations, ...sources].map(row => row.hotelId))) await provisionHotelReporting(hotelId);
    await publishPendingReportingRules();
  } finally { running = false; }
}
