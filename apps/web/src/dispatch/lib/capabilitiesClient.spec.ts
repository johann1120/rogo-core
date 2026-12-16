// The Capabilities calls from the browser: each route's method, path and body; the page every
// write answers with; making a suggestion is one create with its members; and a refusal placed on
// the field it is about, in words a person can act on.

import type { CapabilitySuggestion } from '@rogo/api-schemas';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { BrowserApiError } from '../../shared/lib/browserApi';
import {
  type CapabilitiesPage,
  capabilityProblem,
  createCapability,
  deleteCapability,
  fetchCapabilities,
  makeSuggestion,
  suggestionBody,
  updateCapability,
} from './capabilitiesClient';

const API = { apiUrl: 'http://api.test', accessToken: 't' };
const CUSTOMER = '00000000-0000-4000-8000-000000000001';
const CAPABILITY = '00000000-0000-4000-8000-0000000000a1';
const SHOP = '00000000-0000-4000-8000-000000000010';
const WEB = '00000000-0000-4000-8000-000000000011';

const PAGE: CapabilitiesPage = { capabilities: [], suggestions: [] };
const fetchMock = vi.fn();

function respond(status: number, body?: unknown): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: () => Promise.resolve(body),
  } as unknown as Response;
}

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  vi.unstubAllGlobals();
});

function call(n = 0): { url: string; init: RequestInit } {
  const [url, init] = fetchMock.mock.calls.at(n) as [string, RequestInit];
  return { url, init };
}

const refused = (code: string, message: string, details?: unknown) =>
  new BrowserApiError(message, 409, code, details);

const BODY = {
  customerId: CUSTOMER,
  name: 'Payments',
  purpose: null,
  members: [{ repositoryId: SHOP, functionalAreaId: 'payments' }],
};

describe('the routes', () => {
  it('lists the customer’s capabilities and the suggestions', async () => {
    fetchMock.mockResolvedValue(respond(200, { data: PAGE }));
    await expect(fetchCapabilities(API, CUSTOMER)).resolves.toEqual(PAGE);
    expect(call().url).toBe(`http://api.test/api/capabilities?customerId=${CUSTOMER}`);
    expect(new Headers(call().init.headers).get('Authorization')).toBe('Bearer t');
  });

  it('creates with POST and answers with the page', async () => {
    fetchMock.mockResolvedValue(respond(201, { data: PAGE }));
    await expect(createCapability(API, BODY)).resolves.toEqual(PAGE);
    expect(call().url).toBe('http://api.test/api/capabilities');
    expect(call().init.method).toBe('POST');
    expect(JSON.parse(call().init.body as string)).toEqual(BODY);
  });

  it('replaces a capability whole with PUT', async () => {
    fetchMock.mockResolvedValue(respond(200, { data: PAGE }));
    await expect(updateCapability(API, CAPABILITY, BODY)).resolves.toEqual(PAGE);
    expect(call().url).toBe(`http://api.test/api/capabilities/${CAPABILITY}`);
    expect(call().init.method).toBe('PUT');
    expect(JSON.parse(call().init.body as string)).toEqual(BODY);
  });

  it('deletes with the customer in the query', async () => {
    fetchMock.mockResolvedValue(respond(204));
    await expect(deleteCapability(API, CUSTOMER, CAPABILITY)).resolves.toBeUndefined();
    expect(call().url).toBe(
      `http://api.test/api/capabilities/${CAPABILITY}?customerId=${CUSTOMER}`,
    );
    expect(call().init.method).toBe('DELETE');
  });
});

describe('a suggestion', () => {
  const suggestion: CapabilitySuggestion = {
    functionalAreaId: 'payments',
    name: 'Payments',
    members: [
      { repositoryId: SHOP, functionalAreaId: 'payments', repositoryName: 'shop' },
      { repositoryId: WEB, functionalAreaId: 'payments', repositoryName: 'web' },
    ],
  };

  it('is made in one create: its name, no purpose, the functional area in each repository', async () => {
    const body = {
      customerId: CUSTOMER,
      name: 'Payments',
      purpose: null,
      members: [
        { repositoryId: SHOP, functionalAreaId: 'payments' },
        { repositoryId: WEB, functionalAreaId: 'payments' },
      ],
    };
    expect(suggestionBody(CUSTOMER, suggestion)).toEqual(body);
    fetchMock.mockResolvedValue(respond(201, { data: PAGE }));
    await makeSuggestion(API, CUSTOMER, suggestion);
    expect(call().init.method).toBe('POST');
    expect(JSON.parse(call().init.body as string)).toEqual(body);
  });
});

describe('capabilityProblem', () => {
  it('a name in use is the name’s, said with the customer', () => {
    expect(capabilityProblem(refused('NAME_TAKEN', 'taken'), 'Ledgerly')).toEqual({
      field: 'name',
      message: 'Ledgerly already has a capability of that name.',
      members: [],
    });
  });

  it('a member in another capability is the members’, with the api’s words and the members it named', () => {
    const members = [{ repositoryId: SHOP, functionalAreaId: 'refunds' }];
    const problem = capabilityProblem(
      refused(
        'IN_ANOTHER_CAPABILITY',
        'refunds is already counted in another capability, itself or through a functional area above or under it.',
        { members },
      ),
      'Ledgerly',
    );
    expect(problem.field).toBe('members');
    expect(problem.message).toContain('refunds is already counted in another capability');
    expect(problem.members).toEqual(members);
  });

  it('a repository of another customer is the members’', () => {
    const problem = capabilityProblem(refused('OUTSIDE_CUSTOMER', 'outside'), 'Ledgerly');
    expect(problem).toMatchObject({ field: 'members' });
    expect(problem.message).toBe("A member is in a repository that is not Ledgerly's. Remove it.");
  });

  it('a capability deleted meanwhile, and an api that did not answer, say what to do', () => {
    expect(
      capabilityProblem(new BrowserApiError('gone', 404, 'NOT_FOUND'), 'Ledgerly').message,
    ).toBe('This capability was deleted meanwhile. Close this and reload the page.');
    expect(capabilityProblem(new TypeError('Failed to fetch'), 'Ledgerly')).toEqual({
      field: 'general',
      message: 'The api did not answer. Try again.',
      members: [],
    });
  });

  it('comes from the envelope a refused write answers with', async () => {
    fetchMock.mockResolvedValue(
      respond(409, {
        error: { code: 'NAME_TAKEN', message: 'A capability is called Payments already.' },
      }),
    );
    const error = await createCapability(API, BODY).catch((caught: unknown) => caught);
    expect(capabilityProblem(error, 'Ledgerly').field).toBe('name');
  });
});
