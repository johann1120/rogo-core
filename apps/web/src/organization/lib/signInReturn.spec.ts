// An approval link visited with no session signs in first and comes back to the link
// (_plans/change-request-agent-interface.md, 2.5); every other path is left to the layout.

import { NextRequest } from 'next/server';
import { afterEach, describe, expect, it, vi } from 'vitest';

const { auth } = vi.hoisted(() => ({
  auth: { bypass: false, session: null as object | null },
}));

vi.mock('server-only', () => ({}));
vi.mock('@/env', () => ({
  env: {
    get authBypass() {
      return auth.bypass;
    },
  },
}));
vi.mock('@/organization/lib/auth0', () => ({
  auth0: { getSession: () => Promise.resolve(auth.session) },
}));

const ID = '00000000-0000-4000-8000-0000000000f1';

async function visit(path: string): Promise<Response | null> {
  const { signInFirst } = await import('./signInReturn');
  return signInFirst(new NextRequest(`http://web.test${path}`));
}

afterEach(() => {
  auth.bypass = false;
  auth.session = null;
});

describe('signing in from a link', () => {
  it('sends an approval link with no session to sign in, and back to the link', async () => {
    const res = await visit(`/approvals/${ID}`);
    expect(res?.status).toBe(307);
    const back = encodeURIComponent(`/approvals/${ID}`);
    expect(res?.headers.get('location')).toBe(`/auth/login?returnTo=${back}`);
  });

  it('keeps the query on the way back', async () => {
    const res = await visit(`/approvals/${ID}?from=slack`);
    const back = encodeURIComponent(`/approvals/${ID}?from=slack`);
    expect(res?.headers.get('location')).toBe(`/auth/login?returnTo=${back}`);
  });

  it('lets a signed-in visit through', async () => {
    auth.session = { user: { email: 'a@b.c' } };
    expect(await visit(`/approvals/${ID}`)).toBeNull();
  });

  it('lets every visit through under AUTH_BYPASS', async () => {
    auth.bypass = true;
    expect(await visit(`/approvals/${ID}`)).toBeNull();
  });

  it('leaves every other path to the layout', async () => {
    expect(await visit('/dashboard')).toBeNull();
    expect(await visit('/approvals')).toBeNull();
    expect(await visit(`/approvals/${ID}/more`)).toBeNull();
    expect(await visit('/auth/login')).toBeNull();
  });
});
