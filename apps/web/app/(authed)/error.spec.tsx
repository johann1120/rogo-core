// @vitest-environment jsdom
// The authed pages' error boundary (run-logging 17.2; the web half of the web e2e
// `platform/telemetry/render-error.spec.ts`, whose Loki half goes with Loki): a render that threw
// shows "This page could not load" with its message inside the shell, and is reported once to
// `/api/client-events` — `client.render.error` at error level, its boundary, message and page —
// under the action's correlation id, with the caller's token. Try again resets the boundary.

import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { beginAction, resetCorrelationForTests } from '@/shared/lib/correlation';

import { renderWithApi, type StubApi, stubApi } from '../../test/test-kit/stub-api';
import AuthedError from './error';

let api: StubApi;

beforeEach(() => {
  resetCorrelationForTests();
  api = stubApi().install().on('POST /api/client-events', { accepted: true });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('the authed error boundary', () => {
  it('says the page could not load, and reports the error once under the action’s id', async () => {
    const action = beginAction();
    const reset = vi.fn();
    renderWithApi(<AuthedError error={new Error('render fault (dev seam)')} reset={reset} />, {
      accessToken: 'tok',
    });
    expect(screen.getByRole('alert').textContent).toContain('This page could not load');
    expect(screen.getByText('render fault (dev seam)')).toBeTruthy();

    await waitFor(() => {
      expect(api.callsTo('POST /api/client-events')).toHaveLength(1);
    });
    const beacon = api.last('POST /api/client-events');
    expect(beacon?.headers.get('x-correlation-id')).toBe(action);
    expect(beacon?.headers.get('authorization')).toBe('Bearer tok');
    expect(beacon?.body).toMatchObject({
      event: 'client.render.error',
      level: 'error',
      data: { boundary: 'authed', message: 'render fault (dev seam)', url: '/' },
    });

    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(reset).toHaveBeenCalledTimes(1);
  });
});
