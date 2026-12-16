// @vitest-environment jsdom
// run-logging 17.1 — one x-correlation-id per user action on every browser fetch: a gesture mints
// an action id, every request the action causes shares it, a later gesture gets a new one, and a
// request past the action's window carries the page's id.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { browserFetch } from './browserApi';
import {
  ACTION_WINDOW_MS,
  beginAction,
  CORRELATION_HEADER,
  correlatedFetch,
  currentCorrelationId,
  installActionTracking,
  resetCorrelationForTests,
  withAction,
  withCorrelationHeader,
} from './correlation';

const fetchMock = vi.fn<typeof fetch>();

function sentId(call: number): string | null {
  return new Headers(fetchMock.mock.calls.at(call)?.[1]?.headers).get(CORRELATION_HEADER);
}

beforeEach(() => {
  resetCorrelationForTests();
  fetchMock.mockReset();
  fetchMock.mockImplementation(() => Promise.resolve(Response.json({ data: 1 })));
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('one id per user action', () => {
  it('every request one click causes shares the id; the next click gets a new one', async () => {
    installActionTracking();
    const api = { apiUrl: 'http://api.test', accessToken: 'tok' };

    document.body.click();
    await browserFetch(api, '/api/a');
    await correlatedFetch('http://api.test/api/b');
    document.body.click();
    await browserFetch(api, '/api/c', { method: 'POST', body: '{}' });

    expect(sentId(0)).toMatch(/^corr_/);
    expect(sentId(1)).toBe(sentId(0));
    expect(sentId(2)).toMatch(/^corr_/);
    expect(sentId(2)).not.toBe(sentId(0));
  });

  it('a submit and an Enter key start an action; other keys do not', () => {
    installActionTracking();
    const before = beginAction();
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true }));
    expect(currentCorrelationId()).toBe(before);
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    const afterEnter = currentCorrelationId();
    expect(afterEnter).not.toBe(before);
    const form = document.createElement('form');
    document.body.append(form);
    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    expect(currentCorrelationId()).not.toBe(afterEnter);
    form.remove();
  });

  it("past the action's window a request carries the page's id, the same on every such request", () => {
    const now = 1_000_000;
    const page = currentCorrelationId(now);
    const action = beginAction(now);
    expect(currentCorrelationId(now + ACTION_WINDOW_MS - 1)).toBe(action);
    expect(currentCorrelationId(now + ACTION_WINDOW_MS)).toBe(page);
    expect(currentCorrelationId(now + 2 * ACTION_WINDOW_MS)).toBe(page);
  });

  it('withAction starts an action for what runs inside it', async () => {
    const page = currentCorrelationId();
    await withAction(() => correlatedFetch('http://api.test/x'));
    expect(sentId(0)).not.toBe(page);
  });
});

describe('the header, in the shape it came in', () => {
  it('a record stays a record, Headers stay Headers, a tuple list gains a tuple', () => {
    expect(withCorrelationHeader({ Authorization: 'Bearer t' }, 'corr_1')).toEqual({
      Authorization: 'Bearer t',
      [CORRELATION_HEADER]: 'corr_1',
    });
    const headers = withCorrelationHeader(new Headers({ a: '1' }), 'corr_1');
    expect(headers).toBeInstanceOf(Headers);
    expect((headers as Headers).get(CORRELATION_HEADER)).toBe('corr_1');
    expect(withCorrelationHeader([['a', '1']], 'corr_1')).toEqual([
      ['a', '1'],
      [CORRELATION_HEADER, 'corr_1'],
    ]);
    expect(withCorrelationHeader(undefined, 'corr_1')).toEqual({ [CORRELATION_HEADER]: 'corr_1' });
  });

  it("a caller's own id wins", () => {
    expect(withCorrelationHeader({ 'X-Correlation-Id': 'mine' }, 'corr_1')).toEqual({
      'X-Correlation-Id': 'mine',
    });
  });
});
