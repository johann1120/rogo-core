// `env` holds the running process's values — the browser-facing URLs among
// them (BROWSER_API_URL, BROWSER_GRAFANA_URL) — and the browser has no such
// process: a client module that read `env.apiUrl` got the fallback
// `localhost:4500` in every environment (_plans/image-oriented-deploy.md
// Phase 2; the socket dialled local's api from the previews). `server-only`
// is what makes `next build` refuse a client module that imports it; this
// keeps the import from being dropped.

import { afterEach, describe, expect, it, vi } from 'vitest';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe('env', () => {
  it('refuses to load outside the server (server-only)', async () => {
    await expect(import('./env')).rejects.toThrow(/Server Component/);
  });

  it('reads the browser-facing URLs from BROWSER_* at run time', async () => {
    vi.doMock('server-only', () => ({}));
    vi.stubEnv('BROWSER_API_URL', 'http://a.test');
    vi.stubEnv('BROWSER_GRAFANA_URL', 'http://grafana-a.test');
    const { env } = await import('./env');
    expect(env.apiUrl).toBe('http://a.test');
    expect(env.grafanaUrl).toBe('http://grafana-a.test');
  });

  // _plans/deploy-instances.md 3.3: the web reports its own build with its read of the deployment
  // route, so a mixed api/web pair is reported, not highlighted as one.
  it('reads its own build identity from DEPLOY_SHA, as the route takes it', async () => {
    vi.doMock('server-only', () => ({}));
    vi.stubEnv('DEPLOY_SHA', 'a'.repeat(40));
    vi.stubEnv('ROGO_INSTANCE_NAME', ' prod-1 ');
    const { env } = await import('./env');
    expect(env.deploySha).toBe('a'.repeat(40));
    expect(env.instanceName).toBe('prod-1');
  });

  it('reports a DEPLOY_SHA the route would refuse as unknown, and a blank one as nothing', async () => {
    vi.doMock('server-only', () => ({}));
    vi.stubEnv('DEPLOY_SHA', 'not a sha!');
    vi.stubEnv('ROGO_INSTANCE_NAME', '  ');
    const first = await import('./env');
    expect(first.env.deploySha).toBe('unknown');
    expect(first.env.instanceName).toBeUndefined();

    vi.resetModules();
    vi.doMock('server-only', () => ({}));
    vi.stubEnv('DEPLOY_SHA', '');
    const second = await import('./env');
    expect(second.env.deploySha).toBeUndefined();
  });
});
