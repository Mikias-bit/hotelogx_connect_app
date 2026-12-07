import { prisma } from '../../config/database.js';
import { decryptToken } from '../../utils/tokenCrypto.js';
import { createEngineSecretStore } from './engineSecret.js';
import { createEngineProvisioner } from './engineProvisioning.js';

export const automaticReportingEnabled = () => process.env.REPORT_ENGINE_AUTO_PROVISION === 'true';
let running = false;

export async function provisionHotelReporting(hotelId) {
  if (!automaticReportingEnabled()) return;
  try {
    await createEngineProvisioner({ db: prisma, secrets: createEngineSecretStore(), decrypt: decryptToken, reportsUrl: process.env.CONNECT_REPORTS_URL }).sync(hotelId);
  } catch {
    // Credentials and provider response bodies must never reach browser errors or logs.
    await prisma.dailyReportSource.updateMany({ where: { hotelId }, data: { provisioningStatus: 'retrying', provisionedFingerprint: null } }).catch(() => {});
    console.warn('[Reporting] Hotel provisioning will retry');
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
  } finally { running = false; }
}
