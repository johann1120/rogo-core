// The browser-side CR calls. What is worth pinning is the error path: these
// run from surfaces that stay mounted, so a failure has to arrive as a
// message a person can act on, not `[object Object]`.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ApiError, fetchCrFile, fetchCrRevision, fetchCrSnapshot } from './crClient';

const fetchMock = vi.fn();

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  vi.unstubAllGlobals();
});

function ok(data: unknown): Response {
  return { ok: true, status: 200, json: () => Promise.resolve({ data }) } as unknown as Response;
}

function err(status: number, body?: unknown): Response {
  return {
    ok: false,
    status,
    json: () =>
      body === undefined ? Promise.reject(new Error('not json')) : Promise.resolve(body),
  } as unknown as Response;
}

describe('fetchCrFile', () => {
  it('encodes the path and returns the content', async () => {
    fetchMock.mockResolvedValue(ok({ content: '# hi' }));
    await expect(fetchCrFile('https://api', 'tok', 'cr-1', '_rogo/a b.md')).resolves.toBe('# hi');
    expect(fetchMock.mock.calls[0]?.[0]).toContain('path=_rogo%2Fa%20b.md');
  });

  it('passes a missing file through as null', async () => {
    fetchMock.mockResolvedValue(ok({ content: null }));
    await expect(fetchCrFile('https://api', 'tok', 'cr-1', 'x.md')).resolves.toBeNull();
  });
});

describe('fetchCrSnapshot', () => {
  it('unwraps the snapshot envelope', async () => {
    fetchMock.mockResolvedValue(ok({ changeRequest: { id: 'cr-1' } }));
    await expect(fetchCrSnapshot('https://api', 'tok', 'cr-1')).resolves.toMatchObject({
      changeRequest: { id: 'cr-1' },
    });
  });
});

describe('error reporting', () => {
  it('spells out code, message and remediation from the API envelope', async () => {
    fetchMock.mockResolvedValue(
      err(409, {
        error: { code: 'CR_NOT_FOUND', message: 'no such request', remediation: 'open it' },
      }),
    );
    await expect(fetchCrSnapshot('https://api', 'tok', 'cr-1')).rejects.toThrow(
      'load snapshot failed: CR_NOT_FOUND — no such request (open it)',
    );
  });

  it('falls back to the status when the body is not JSON', async () => {
    fetchMock.mockResolvedValue(err(502));
    await expect(fetchCrFile('https://api', 'tok', 'cr-1', 'x.md')).rejects.toThrow(
      'load file failed (502)',
    );
  });

  it('names the action that failed', async () => {
    fetchMock.mockResolvedValue(err(500));
    await expect(fetchCrSnapshot('https://api', 'tok', 'cr-1')).rejects.toThrow(/load snapshot/);
    fetchMock.mockResolvedValue(err(500));
    await expect(fetchCrFile('https://api', 'tok', 'cr-1', 'x.md')).rejects.toThrow(/load file/);
  });

  it('carries the status, so an expired token is tellable from a real failure', async () => {
    fetchMock.mockResolvedValue(err(401));
    const thrown = await fetchCrSnapshot('https://api', 'tok', 'cr-1').catch((e: unknown) => e);
    expect(thrown).toBeInstanceOf(ApiError);
    expect((thrown as ApiError).status).toBe(401);
    expect((thrown as ApiError).message).toBe('load snapshot failed (401)');
  });
});

describe('fetchCrRevision', () => {
  it('reads the one number off the CR row', async () => {
    fetchMock.mockResolvedValue(ok({ id: 'cr-1', revision: 12 }));
    await expect(fetchCrRevision('https://api', 'tok', 'cr-1')).resolves.toBe(12);
    expect(fetchMock.mock.calls[0]?.[0]).toBe('https://api/api/change-requests/cr-1');
  });

  it('names the action that failed', async () => {
    fetchMock.mockResolvedValue(err(500));
    await expect(fetchCrRevision('https://api', 'tok', 'cr-1')).rejects.toThrow(/load revision/);
  });
});
