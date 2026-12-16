// @vitest-environment jsdom
// run-logging 17.1 / 17.2 — the client-event reporter: a beacon carries the current action's
// correlation id, and an error boundary's render error is one `client.render.error` beacon at
// error level, sent to the provider's api or the one the page handed over before it broke.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { beginAction, resetCorrelationForTests } from '../../shared/lib/correlation';
import {
  clientTelemetryTarget,
  rememberClientTelemetryTarget,
  reportClientEvent,
  reportRenderError,
} from './clientTelemetry';

const fetchMock = vi.fn<typeof fetch>();

function sent(call = 0): { url: string; headers: Record<string, string>; body: unknown } {
  const [url, init] = fetchMock.mock.calls.at(call) ?? [];
  return {
    url: url as string,
    headers: init?.headers as Record<string, string>,
    body: JSON.parse(init?.body as string) as unknown,
  };
}

beforeEach(() => {
  resetCorrelationForTests();
  fetchMock.mockReset();
  fetchMock.mockResolvedValue(new Response(null, { status: 204 }));
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('reportClientEvent', () => {
  it("carries the current action's correlation id", () => {
    const action = beginAction();
    reportClientEvent('https://api.test', 'tok', 'client.thing', { a: 1 }, { level: 'warn' });
    const beacon = sent();
    expect(beacon.url).toBe('https://api.test/api/client-events');
    expect(beacon.headers['x-correlation-id']).toBe(action);
    expect(beacon.headers['Authorization']).toBe('Bearer tok');
    expect(beacon.body).toEqual({ event: 'client.thing', data: { a: 1 }, level: 'warn' });
  });

  it('an explicit correlation id wins', () => {
    beginAction();
    reportClientEvent('https://api.test', 'tok', 'client.thing', {}, { correlationId: 'corr_x' });
    expect(sent().headers['x-correlation-id']).toBe('corr_x');
  });

  it('a failed beacon never throws', async () => {
    fetchMock.mockRejectedValue(new TypeError('offline'));
    expect(() => {
      reportClientEvent('https://api.test', 'tok', 'client.thing');
    }).not.toThrow();
    await Promise.resolve();
  });
});

describe('reportRenderError', () => {
  it('posts one client.render.error at error level under the action id', () => {
    const action = beginAction();
    const error = Object.assign(new Error('boom'), { digest: 'd1' });

    const reported = reportRenderError('authed', error, {
      apiUrl: 'https://api.test',
      accessToken: 'tok',
    });

    expect(reported).toBe(true);
    const beacon = sent();
    expect(beacon.headers['x-correlation-id']).toBe(action);
    expect(beacon.body).toMatchObject({
      event: 'client.render.error',
      level: 'error',
      data: { boundary: 'authed', name: 'Error', message: 'boom', digest: 'd1', url: '/' },
    });
    expect((beacon.body as { data: { stack: string } }).data.stack).toContain('boom');
  });

  it('falls back to the target the page handed over; with none, sends nothing', () => {
    expect(reportRenderError('global', new Error('x'), clientTelemetryTarget())).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();

    rememberClientTelemetryTarget({ apiUrl: 'https://api.remembered', accessToken: 'tok2' });
    expect(reportRenderError('global', new Error('x'))).toBe(true);
    expect(sent().url).toBe('https://api.remembered/api/client-events');
  });
});
