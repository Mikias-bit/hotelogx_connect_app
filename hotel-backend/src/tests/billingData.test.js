import test from 'node:test';
import assert from 'node:assert/strict';
import { formatSubscription, isSampleSubscription } from '../modules/billing/billingData.js';

const sample = { provider: 'none', startedOn: '14 Aug 2025', paymentLast4: '4417', paymentExpiry: '09/28', invoices: [{ number: 'INV-2026-08' }] };

test('missing and legacy sample subscriptions return an empty billing state', () => {
  for (const subscription of [null, sample]) {
    const result = formatSubscription(subscription);
    assert.equal(result.status, 'Not configured');
    assert.equal(result.paymentMethod.last4, '');
    assert.deepEqual(result.invoices, []);
    assert.equal(result.usage.conversations, 0);
  }
});

test('real provider records and manually supplied billing are preserved', () => {
  for (const subscription of [
    { ...sample, provider: 'stripe', status: 'Active' },
    { ...sample, providerSubscriptionId: 'real-subscription', status: 'Active' },
    { ...sample, startedOn: '7 Dec 2026', status: 'Active' },
  ]) {
    assert.equal(isSampleSubscription(subscription), false);
    assert.equal(formatSubscription(subscription).status, 'Active');
    assert.deepEqual(formatSubscription(subscription).invoices, subscription.invoices);
  }
});
