// The approval requests' store CONTRACT (_plans/change-request-agent-interface.md, 2.1–2.4, 2.8):
// a second identical call while the first is pending finds it, concurrent ones store one row, and
// an expired one does not stand in; a claim has one winner under real concurrency, and a claim
// racing a reject, a withdraw or the expiry has exactly one outcome; only the claim's execution id
// finishes it; recovery lists old claims and one recoverer re-claims each; one sweep at a time.
// Run against the in-memory store in `pnpm check` (ApprovalRequests.fake.spec.ts) and against
// Prisma on the e2e database (test/e2e/platform/approval-requests.contract.e2e.spec.ts).

import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type {
  ApprovalRequests,
  NewApprovalRequest,
} from '../../src/platform/core/agent-approvals/ApprovalRequests.port.js';
import { approvalRequesterSub } from '../../src/platform/core/agent-approvals/ApprovalService.js';

export interface ApprovalRequestsHarness {
  store: ApprovalRequests;
  // Removes what the suite wrote (a shared database).
  forget?(ids: readonly string[]): Promise<void>;
  teardown?(): Promise<void>;
}

const MINUTE = 60_000;
const CONCURRENCY = 8;

export function describeApprovalRequestsContract(
  name: string,
  makeHarness: () => Promise<ApprovalRequestsHarness>,
): void {
  describe(`ApprovalRequests contract — ${name}`, () => {
    let harness: ApprovalRequestsHarness;
    let store: ApprovalRequests;
    const written: string[] = [];

    beforeAll(async () => {
      harness = await makeHarness();
      store = harness.store;
    });

    afterAll(async () => {
      await harness.forget?.(written);
      await harness.teardown?.();
    });

    function newRequest(overrides: Partial<NewApprovalRequest> = {}): NewApprovalRequest {
      const at = overrides.at ?? new Date();
      const id = overrides.id ?? randomUUID();
      const requestedBy = overrides.requestedBy ?? `system:${randomUUID()}`;
      written.push(id);
      return {
        id,
        subject: { kind: 'change_request', id: randomUUID() },
        tool: 'contract_noop',
        args: { changeRequestId: 'x', note: 'n' },
        facts: { runId: 'run-1', step: 'plan_review' },
        reason: 'the run is stuck',
        requestedBy,
        requestedBySub: approvalRequesterSub(requestedBy),
        dedupeKey: randomUUID().replaceAll('-', ''),
        expiresAt: new Date(at.getTime() + 10 * MINUTE),
        at,
        ...overrides,
      };
    }

    async function pending(overrides: Partial<NewApprovalRequest> = {}) {
      const { request } = await store.createOrFindPending(newRequest(overrides));
      return request;
    }

    it('stores a request pending, with its subject, args and facts as given', async () => {
      const input = newRequest();
      const { request, created } = await store.createOrFindPending(input);
      expect(created).toBe(true);
      expect(request).toMatchObject({
        id: input.id,
        subject: input.subject,
        tool: 'contract_noop',
        args: input.args,
        facts: input.facts,
        reason: input.reason,
        requestedBy: input.requestedBy,
        status: 'pending',
        decidedBy: null,
        decidedAt: null,
        claimedAt: null,
        executionId: null,
        result: null,
      });
      expect(request.expiresAt.getTime()).toBe(input.expiresAt.getTime());
      expect(await store.byId(input.id)).toMatchObject({ id: input.id, status: 'pending' });
      expect(await store.byId(randomUUID())).toBeNull();
    });

    it('a second identical call while the first is pending returns the same request', async () => {
      const first = newRequest();
      await store.createOrFindPending(first);
      const again = await store.createOrFindPending(newRequest({ dedupeKey: first.dedupeKey }));
      expect(again.created).toBe(false);
      expect(again.request.id).toBe(first.id);
    });

    it('concurrent identical calls store one request', async () => {
      const dedupeKey = randomUUID().replaceAll('-', '');
      const subject = { kind: 'work_item' as const, id: randomUUID() };
      const results = await Promise.all(
        Array.from({ length: CONCURRENCY }, () =>
          store.createOrFindPending(newRequest({ dedupeKey, subject })),
        ),
      );
      expect(results.filter((result) => result.created)).toHaveLength(1);
      expect(new Set(results.map((result) => result.request.id)).size).toBe(1);
      expect(await store.list({ subject })).toHaveLength(1);
    });

    it('a different call is a new request; a decided one does not stand in', async () => {
      const first = await pending();
      const other = await store.createOrFindPending(newRequest());
      expect(other.created).toBe(true);
      expect(other.request.id).not.toBe(first.id);

      await store.decidePending(first.id, 'rejected', 'person-1', new Date());
      const after = await store.createOrFindPending(newRequest({ dedupeKey: first.dedupeKey }));
      expect(after.created).toBe(true);
      expect(after.request.id).not.toBe(first.id);
    });

    it('an expired pending request is expired, not returned, by an identical call', async () => {
      const at = new Date();
      const old = await pending({ expiresAt: new Date(at.getTime() - 1000) });
      const next = await store.createOrFindPending(newRequest({ dedupeKey: old.dedupeKey, at }));
      expect(next.created).toBe(true);
      expect((await store.byId(old.id))?.status).toBe('expired');
    });

    it('a claim records the person, the claim time and the execution id', async () => {
      const request = await pending();
      const at = new Date();
      const executionId = randomUUID();
      const claimed = await store.claim(request.id, { decidedBy: 'person-1', executionId, at });
      expect(claimed).toMatchObject({ status: 'claimed', decidedBy: 'person-1', executionId });
      expect(claimed?.claimedAt?.getTime()).toBe(at.getTime());
      // Claimed is not pending any more: a second claim, a reject or a withdraw do nothing.
      expect(
        await store.claim(request.id, { decidedBy: 'p2', executionId: randomUUID(), at }),
      ).toBeNull();
      expect(await store.decidePending(request.id, 'rejected', 'p2', at)).toBeNull();
      expect(
        await store.decidePending(request.id, 'withdrawn', request.requestedBy, at),
      ).toBeNull();
    });

    it('N concurrent claims: exactly one wins', async () => {
      const request = await pending();
      const at = new Date();
      const claims = await Promise.all(
        Array.from({ length: CONCURRENCY }, (_, index) =>
          store.claim(request.id, { decidedBy: `person-${index}`, executionId: randomUUID(), at }),
        ),
      );
      const winners = claims.filter((claim) => claim !== null);
      expect(winners).toHaveLength(1);
      const stored = await store.byId(request.id);
      expect(stored?.executionId).toBe(winners[0]?.executionId);
      expect(stored?.decidedBy).toBe(winners[0]?.decidedBy);
    });

    it('a claim racing a reject: one outcome', async () => {
      for (let round = 0; round < 4; round += 1) {
        const request = await pending();
        const at = new Date();
        const [claimed, rejected] = await Promise.all([
          store.claim(request.id, { decidedBy: 'p1', executionId: randomUUID(), at }),
          store.decidePending(request.id, 'rejected', 'p2', at),
        ]);
        expect([claimed, rejected].filter((outcome) => outcome !== null)).toHaveLength(1);
        const stored = await store.byId(request.id);
        expect(stored?.status).toBe(claimed === null ? 'rejected' : 'claimed');
      }
    });

    it('a claim racing a withdraw: one outcome; only the requester withdraws', async () => {
      const request = await pending();
      expect(
        await store.decidePending(request.id, 'withdrawn', 'someone-else', new Date()),
      ).toBeNull();
      const at = new Date();
      const [claimed, withdrawn] = await Promise.all([
        store.claim(request.id, { decidedBy: 'p1', executionId: randomUUID(), at }),
        store.decidePending(request.id, 'withdrawn', request.requestedBy, at),
      ]);
      expect([claimed, withdrawn].filter((outcome) => outcome !== null)).toHaveLength(1);
      if (withdrawn !== null) {
        expect(withdrawn).toMatchObject({ status: 'withdrawn', decidedBy: request.requestedBy });
      }
    });

    it('a claim racing the expiry: one outcome; a request past expiry cannot be claimed', async () => {
      const at = new Date();
      const late = await pending({ expiresAt: new Date(at.getTime() - 1) });
      expect(
        await store.claim(late.id, { decidedBy: 'p1', executionId: randomUUID(), at }),
      ).toBeNull();

      const request = await pending({ expiresAt: new Date(at.getTime() + 5) });
      const later = new Date(at.getTime() + 10);
      const [claimed, expired] = await Promise.all([
        store.claim(request.id, { decidedBy: 'p1', executionId: randomUUID(), at }),
        store.expireDue(later, request.id),
      ]);
      expect(Number(claimed !== null) + expired.length).toBe(1);
    });

    it('expireDue expires pending requests past their time, and only those', async () => {
      const at = new Date();
      const due = await pending({ expiresAt: new Date(at.getTime() - 1000) });
      const live = await pending();
      const claimedOne = await pending({ expiresAt: new Date(at.getTime() + 1000) });
      await store.claim(claimedOne.id, { decidedBy: 'p1', executionId: randomUUID(), at });

      const expired = await store.expireDue(new Date(at.getTime() + 2000));
      const ids = expired.map((request) => request.id);
      expect(ids).toContain(due.id);
      expect(ids).not.toContain(live.id);
      expect(ids).not.toContain(claimedOne.id);
      const stored = await store.byId(due.id);
      expect(stored?.status).toBe('expired');
      expect(stored?.decidedAt).not.toBeNull();
      expect((await store.byId(claimedOne.id))?.status).toBe('claimed');
    });

    it('finish records the outcome only for the claim holding the execution id', async () => {
      const request = await pending();
      const executionId = randomUUID();
      const at = new Date();
      await store.claim(request.id, { decidedBy: 'p1', executionId, at });
      const result = { code: 'done' as const, message: 'Done', output: { redo: 'r1' } };
      expect(
        await store.finish(request.id, randomUUID(), { status: 'approved', result, at }),
      ).toBeNull();
      const finished = await store.finish(request.id, executionId, {
        status: 'approved',
        result,
        at,
      });
      expect(finished).toMatchObject({ status: 'approved', result, executionId });
      // Once finished, a second finish changes nothing.
      expect(
        await store.finish(request.id, executionId, {
          status: 'failed',
          result: { code: 'failed', message: 'x' },
          at,
        }),
      ).toBeNull();
      expect((await store.byId(request.id))?.status).toBe('approved');
    });

    it('recovery lists old claims, and one recoverer re-claims each', async () => {
      const at = new Date();
      const old = await pending();
      const claimedAt = new Date(at.getTime() - 10 * MINUTE);
      await store.claim(old.id, { decidedBy: 'p1', executionId: randomUUID(), at: claimedAt });
      const fresh = await pending();
      await store.claim(fresh.id, { decidedBy: 'p1', executionId: randomUUID(), at });

      const listed = await store.claimedBefore(new Date(at.getTime() - MINUTE), 1000);
      const ids = listed.map((request) => request.id);
      expect(ids).toContain(old.id);
      expect(ids).not.toContain(fresh.id);

      const recoverers = await Promise.all(
        Array.from({ length: CONCURRENCY }, () => store.reclaim(old.id, claimedAt, at)),
      );
      const winners = recoverers.filter((claim) => claim !== null);
      expect(winners).toHaveLength(1);
      expect(winners[0]?.claimedAt?.getTime()).toBe(at.getTime());
      expect(winners[0]?.executionId).toBe(listed.find((r) => r.id === old.id)?.executionId);
    });

    it('lists by status, requester and subject, newest first', async () => {
      const requestedBy = `system-${randomUUID()}`;
      const subject = { kind: 'change_request' as const, id: randomUUID() };
      const t0 = new Date();
      const a = await pending({ requestedBy, subject, at: t0 });
      const b = await pending({ requestedBy, subject, at: new Date(t0.getTime() + 1000) });
      await store.decidePending(a.id, 'rejected', 'p1', new Date());

      expect((await store.list({ requestedBy })).map((r) => r.id)).toEqual([b.id, a.id]);
      expect(await store.references({ requestedBy, limit: 1 })).toEqual([
        { id: b.id, createdAt: b.createdAt, subject: b.subject },
      ]);
      expect(
        await store.references({ requestedBy, before: { id: b.id, createdAt: b.createdAt } }),
      ).toEqual([{ id: a.id, createdAt: a.createdAt, subject: a.subject }]);
      expect((await store.list({ requestedBy, status: ['pending'] })).map((r) => r.id)).toEqual([
        b.id,
      ]);
      expect((await store.list({ subject, limit: 1 })).map((r) => r.id)).toEqual([b.id]);
    });

    it('stores and filters the exact person across raw, editor and conversation requester ids', async () => {
      const sub = `auth0|tenant:${randomUUID()}:ada`;
      const requesters = [
        sub,
        `via:editor:claude_code:${sub}`,
        `via:editor:codex:${sub}`,
        `via:${randomUUID()}:${sub}`,
      ];
      const own = [];
      for (const requestedBy of requesters) {
        const row = await pending({ requestedBy });
        own.push(row.id);
        expect(row.requestedBySub).toBe(sub);
        expect((await store.byId(row.id))?.requestedBySub).toBe(sub);
      }
      await pending({ requestedBy: `via:editor:codex:other:${sub}` });
      const system = await pending({ requestedBy: `system:${randomUUID()}` });
      expect(system.requestedBySub).toBeNull();
      expect(new Set((await store.list({ requestedBySub: sub })).map((row) => row.id))).toEqual(
        new Set(own),
      );
    });

    it('paginates a person’s requests deterministically when timestamps tie', async () => {
      const sub = `auth0|pages:${randomUUID()}`;
      const at = new Date();
      const writtenHere = [];
      for (let index = 0; index < 5; index += 1) {
        writtenHere.push(await pending({ requestedBy: `via:editor:codex:${sub}`, at }));
      }
      const seen: string[] = [];
      let before: { createdAt: Date; id: string } | undefined;
      for (;;) {
        const page = await store.list({
          requestedBySub: sub,
          limit: 2,
          ...(before === undefined ? {} : { before }),
        });
        seen.push(...page.map((row) => row.id));
        const last = page.at(-1);
        if (last === undefined) break;
        before = { createdAt: last.createdAt, id: last.id };
      }
      expect(seen).toEqual(writtenHere.map((row) => row.id).toSorted((a, b) => b.localeCompare(a)));
      expect(new Set(seen).size).toBe(5);
    });

    it('withdraws only an allowed requester id, with an empty set refusing the write', async () => {
      const sub = `auth0|withdraw:${randomUUID()}:ada`;
      const request = await pending({ requestedBy: `via:${randomUUID()}:${sub}` });
      const at = new Date();
      expect(await store.decidePending(request.id, 'withdrawn', sub, at, [])).toBeNull();
      expect(
        await store.decidePending(request.id, 'withdrawn', sub, at, ['another-requester']),
      ).toBeNull();
      expect((await store.byId(request.id))?.status).toBe('pending');
      expect(
        await store.decidePending(request.id, 'withdrawn', sub, at, [
          request.requestedBy,
          `via:editor:codex:${sub}`,
        ]),
      ).toMatchObject({ status: 'withdrawn', decidedBy: sub });
      const rejected = await pending();
      expect(await store.decidePending(rejected.id, 'rejected', sub, at, [])).toMatchObject({
        status: 'rejected',
        decidedBy: sub,
      });
    });

    it('keeps how a person through a model filed it (`via`), null for a System', async () => {
      const conversationId = randomUUID();
      const via = { conversationId, model: 'claude-sonnet-5-5' };
      const filed = await pending({ requestedBy: `via:${conversationId}:auth0|ada`, via });
      expect(filed.via).toEqual(via);
      expect((await store.byId(filed.id))?.via).toEqual(via);
      expect((await pending()).via).toBeNull();
    });

    it('lists one conversation’s requests by requester prefix, decided after a moment', async () => {
      const conversationId = randomUUID();
      const prefix = `via:${conversationId}:`;
      const t0 = new Date();
      const a = await pending({ requestedBy: `${prefix}auth0|ada`, at: t0 });
      const b = await pending({ requestedBy: `${prefix}auth0|bob`, at: t0 });
      await pending({ requestedBy: `via:${randomUUID()}:auth0|ada`, at: t0 });
      await store.decidePending(a.id, 'rejected', 'auth0|ada', new Date(t0.getTime() + 1000));
      await store.decidePending(b.id, 'rejected', 'auth0|bob', new Date(t0.getTime() + 3000));

      const mine = await store.list({ requestedByPrefix: prefix });
      expect(new Set(mine.map((r) => r.id))).toEqual(new Set([a.id, b.id]));
      const later = await store.list({
        requestedByPrefix: prefix,
        decidedSince: new Date(t0.getTime() + 2000),
      });
      expect(later.map((r) => r.id)).toEqual([b.id]);
    });

    it('one sweep at a time: the lease', async () => {
      const holder = `holder-${randomUUID()}`;
      const other = `holder-${randomUUID()}`;
      expect(await store.takeLease(holder, MINUTE)).toBe(true);
      expect(await store.takeLease(other, MINUTE)).toBe(false);
      // The holder renews its own.
      expect(await store.takeLease(holder, MINUTE)).toBe(true);
      await store.releaseLease(holder);
      expect(await store.takeLease(other, MINUTE)).toBe(true);
      await store.releaseLease(other);
    });
  });
}
