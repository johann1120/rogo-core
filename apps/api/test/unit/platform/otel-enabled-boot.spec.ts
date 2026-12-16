// With OTEL_ENABLED on, `tracing.ts` loads: its top-level setup (the diag logger installed before
// the exporter, run-logging 15.5) runs at import, so a binding it reads before the binding's
// definition crashes every process that turns OTel on. The default `pnpm check` env runs with
// OTel off, so nothing else imports it this way.

import { afterEach, describe, expect, it, vi } from 'vitest';

afterEach(async () => {
  const tracing = await import('../../../src/tracing.js');
  await tracing.shutdownTracing();
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe('OTel spine — enabled', () => {
  it('loads and registers its provider', async () => {
    vi.resetModules();
    vi.stubEnv('OTEL_ENABLED', 'true');
    vi.stubEnv('OTEL_EXPORTER_OTLP_ENDPOINT', 'http://127.0.0.1:4318');
    const tracing = await import('../../../src/tracing.js');
    expect(tracing.otelEnabled).toBe(true);
    expect(tracing.getOtelResource()).toBeDefined();
  });
});
