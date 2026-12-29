// Only operator-configured bucket paths and server-resolved hotel IDs are used.
export function createReportingRulesBucket({ env = process.env, fetchImpl = fetch } = {}) {
  const match = /^gs:\/\/([a-z0-9._-]+)\/([a-zA-Z0-9/_-]+)$/.exec(env.REPORT_RULES_GCS_PREFIX || '');
  if (!match) throw Object.assign(new Error('Reporting rules storage is not configured'), { status: 503 });
  const [, bucket, rawPrefix] = match, prefix = rawPrefix.replace(/\/+$/, '');
  const name = hotel => {
    if (!/^[a-zA-Z0-9_-]{1,120}$/.test(hotel)) throw new Error('Invalid reporting hotel mapping');
    return `${prefix}/${hotel}.json`;
  };
  async function request(url, options = {}) {
    const identity = await fetchImpl('http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token', {
      headers: { 'Metadata-Flavor': 'Google' }, signal: AbortSignal.timeout(5000),
    });
    if (!identity.ok) throw new Error('Reporting rules service identity unavailable');
    const { access_token: token } = await identity.json();
    if (!token) throw new Error('Reporting rules service identity unavailable');
    return fetchImpl(url, { ...options, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(10000) });
  }
  return {
    async read(hotel) {
      const base = `https://storage.googleapis.com/storage/v1/b/${encodeURIComponent(bucket)}/o/${encodeURIComponent(name(hotel))}`;
      const metadata = await request(base);
      if (metadata.status === 404) return { document: {}, generation: '0' };
      if (!metadata.ok) throw new Error('Reporting rules storage unavailable');
      const info = await metadata.json();
      if (!/^[0-9]+$/.test(String(info.generation)) || Number(info.size) > 1024 * 1024) throw new Error('Reporting rules object is invalid or too large');
      const content = await request(`${base}?alt=media&ifGenerationMatch=${info.generation}`);
      if (!content.ok) throw new Error('Reporting rules changed while reading; retry');
      const text = await content.text();
      if (Buffer.byteLength(text) > 1024 * 1024) throw new Error('Reporting rules object is too large');
      return { document: JSON.parse(text), generation: String(info.generation) };
    },
    async write(hotel, document, generation) {
      if (!/^[0-9]+$/.test(generation)) throw new Error('Invalid bucket generation');
      const query = new URLSearchParams({ uploadType: 'media', name: name(hotel), ifGenerationMatch: generation });
      const response = await request(`https://storage.googleapis.com/upload/storage/v1/b/${encodeURIComponent(bucket)}/o?${query}`, { method: 'POST', body: JSON.stringify(document) });
      if (!response.ok) throw new Error('Reporting rules publication will retry');
    },
  };
}
