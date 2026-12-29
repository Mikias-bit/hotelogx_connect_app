import { GoogleOidcVerifier } from '../email/gmail/GoogleOidcVerifier.js';
import { automaticReportingEnabled, reconcileHotelReporting } from './engineRuntime.js';
import { Router } from 'express';
import { randomBytes } from 'node:crypto';
import { prisma } from '../../config/database.js';
import { authenticate } from '../../middlewares/auth.js';
import { successResponse, errorResponse } from '../../utils/response.js';
import { allowedKinds, hash, ingestReports, readReports, reviewItem, validDate, kinds } from './reportService.js';
import { realtimeService } from '../../services/realtimeService.js';
import { readOccupancy } from './occupancyService.js';
import { reportingRulesService } from './reportingRulesRuntime.js';
export function reportRouter({ db = prisma, auth = authenticate, broadcast = (...args) => realtimeService.broadcastToHotel(...args), oidc = new GoogleOidcVerifier(), reconcile = reconcileHotelReporting, env = process.env } = {}) {
  const router = Router();
  const run = fn => async (req, res) => {
    try { await fn(req, res); } catch (err) {
      if (err.code === 'P2002') return errorResponse(res, 'This engine hotel ID is already connected to another hotel', 409);
      if (!err.status) console.error('[Daily reports] Request failed', { code: err.code || err.constructor.name });
      return errorResponse(res, err.status ? err.message : 'Daily reports are temporarily unavailable', err.status || 503);
    }
  };
  router.post('/ingest', run(async (req, res) => {
    const token = req.headers.authorization?.match(/^Bearer (hxr_[a-f0-9]{64})$/)?.[1];
    if (!token) return errorResponse(res, 'Report source authorization required', 401);
    const source = await db.dailyReportSource.findUnique({ where: { tokenHash: hash(token) } });
    if (!source?.enabled) return errorResponse(res, 'Invalid report source credential', 401);
    const result = await ingestReports(db, source, req.body);
    // No report content is broadcast to roles that cannot access it.
    broadcast(source.hotelId, 'reports:updated', { refresh: true });
    return successResponse(res, result);
  }));
  // Engine-only metadata receipt. No guest rows or cross-hotel lookup is exposed.
  router.get('/receipt', run(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const token = req.headers.authorization?.match(/^Bearer (hxr_[a-f0-9]{64})$/)?.[1];
    if (!token) return errorResponse(res, 'Report source authorization required', 401);
    const source = await db.dailyReportSource.findUnique({ where: { tokenHash: hash(token) } });
    if (!source?.enabled) return errorResponse(res, 'Invalid report source credential', 401);
    if (!validDate(req.query.date)) return errorResponse(res, 'A valid report date is required', 400);
    const reports = await Promise.all(kinds.map(async kind => {
      const report = await db.dailyReport.findFirst({ where: { hotelId: source.hotelId, kind, reportDate: req.query.date }, orderBy: [{ generatedAt: 'desc' }, { receivedAt: 'desc' }], select: { status: true } });
      return { kind, status: report?.status || 'missing' };
    }));
    return successResponse(res, { engineHotelId: source.engineHotelId, date: req.query.date, reports });
  }));
  router.post('/provision', async (req, res) => {
    try {
      await oidc.verifyAuthorizationHeader(req.headers.authorization, {
        audience: env.REPORT_ENGINE_WORKER_AUDIENCE,
        serviceAccountEmail: env.REPORT_ENGINE_WORKER_SERVICE_ACCOUNT,
      });
    } catch { return errorResponse(res, 'Reporting worker identity not authorized', 401); }
    try { await reconcile(); return successResponse(res, { accepted: true }); }
    catch { return errorResponse(res, 'Reporting provisioning will retry', 503); }
  });
  router.use(auth);
  router.use((req, res, next) => {
    if (!req.user?.hotelId || !allowedKinds(req.user.role).length) return errorResponse(res, 'Daily report access denied', 403);
    next();
  });
  const rulesManager = (req, res, next) => req.user.role === 'manager' ? next() : errorResponse(res, 'Hotel manager access required', 403);
  router.get('/rules', rulesManager, run(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    return successResponse(res, await reportingRulesService().view(req.user));
  }));
  router.put('/rules', rulesManager, run(async (req, res) => successResponse(res, await reportingRulesService().save(req.user, req.body))));
  router.post('/rules/import', rulesManager, run(async (req, res) => successResponse(res, await reportingRulesService().save(req.user, req.body, true))));
  router.get('/', run(async (req, res) => successResponse(res, await readReports(db, req.user, req.query.date))));
  router.get('/occupancy', run(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    return successResponse(res, await readOccupancy(db, req.user));
  }));
  router.patch('/review', run(async (req, res) => {
    const review = await reviewItem(db, req.user, req.body);
    broadcast(req.user.hotelId, 'reports:updated', { refresh: true });
    return successResponse(res, { status: review.status, updatedAt: review.updatedAt });
  }));
  router.get('/source', run(async (req, res) => {
    if (req.user.role !== 'manager') return errorResponse(res, 'Manager access required', 403);
    const source = await db.dailyReportSource.findUnique({ where: { hotelId: req.user.hotelId }, select: { engineHotelId: true, enabled: true, updatedAt: true, automatic: true, provisioningStatus: true } });
    const integration = await db.pmsIntegration.findUnique({ where: { hotelId: req.user.hotelId }, select: { status: true } });
    const latest = await db.dailyReport.findFirst({ where: { hotelId: req.user.hotelId }, orderBy: { receivedAt: 'desc' }, select: { receivedAt: true, status: true } });
    return successResponse(res, { ...source, enabled: source?.enabled || false, automatic: automaticReportingEnabled(), pmsConnected: integration?.status === 'connected', lastReceivedAt: latest?.receivedAt || null, lastReportStatus: latest?.status || null });
  }));
  router.post('/source', run(async (req, res) => {
    if (req.user.role !== 'manager') return errorResponse(res, 'Manager access required', 403);
    if (automaticReportingEnabled()) return errorResponse(res, 'Reporting is managed automatically through your PMS connection', 409);
    const engineHotelId = req.body.engineHotelId;
    if (typeof engineHotelId !== 'string' || !/^[a-zA-Z0-9_-]{1,120}$/.test(engineHotelId)) return errorResponse(res, 'Enter a valid engine hotel ID', 400);
    const token = `hxr_${randomBytes(32).toString('hex')}`;
    await db.dailyReportSource.upsert({ where: { hotelId: req.user.hotelId }, create: { hotelId: req.user.hotelId, engineHotelId, tokenHash: hash(token) }, update: { engineHotelId, tokenHash: hash(token), enabled: true } });
    res.setHeader('Cache-Control', 'no-store');
    return successResponse(res, { engineHotelId, token }, 'Save this key in the engine secret configuration; it is shown only once. Previous keys are revoked.');
  }));
  return router;
}
export default reportRouter();
