import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import {
  CloudflareAccessAllowList,
  SITE_PEOPLE_POLICY,
  UnconfiguredAccessAllowList,
} from '../../src/organization/infrastructure/cloudflare/CloudflareAccessAllowList.js';
import { describeAccessAllowList } from './AccessAllowList.contract.js';

const ok = (result: unknown) => Response.json({ success: true, result });

interface StubPolicy {
  id: string;
  name: string;
  decision: string;
  include: { email: { email: string } }[];
}

function cloudflareStub() {
  const apps = [
    { id: 'app-acme', aud: 'aud-acme' },
    { id: 'app-other', aud: 'aud-other' },
  ];
  const policies = new Map<string, StubPolicy[]>([
    [
      'app-acme',
      [{ id: 'kept', name: 'Staff', decision: 'allow', include: [{ email: { email: 's@x.io' } }] }],
    ],
    ['app-other', []],
  ]);
  const revoked: string[] = [];
  const seen: { method: string; path: string; authorization: string | null }[] = [];
  let failing: 'UNAVAILABLE' | 'REFUSED' | null = null;
  const send: typeof fetch = async (input, init) => {
    const request = new Request(input, init);
    const path = new URL(request.url).pathname.replace('/client/v4/accounts/acct/access', '');
    seen.push({
      method: request.method,
      path,
      authorization: request.headers.get('authorization'),
    });
    const write = request.method !== 'GET';
    if (failing === 'UNAVAILABLE' && write) return new Response('upstream', { status: 503 });
    if (failing === 'REFUSED' && write)
      return Response.json({ success: false, errors: [{ code: 10_000 }] }, { status: 403 });
    if (path === '/apps') return ok(apps);
    if (path === '/organizations/revoke_user') {
      revoked.push(((await request.json()) as { email: string }).email);
      return ok(true);
    }
    const parts = path.split('/');
    const match =
      parts[1] === 'apps' && parts[3] === 'policies' && parts.length <= 5
        ? [path, parts[2], parts[4]]
        : null;
    const held = match?.[1] ? policies.get(match[1]) : undefined;
    if (!match || !held) return Response.json({ success: false }, { status: 404 });
    if (request.method === 'GET') return ok(held);
    if (request.method === 'DELETE') {
      held.splice(
        held.findIndex((policy) => policy.id === match[2]),
        1,
      );
      return ok({ id: match[2] });
    }
    const body = (await request.json()) as Omit<StubPolicy, 'id'>;
    if (body.include.length === 0) return Response.json({ success: false }, { status: 400 });
    if (request.method === 'POST') {
      const created = { ...body, id: randomUUID() };
      held.push(created);
      return ok(created);
    }
    const current = held.find((policy) => policy.id === match[2]);
    if (!current) return Response.json({ success: false }, { status: 404 });
    Object.assign(current, body);
    return ok(current);
  };
  return {
    send,
    policies,
    revoked,
    seen,
    fail: (kind: typeof failing) => {
      failing = kind;
    },
  };
}

function adapter(stub: ReturnType<typeof cloudflareStub>) {
  return new CloudflareAccessAllowList({ accountId: 'acct', apiToken: 'secret', fetch: stub.send });
}

describeAccessAllowList('CloudflareAccessAllowList over a stub of Cloudflare’s API', () => {
  const stub = cloudflareStub();
  return { list: adapter(stub), revoked: () => stub.revoked, fail: stub.fail };
});

it('keeps its emails in one policy of the application and leaves the others alone', async () => {
  const stub = cloudflareStub();
  const list = adapter(stub);
  const acme = { accessTeam: 'acme', accessAudience: 'aud-acme' };
  await list.add(acme, 'ada@example.com');
  await list.add(acme, 'bob@example.com');
  const held = stub.policies.get('app-acme') ?? [];
  expect(held.map((policy) => policy.name)).toEqual(['Staff', SITE_PEOPLE_POLICY]);
  expect(held[1]?.include).toEqual([
    { email: { email: 'ada@example.com' } },
    { email: { email: 'bob@example.com' } },
  ]);
  await list.remove(acme, 'ada@example.com');
  await list.remove(acme, 'bob@example.com');
  expect((stub.policies.get('app-acme') ?? []).map((policy) => policy.name)).toEqual(['Staff']);
  expect(stub.seen.every((call) => call.authorization === 'Bearer secret')).toBe(true);
  await expect(
    list.add({ accessTeam: 'x', accessAudience: 'aud-unknown' }, 'a@b.io'),
  ).rejects.toMatchObject({ code: 'REFUSED', reason: 'unknown_application' });
});

it('answers unavailable when Cloudflare does not answer or is not configured', async () => {
  const acme = { accessTeam: 'acme', accessAudience: 'aud-acme' };
  const silent = new CloudflareAccessAllowList({
    accountId: 'acct',
    apiToken: 'secret',
    fetch: () => Promise.reject(new DOMException('timed out', 'TimeoutError')),
  });
  await expect(silent.add(acme, 'a@b.io')).rejects.toMatchObject({ code: 'UNAVAILABLE' });
  await expect(new UnconfiguredAccessAllowList().add()).rejects.toMatchObject({
    code: 'UNAVAILABLE',
    reason: 'not_configured',
  });
});
