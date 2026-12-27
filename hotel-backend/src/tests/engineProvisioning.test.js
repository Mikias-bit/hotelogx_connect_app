import test from 'node:test';
import assert from 'node:assert/strict';
import { mergeEngineHotel, createEngineProvisioner } from '../modules/reports/engineProvisioning.js';
import { createEngineSecretStore } from '../modules/reports/engineSecret.js';
import express from 'express';
import { reportRouter } from '../modules/reports/reportRoutes.js';

const input = {
  hotel: { id: 'connect-a', name: 'Hotel A', timezone: 'Europe/Amsterdam', currency: 'EUR' },
  integration: { propertyId: 'enterprise-a', baseUrl: 'https://api.mews.com/api/connector/v1', status: 'connected', accessTokenEncrypted: 'access-a', clientTokenEncrypted: 'shared-client' },
  accessToken: 'access-a', clientToken: 'shared-client', reportsUrl: 'https://connect.example/api/reports/ingest',
};

test('provisions a scoped hotel and preserves all unrelated secret fields', () => {
  const before = { OTHER_SECRET: 'preserve-me', MEWS_ACCESS_TOKENS: { other: 'other-access' } };
  const result = mergeEngineHotel(before, input);
  assert.equal(result.secret.OTHER_SECRET, 'preserve-me');
  assert.equal(result.secret.MEWS_ACCESS_TOKENS.other, 'other-access');
  assert.equal(result.secret.MEWS_ACCESS_TOKENS['connect-a'], 'access-a');
  assert.equal(result.secret.CONNECT_REPORTS_HOTELS['connect-a'].enterpriseId, 'enterprise-a');
  assert.equal(before.MEWS_ACCESS_TOKENS['connect-a'], undefined);
  assert.deepEqual(mergeEngineHotel(result.secret, input), result);
});

test('normalizes Mews host and connector addresses while rejecting different environments', () => {
  const demo = { ...input, integration: { ...input.integration, baseUrl: 'https://api.mews-demo.com' } };
  const result = mergeEngineHotel({ MEWS_BASE_URL: 'https://api.mews-demo.com/api/connector/v1/' }, demo);
  assert.equal(result.secret.MEWS_BASE_URL, 'https://api.mews-demo.com/api/connector/v1');
  assert.throws(() => mergeEngineHotel({ MEWS_BASE_URL: 'https://api.mews.com/api/connector/v1' }, demo));
  assert.throws(() => mergeEngineHotel({}, { ...demo, integration: { ...demo.integration, baseUrl: null } }));
});

test('adopts an existing engine ID and preserves it when Mews credentials rotate', () => {
  const result = mergeEngineHotel({ MEWS_ACCESS_TOKENS: { Existing0001: 'access-a' } }, input);
  assert.equal(result.engineHotelId, 'Existing0001');
  const rotated = mergeEngineHotel(result.secret, { ...input, source: { engineHotelId: 'Existing0001' }, accessToken: 'replacement' });
  assert.equal(rotated.secret.MEWS_ACCESS_TOKENS.Existing0001, 'replacement');
  assert.equal(rotated.tokenHash, result.tokenHash);
});

test('refuses another tenant, wrong shared credentials, ambiguous mapping and unsafe destination', () => {
  assert.throws(() => mergeEngineHotel({ CONNECT_REPORTS_HOTELS: { 'connect-a': { connectHotelId: 'other' } } }, input));
  assert.throws(() => mergeEngineHotel({ MEWS_CLIENT_TOKEN: 'different-client' }, input));
  assert.throws(() => mergeEngineHotel({ MEWS_ACCESS_TOKENS: { a: 'access-a', b: 'access-a' } }, input));
  assert.throws(() => mergeEngineHotel({}, { ...input, reportsUrl: 'http://example/api/reports/ingest' }));
  assert.throws(() => mergeEngineHotel({}, { ...input, source: { engineHotelId: '__proto__' } }));
});

function fixture() {
  let source = null, secret = {}, writes = 0, failCommit = false;
  const db = {
    $executeRaw: async () => {},
    hotel: { findUnique: async () => input.hotel },
    pmsIntegration: { findUnique: async () => input.integration },
    dailyReportSource: {
      findUnique: async () => source,
      upsert: async ({ create }) => { if (failCommit) throw new Error('DB commit failed'); source = create; },
      update: async ({ data }) => { source = { ...source, ...data }; },
    },
    $transaction: async fn => fn(db),
  };
  const secrets = { read: async () => structuredClone(secret), write: async value => { secret = value; writes++; } };
  const service = createEngineProvisioner({ db, secrets, decrypt: x => x, reportsUrl: input.reportsUrl });
  return { db, secrets, service, get source() { return source; }, get secret() { return secret; }, get writes() { return writes; }, set failCommit(value) { failCommit = value; } };
}

test('retries recover cloud credentials after DB failure without rotating or rewriting them', async () => {
  const f = fixture(); f.failCommit = true;
  await assert.rejects(f.service.sync('connect-a'));
  assert.equal(f.source, null);
  const token = f.secret.CONNECT_REPORTS_TOKENS['connect-a'];
  f.failCommit = false;
  await f.service.sync('connect-a');
  assert.equal(f.source.provisioningStatus, 'ready');
  assert.equal(f.secret.CONNECT_REPORTS_TOKENS['connect-a'], token);
  assert.equal(f.writes, 1);
  await f.service.sync('connect-a');
  assert.equal(f.writes, 1);
});

test('secret failure never marks reporting as ready', async () => {
  const f = fixture(); f.secrets.write = async () => { throw new Error('Unavailable'); };
  await assert.rejects(f.service.sync('connect-a'));
  assert.equal(f.source, null);
});

test('disconnect disables automatic reporting while preserving shared secret data', async () => {
  const f = fixture(); await f.service.sync('connect-a');
  f.db.pmsIntegration.findUnique = async () => ({ status: 'not-started' });
  await f.service.sync('connect-a');
  assert.equal(f.source.enabled, false);
  assert.equal(f.secret.CONNECT_REPORTS_HOTELS['connect-a'].enabled, false);
  assert.equal(f.secret.MEWS_CLIENT_TOKEN, 'shared-client');
});

test('Secret Manager failures never leak provider response data', async () => {
  const store = createEngineSecretStore({ env: { REPORT_ENGINE_PROJECT_ID: 'test-project' }, fetchImpl: async url => url.startsWith('http:') ? { ok: true, json: async () => ({ access_token: 'identity-token' }) } : { ok: false, json: async () => ({ token: 'sensitive' }) } });
  await assert.rejects(store.read(), error => error.message === 'Reporting secret access failed');
});

test('provisioning worker requires its configured scheduler identity', async t => {
  let runs = 0;
  const app = express();
  app.use('/reports', reportRouter({
    db: {}, reconcile: async () => { runs++; },
    env: { REPORT_ENGINE_WORKER_AUDIENCE: 'https://backend/reports/provision', REPORT_ENGINE_WORKER_SERVICE_ACCOUNT: 'scheduler@example' },
    oidc: { verifyAuthorizationHeader: async (authorization, config) => {
      assert.equal(config.audience, 'https://backend/reports/provision');
      assert.equal(config.serviceAccountEmail, 'scheduler@example');
      if (authorization !== 'Bearer scheduler-token') throw new Error('Rejected');
    } },
  }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => server.close());
  const url = `http://127.0.0.1:${server.address().port}/reports/provision`;
  assert.equal((await fetch(url, { method: 'POST' })).status, 401);
  assert.equal(runs, 0);
  assert.equal((await fetch(url, { method: 'POST', headers: { Authorization: 'Bearer scheduler-token' } })).status, 200);
  assert.equal(runs, 1);
});
