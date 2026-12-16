// The Systems page's calls (stage 4, 11): add posts the name, the client id
// and the customer; an edit patches only what it is given; and a refusal about
// the form comes back per field, whether the route said it (a client id
// another system has, a customer that is gone) or the body's validation did.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { BrowserApiError } from '../../shared/lib/browserApi';
import { addSystem, changeSystem, systemProblemsOf } from './systemsClient';

const API = { apiUrl: 'https://api.test', accessToken: 'tok' };
const ID = '00000000-0000-4000-8000-0000000000c1';
const CUSTOMER = '00000000-0000-4000-8000-000000000002';

const SYSTEM = {
  id: ID,
  name: 'Postmortems',
  auth0ClientId: 'Qm7vX2pL9sKd4TzR8wYc1NbF6hJe3UaG',
  customerId: CUSTOMER,
  builtIn: false,
  active: true,
  createdBy: 'auth0|operator',
  createdAt: '2026-09-12T10:00:00.000Z',
};

const fetchMock = vi.fn();

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  vi.unstubAllGlobals();
});

function ok(data: unknown, status = 200): Response {
  return { ok: true, status, json: () => Promise.resolve({ data }) } as unknown as Response;
}

function refused(status: number, error: unknown): Response {
  return { ok: false, status, json: () => Promise.resolve({ error }) } as unknown as Response;
}

function call(index = 0): { url: string; init: RequestInit } {
  const [url, init] = fetchMock.mock.calls.at(index) as [string, RequestInit];
  return { url, init };
}

describe('addSystem', () => {
  it('posts the name, the client id and the customer, and returns the system', async () => {
    fetchMock.mockResolvedValue(ok(SYSTEM, 201));
    const body = { name: 'Postmortems', auth0ClientId: SYSTEM.auth0ClientId, customerId: CUSTOMER };
    await expect(addSystem(API, body)).resolves.toEqual(SYSTEM);
    const { url, init } = call();
    expect(url).toBe('https://api.test/api/systems');
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body as string)).toEqual(body);
    expect(new Headers(init.headers).get('Authorization')).toBe('Bearer tok');
  });
});

describe('changeSystem', () => {
  it('patches only what it is given', async () => {
    fetchMock.mockResolvedValue(ok({ ...SYSTEM, active: false }));
    await expect(changeSystem(API, ID, { active: false })).resolves.toMatchObject({
      active: false,
    });
    const { url, init } = call();
    expect(url).toBe(`https://api.test/api/systems/${ID}`);
    expect(init.method).toBe('PATCH');
    expect(JSON.parse(init.body as string)).toEqual({ active: false });
  });

  it('throws what the api said when it refuses Rogo’s own', async () => {
    fetchMock.mockResolvedValue(
      refused(409, { code: 'BUILT_IN', message: 'Dispatcher is Rogo’s own and is not edited' }),
    );
    await expect(changeSystem(API, ID, { name: 'x' })).rejects.toMatchObject({
      code: 'BUILT_IN',
      message: 'Dispatcher is Rogo’s own and is not edited',
    });
  });
});

describe('systemProblemsOf', () => {
  it('puts a client id another system has under the client id', () => {
    const error = new BrowserApiError('taken', 409, 'CLIENT_ID_TAKEN');
    expect(systemProblemsOf(error)).toEqual({
      auth0ClientId: 'Another system has this client id.',
    });
  });

  it('reads the route’s problems', () => {
    const error = new BrowserApiError('No such customer', 422, 'VALIDATION_FAILED', {
      problems: [{ field: 'customerId', message: 'Pick a customer.' }],
    });
    expect(systemProblemsOf(error)).toEqual({ customerId: 'Pick a customer.' });
  });

  it('reads the body’s validation issues, the first per field', () => {
    const error = new BrowserApiError('Validation failed', 400, 'VALIDATION_FAILED', [
      {
        path: ['auth0ClientId'],
        message: 'An Auth0 client id is letters, digits, dots, dashes and underscores.',
      },
      { path: ['auth0ClientId'], message: 'second' },
      { path: ['name'], message: 'Give it a name.' },
    ]);
    expect(systemProblemsOf(error)).toEqual({
      auth0ClientId: 'An Auth0 client id is letters, digits, dots, dashes and underscores.',
      name: 'Give it a name.',
    });
  });

  it('is null for anything not about the form', () => {
    expect(systemProblemsOf(new BrowserApiError('gone', 404, 'NOT_FOUND'))).toBeNull();
    expect(systemProblemsOf(new Error('offline'))).toBeNull();
    expect(
      systemProblemsOf(
        new BrowserApiError('x', 400, 'VALIDATION_FAILED', [{ path: ['other'], message: 'm' }]),
      ),
    ).toBeNull();
  });
});
