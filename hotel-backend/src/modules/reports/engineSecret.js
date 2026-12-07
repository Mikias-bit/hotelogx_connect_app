// Cloud Run service identity. Never accept a project, secret name or URL from a browser.
export function createEngineSecretStore({ env = process.env, fetchImpl = fetch } = {}) {
  const project = env.REPORT_ENGINE_PROJECT_ID;
  const secret = env.REPORT_ENGINE_SECRET_NAME || 'hotelogx_secrets';
  if (!project || !/^[a-zA-Z0-9_-]+$/.test(project) || !/^[a-zA-Z0-9_-]+$/.test(secret)) {
    throw new Error('Reporting service configuration is incomplete');
  }
  const resource = `https://secretmanager.googleapis.com/v1/projects/${project}/secrets/${secret}`;
  async function request(url, options = {}) {
    const identity = await fetchImpl('http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token', {
      headers: { 'Metadata-Flavor': 'Google' }, signal: AbortSignal.timeout(5000),
    });
    if (!identity.ok) throw new Error('Reporting service identity unavailable');
    const { access_token: token } = await identity.json();
    if (!token) throw new Error('Reporting service identity unavailable');
    const response = await fetchImpl(url, {
      ...options, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(10000),
    });
    // Provider response bodies can contain credentials. Do not propagate them.
    if (!response.ok) throw new Error('Reporting secret access failed');
    return response.json();
  }
  return {
    async read() {
      const version = await request(`${resource}/versions/latest:access`);
      try {
        const value = JSON.parse(Buffer.from(version.payload.data, 'base64').toString('utf8'));
        if (!value || Array.isArray(value) || typeof value !== 'object') throw new Error();
        return value;
      } catch { throw new Error('Reporting secret must contain a JSON object'); }
    },
    async write(value) {
      await request(`${resource}:addVersion`, {
        method: 'POST', body: JSON.stringify({ payload: { data: Buffer.from(JSON.stringify(value)).toString('base64') } }),
      });
    },
  };
}
