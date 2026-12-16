// Start anyway repeats a Start the api warned of (_plans/functional-areas/
// functional-area-hierarchy.md, Phase 5, 5.3): on the work-items route `anyway` rides in the
// query beside the customer; on the change request route, in the body. Anything else, and a
// Start without `anyway`, posts as the api built it.

import { describe, expect, it } from 'vitest';

import { startRequest } from './startRequest';

describe('startRequest', () => {
  it('posts a Start as the api built it, with an empty body', () => {
    expect(startRequest('/api/change-requests/c1/start')).toEqual({
      path: '/api/change-requests/c1/start',
      body: {},
    });
    expect(startRequest('/api/work-items/change-requests/c1/start?customerId=k')).toEqual({
      path: '/api/work-items/change-requests/c1/start?customerId=k',
      body: {},
    });
  });

  it('puts Start anyway in the work-items route’s query, once', () => {
    expect(
      startRequest('/api/work-items/change-requests/c1/start?customerId=k', { anyway: true }),
    ).toEqual({
      path: '/api/work-items/change-requests/c1/start?customerId=k&anyway=true',
      body: {},
    });
    expect(
      startRequest('/api/work-items/change-requests/c1/start?customerId=k&anyway=true', {
        anyway: true,
      }).path,
    ).toBe('/api/work-items/change-requests/c1/start?customerId=k&anyway=true');
  });

  it('puts Start anyway in the change request route’s body', () => {
    expect(startRequest('/api/change-requests/c1/start', { anyway: true })).toEqual({
      path: '/api/change-requests/c1/start',
      body: { anyway: true },
    });
  });

  it('leaves anything that is not a Start as it is', () => {
    expect(startRequest('/api/change-requests/c1/pause', { anyway: true })).toEqual({
      path: '/api/change-requests/c1/pause',
      body: {},
    });
  });
});
