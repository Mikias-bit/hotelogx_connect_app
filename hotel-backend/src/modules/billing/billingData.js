export function isSampleSubscription(subscription) {
  return !!subscription && (!subscription.provider || subscription.provider === 'none') &&
    !subscription.providerSubscriptionId && subscription.startedOn === '14 Aug 2025' &&
    subscription.paymentLast4 === '4417' && subscription.paymentExpiry === '09/28';
}

export function formatSubscription(subscription) {
  const saved = subscription && !isSampleSubscription(subscription) ? subscription : null;
  return {
    plan: saved?.plan ?? 'pro',
    status: saved?.status ?? 'Not configured',
    billingCycle: saved?.billingCycle ?? 'monthly',
    rooms: saved?.rooms ?? 0,
    pricePerRoom: saved?.pricePerRoom ?? 0,
    seatsUsed: saved?.seatsUsed ?? 0,
    startedOn: saved?.startedOn ?? '',
    renewsOn: saved?.renewsOn ?? '',
    paymentMethod: {
      brand: saved?.paymentBrand ?? '',
      last4: saved?.paymentLast4 ?? '',
      expiry: saved?.paymentExpiry ?? '',
      holder: saved?.paymentHolder ?? '',
    },
    // No billing-period usage integration exists yet.
    usage: { conversations: 0, aiReplies: 0, whatsappMessages: 0, upsellRevenue: 0 },
    invoices: saved?.invoices ?? [],
  };
}
