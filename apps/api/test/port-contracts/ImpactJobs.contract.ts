import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { impactSourceVersion } from '../../src/dispatch/core/facts/impact-identity.js';
import { impactClaimOf, impactJobKeyOf } from '../../src/dispatch/core/impact-jobs/jobs.js';
import type {
  IDispatchStore,
  JudgementWrite,
} from '../../src/dispatch/core/ports/DispatchStore.port.js';
import type {
  IImpactJobs,
  ImpactClaimRequest,
  ImpactJob,
  ImpactJobInput,
} from '../../src/dispatch/core/ports/ImpactJobs.port.js';
// The injected future clock separates fixture retry/lease times from real worker time.
// The PostgreSQL harness also holds the published poll lease to isolate queued fixtures.
export const IMPACT_CONTRACT_NOW = new Date('2099-11-12T12:00:00Z');
const NOW = IMPACT_CONTRACT_NOW;
const later = (ms: number) => new Date(NOW.getTime() + ms);
export function impactJobInput(over: Partial<ImpactJobInput> = {}): ImpactJobInput {
  const changeRequestId = over.changeRequestId ?? randomUUID();
  const sourceIdentity = over.sourceIdentity ?? {
    changeRequestId,
    designVersion: 'design',
    sourceVersion: 'source',
    headSha: 'own-head',
    baseSha: 'base',
  };
  const codeMapVersion = over.codeMapVersion ?? 'map';
  return {
    customerId: randomUUID(),
    repositoryId: randomUUID(),
    changeRequestId,
    sinceKey: 'base',
    headSha: 'landed-head',
    sourceIdentity,
    sourceVersion: impactSourceVersion(sourceIdentity, codeMapVersion),
    codeMapVersion,
    ...over,
  };
}
export function impactJobJudgement(
  job: ImpactJob,
  verdict: JudgementWrite['verdict'] = 'affects',
): JudgementWrite {
  return {
    customerId: job.customerId,
    changeRequestId: job.changeRequestId,
    sinceKey: job.sinceKey,
    headSha: job.headSha,
    sourceVersion: job.sourceVersion,
    verdict,
    reason: verdict === 'no_model' ? null : 'The shared contract changed.',
    redo: verdict === 'affects' ? 'detailed_design' : null,
    note: null,
    askId: verdict === 'no_model' ? null : randomUUID(),
  };
}
interface Harness {
  jobs: IImpactJobs;
  store: Pick<IDispatchStore, 'saveJudgement' | 'judgementsOf' | 'judgedSince'>;
  transaction<T>(work: (tx: unknown) => Promise<T>): Promise<T>;
  setClock(now: Date): void;
  advanceOnSave(at: Date): void;
  advanceOnLegacyRead(at: Date): void;
  teardown?(): Promise<void>;
}
export function impactJobsContract(name: string, setup: () => Harness | Promise<Harness>): void {
  describe('Change impact jobs — ' + name, () => {
    let h: Harness;
    beforeAll(async () => {
      h = await setup();
    });
    beforeEach(() => {
      h.setClock(NOW);
    });
    afterAll(async () => {
      await h.teardown?.();
    });
    const enqueue = (input = impactJobInput()) => h.jobs.enqueue(input, NOW);
    const claim = (job: ImpactJob, over: Partial<ImpactClaimRequest> = {}) =>
      h.jobs.claim({
        id: job.id,
        owner: 'worker',
        attemptId: randomUUID(),
        now: NOW,
        leaseMs: 1000,
        maxPerDay: 50,
        maxAttempts: 2,
        hasModel: true,
        maxConcurrentPerCustomer: 4,
        ...over,
      });
    async function running(
      job: ImpactJob,
      over: Partial<ImpactClaimRequest> = {},
    ): Promise<ImpactJob> {
      const out = await claim(job, over);
      if (out === null) throw new Error('Expected impact claim');
      return out;
    }
    it('preserves source-fenced advice against legacy writes while accepting the next current revision', async () => {
      const job = await enqueue();
      const current = impactJobJudgement(job);
      const legacy = { ...current, verdict: 'unaffected' as const };
      delete legacy.sourceVersion;
      const old = await h.store.saveJudgement(legacy, { now: NOW });
      expect(old.sourceVersion).toBeUndefined();
      const accepted = await h.store.saveJudgement(current, { now: NOW, attempts: 1 });
      expect(await h.store.saveJudgement(legacy, { now: later(1), attempts: 99 })).toEqual(
        accepted,
      );
      await h.transaction(async (transaction) => {
        const next = await h.store.saveJudgement(
          { ...current, sourceVersion: 'b'.repeat(64), verdict: 'unsure' },
          { transaction, now: later(2), attempts: 2 },
        );
        expect(await h.store.saveJudgement(legacy, { transaction, now: later(3) })).toEqual(next);
      });
      expect(await h.store.judgementsOf([job.changeRequestId])).toEqual([
        expect.objectContaining({ sourceVersion: 'b'.repeat(64), verdict: 'unsure', attempts: 2 }),
      ]);
    });
    it('concurrent callers share an immutable key and detached reads', async () => {
      const input = impactJobInput();
      const [a, b] = await Promise.all([enqueue(input), enqueue(input)]);
      expect(a).toEqual(b);
      expect(a.key).toBe(impactJobKeyOf(input));
      expect((await enqueue(a)).id).toBe(a.id);
      expect(
        (
          await enqueue({
            ...input,
            sourceIdentity: {
              ...input.sourceIdentity,
              snapshotId: 'incidental-churn',
            } as typeof input.sourceIdentity,
          })
        ).id,
      ).toBe(a.id);
      a.sourceIdentity = { ...a.sourceIdentity, designVersion: 'caller edit' };
      expect(await h.jobs.get(a.id)).toEqual(b);
      expect(await h.jobs.forCustomer(input.customerId)).toHaveLength(1);
    });
    it('enqueue joins publication and rolls back without leaving a job', async () => {
      const input = impactJobInput();
      await expect(
        h.transaction(async (tx) => {
          await h.jobs.enqueue(input, NOW, tx);
          throw new Error('source moved');
        }),
      ).rejects.toThrow('source moved');
      expect(await h.jobs.forCustomer(input.customerId)).toEqual([]);
    });
    it('same transaction enqueues reuse a row; a current source obsoletes its predecessor', async () => {
      const input = impactJobInput();
      await h.transaction(async (tx) => {
        expect(await h.jobs.enqueue(input, NOW, tx)).toEqual(await h.jobs.enqueue(input, NOW, tx));
      });
      const old = (await h.jobs.forCustomer(input.customerId))[0];
      if (old === undefined) throw new Error('Missing job');
      const sourceIdentity = { ...input.sourceIdentity, sourceVersion: 'new source' };
      const current = await enqueue({
        ...input,
        sourceIdentity,
        sourceVersion: impactSourceVersion(sourceIdentity, input.codeMapVersion),
      });
      expect(current.id).not.toBe(old.id);
      expect(await h.jobs.get(old.id)).toMatchObject({ state: 'obsolete' });
    });
    it('repeating a live claim operation reuses its receipt and quota', async () => {
      const job = await enqueue();
      const attemptId = randomUUID();
      const first = await running(job, { attemptId });
      expect(await claim(job, { attemptId })).toEqual(first);
      expect(await h.jobs.attemptsOf(job.id)).toHaveLength(1);
      expect(await h.jobs.budgetUsed(job.customerId, NOW)).toBe(1);
      expect(await claim(job, { attemptId, owner: 'different' })).toBeNull();
    });
    it('one atomic customer quota covers concurrent callers and separate attempts', async () => {
      const customerId = randomUUID();
      const jobs = await Promise.all(
        Array.from({ length: 6 }, () => enqueue(impactJobInput({ customerId }))),
      );
      const claimed = await Promise.all(
        jobs.map((job) => claim(job, { maxPerDay: 2, maxConcurrentPerCustomer: 10 })),
      );
      expect(claimed.filter(Boolean)).toHaveLength(2);
      expect(await h.jobs.budgetUsed(customerId, NOW)).toBe(2);
      expect(
        (await h.jobs.forCustomer(customerId)).filter((job) => job.state === 'waiting_budget'),
      ).toHaveLength(4);
    });
    it('no-model work is free even at zero budget and waits without repeated records', async () => {
      const job = await running(await enqueue(), { hasModel: false, maxPerDay: 0 });
      expect(job.attempts).toBe(0);
      expect(
        await h.jobs.settle(
          impactClaimOf(job),
          {
            state: 'waiting_model',
            judgement: impactJobJudgement(job, 'no_model'),
            retryAt: later(100),
          },
          NOW,
        ),
      ).toBe(true);
      expect(await h.jobs.budgetUsed(job.customerId, NOW)).toBe(0);
      expect(await h.jobs.get(job.id)).toMatchObject({ state: 'waiting_model', attempts: 0 });
      expect(await h.jobs.deferModelCheck(job.id, job.epoch, NOW, later(200))).toBe(true);
      expect(await h.jobs.deferModelCheck(job.id, job.epoch + 1, NOW, later(200))).toBe(false);
      expect(
        (await h.jobs.due({ now: later(199), limit: 100, perCustomer: 20 })).some(
          (row) => row.id === job.id,
        ),
      ).toBe(false);
      expect(await h.store.judgementsOf([job.changeRequestId])).toMatchObject([
        { verdict: 'no_model', attempts: 1 },
      ]);
    });
    it('an assignment disappearing after claim refunds quota and paid attempts', async () => {
      const job = await running(await enqueue(), { maxPerDay: 1 });
      expect(
        await h.jobs.settle(
          impactClaimOf(job),
          {
            state: 'waiting_model',
            judgement: impactJobJudgement(job, 'no_model'),
            retryAt: later(1),
          },
          NOW,
        ),
      ).toBe(true);
      expect(await h.jobs.budgetUsed(job.customerId, NOW)).toBe(0);
      expect(await h.jobs.attemptsOf(job.id)).toMatchObject([
        { paid: false, state: 'waiting_model' },
      ]);
      h.setClock(later(1));
      const retried = await running(job, { now: later(1), maxPerDay: 1 });
      expect(retried.attempts).toBe(1);
    });
    it('a free preflight failure is bounded and is excluded from the paid budget', async () => {
      const job = await running(await enqueue(), { hasModel: false, maxPerDay: 0 });
      expect(
        await h.jobs.settle(
          impactClaimOf(job),
          {
            state: 'waiting_model',
            judgement: impactJobJudgement(job, 'failed'),
            retryAt: later(1),
            failureClass: 'route_unread',
            reason: 'The configured choice could not be read.',
          },
          NOW,
        ),
      ).toBe(true);
      expect(await h.jobs.budgetUsed(job.customerId, NOW)).toBe(0);
      expect(await h.jobs.get(job.id)).toMatchObject({ attempts: 1 });
      h.setClock(later(1));
      const paid = await running(job, { now: later(1), maxPerDay: 1 });
      expect(paid.attempts).toBe(2);
    });
    it('a free claim cannot publish a model verdict', async () => {
      const job = await running(await enqueue(), { hasModel: false });
      await expect(
        h.jobs.settle(
          impactClaimOf(job),
          { state: 'ready', judgement: impactJobJudgement(job, 'unaffected') },
          NOW,
        ),
      ).rejects.toThrow('Invalid impact judgement transition');
      expect(await h.store.judgementsOf([job.changeRequestId])).toEqual([]);
      expect(await h.jobs.budgetUsed(job.customerId, NOW)).toBe(0);
    });
    it('no_model followed by a configured failure has one current failed attempt', async () => {
      const job = await running(await enqueue(), { hasModel: false });
      await h.jobs.settle(
        impactClaimOf(job),
        {
          state: 'waiting_model',
          judgement: impactJobJudgement(job, 'no_model'),
          retryAt: later(1),
        },
        NOW,
      );
      h.setClock(later(1));
      const next = await running(job, { now: later(1) });
      await h.jobs.settle(
        impactClaimOf(next),
        {
          state: 'retryable_failed',
          judgement: impactJobJudgement(next, 'failed'),
          retryAt: later(100),
          failureClass: 'model_failed',
          reason: 'The judgement failed.',
        },
        later(1),
      );
      expect(await h.store.judgementsOf([job.changeRequestId])).toMatchObject([
        { verdict: 'failed', attempts: 1, sourceVersion: job.sourceVersion },
      ]);
    });
    it('failed retries consume actual attempt quota rather than one current judgement row', async () => {
      const job = await running(await enqueue(), { maxPerDay: 2 });
      await h.jobs.settle(
        impactClaimOf(job),
        {
          state: 'retryable_failed',
          judgement: impactJobJudgement(job, 'failed'),
          retryAt: later(1),
          failureClass: 'failed',
          reason: 'Failed.',
        },
        NOW,
      );
      h.setClock(later(1));
      const retry = await running(job, { now: later(1), maxPerDay: 2 });
      await h.jobs.settle(
        impactClaimOf(retry),
        { state: 'ready', judgement: impactJobJudgement(retry) },
        later(1),
      );
      expect(await h.jobs.budgetUsed(job.customerId, NOW)).toBe(2);
      expect(await h.store.judgedSince(job.customerId, impactDay(NOW))).toBe(1);
      const next = await enqueue(impactJobInput({ customerId: job.customerId }));
      expect(await claim(next, { now: later(1), maxPerDay: 2 })).toBeNull();
      expect(await h.jobs.get(next.id)).toMatchObject({ state: 'waiting_budget' });
    });
    it('legacy paid history seeds the new UTC-day quota; current managed records are not double counted', async () => {
      const input = impactJobInput();
      const legacy = impactJobJudgement({
        ...input,
        id: 'legacy',
        key: 'legacy',
        state: 'ready',
        epoch: 0,
        owner: null,
        attemptId: null,
        attempts: 1,
        leaseUntil: null,
        retryAt: null,
        askId: null,
        failureClass: null,
        reason: null,
        createdAt: NOW,
        updatedAt: NOW,
      });
      delete legacy.sourceVersion;
      await h.store.saveJudgement(legacy, { now: NOW });
      expect(await h.jobs.budgetUsed(input.customerId, NOW)).toBe(1);
      const job = await enqueue(impactJobInput({ customerId: input.customerId }));
      expect(await claim(job, { maxPerDay: 1 })).toBeNull();
      const tomorrow = later(86_400_000);
      h.setClock(tomorrow);
      expect(await claim(job, { now: tomorrow, maxPerDay: 1 })).not.toBeNull();
      expect(await h.jobs.budgetUsed(input.customerId, tomorrow)).toBe(1);
    });
    it('crash recovery has a new paid receipt and rejects expired owners', async () => {
      const first = await running(await enqueue());
      h.setClock(later(1001));
      const second = await running(first, { now: later(1001), owner: 'replacement' });
      expect(second.epoch).toBe(first.epoch + 1);
      expect(
        await h.jobs.settle(
          impactClaimOf(first),
          { state: 'ready', judgement: impactJobJudgement(first) },
          later(1001),
        ),
      ).toBe(false);
      expect(
        await h.jobs.settle(
          impactClaimOf(second),
          { state: 'ready', judgement: impactJobJudgement(second) },
          later(1001),
        ),
      ).toBe(true);
      expect(await h.jobs.budgetUsed(first.customerId, NOW)).toBe(2);
      expect(await h.jobs.attemptsOf(first.id)).toMatchObject([
        { state: 'expired', paid: true },
        { state: 'ready', paid: true },
      ]);
    });
    it('heartbeat extends only the current, unexpired owner', async () => {
      const job = await running(await enqueue());
      h.setClock(later(500));
      expect(await h.jobs.heartbeat(impactClaimOf(job), later(500), 1000)).toBe(true);
      expect(
        await h.jobs.heartbeat({ ...impactClaimOf(job), epoch: job.epoch + 1 }, later(500), 1000),
      ).toBe(false);
      h.setClock(later(1501));
      expect(await h.jobs.heartbeat(impactClaimOf(job), later(1501), 1000)).toBe(false);
    });
    it('settlement is atomic with judgement and rolls back under a rejected source publication', async () => {
      const job = await running(await enqueue());
      await expect(
        h.transaction(async (tx) => {
          expect(
            await h.jobs.settle(
              impactClaimOf(job),
              { state: 'ready', judgement: impactJobJudgement(job) },
              NOW,
              tx,
            ),
          ).toBe(true);
          throw new Error('publication failed');
        }),
      ).rejects.toThrow('publication failed');
      expect(await h.jobs.get(job.id)).toMatchObject({ state: 'running' });
      expect(await h.store.judgementsOf([job.changeRequestId])).toEqual([]);
      await h.transaction(async (tx) => {
        expect(
          await h.jobs.settle(
            impactClaimOf(job),
            { state: 'ready', judgement: impactJobJudgement(job) },
            NOW,
            tx,
          ),
        ).toBe(true);
        expect(
          await h.jobs.settle(
            impactClaimOf(job),
            { state: 'ready', judgement: impactJobJudgement(job) },
            NOW,
            tx,
          ),
        ).toBe(false);
      });
      expect(await h.jobs.get(job.id)).toMatchObject({ state: 'ready' });
    });
    it('stale source versions and foreign identities cannot publish', async () => {
      const job = await running(await enqueue());
      await expect(
        h.jobs.settle(
          impactClaimOf(job),
          { state: 'ready', judgement: { ...impactJobJudgement(job), sourceVersion: 'old' } },
          NOW,
        ),
      ).rejects.toThrow('does not match');
      expect(await h.store.judgementsOf([job.changeRequestId])).toEqual([]);
      await h.jobs.obsoleteForChangeRequest(job.changeRequestId, NOW);
      expect(
        await h.jobs.settle(
          impactClaimOf(job),
          { state: 'ready', judgement: impactJobJudgement(job) },
          NOW,
        ),
      ).toBe(false);
    });
    it('unsupported evidence stays explicit and maximum failures do not call again', async () => {
      const job = await running(await enqueue());
      await h.jobs.settle(
        impactClaimOf(job),
        {
          state: 'unsupported',
          judgement: impactJobJudgement(job, 'failed'),
          failureClass: 'evidence_unsupported',
          reason: 'Evidence exceeds supported limits.',
        },
        NOW,
      );
      expect(
        (await h.jobs.due({ now: later(10_000), limit: 100, perCustomer: 100 })).some(
          (row) => row.id === job.id,
        ),
      ).toBe(false);
      const failed = await running(await enqueue());
      await h.jobs.settle(
        impactClaimOf(failed),
        {
          state: 'retryable_failed',
          judgement: impactJobJudgement(failed, 'failed'),
          retryAt: later(1),
          failureClass: 'failed',
          reason: 'Failed.',
        },
        NOW,
      );
      h.setClock(later(1));
      expect(await claim(failed, { now: later(1), maxAttempts: 1 })).toBeNull();
      expect(await h.jobs.get(failed.id)).toMatchObject({
        state: 'retryable_failed',
        retryAt: null,
        failureClass: 'attempts_exhausted',
      });
    });
    it('due work interleaves customers, excludes full ones and respects model-check deferral', async () => {
      const first = randomUUID();
      const second = randomUUID();
      const a = await enqueue(impactJobInput({ customerId: first }));
      const b = await enqueue(impactJobInput({ customerId: first }));
      const c = await enqueue(impactJobInput({ customerId: second }));
      const selected = await h.jobs.due({
        now: NOW,
        limit: 1000,
        perCustomer: 1,
        excludeCustomerIds: await customersExcept(h.jobs, [first, second]),
      });
      expect(selected.filter((row) => row.customerId === first)).toHaveLength(1);
      expect(selected.filter((row) => row.customerId === second)).toHaveLength(1);
      expect(new Set(selected.map((row) => row.id)).has(c.id)).toBe(true);
      const held = await running(a, { maxConcurrentPerCustomer: 1 });
      expect(await claim(b, { maxConcurrentPerCustomer: 1 })).toBeNull();
      await h.jobs.settle(
        impactClaimOf(held),
        {
          state: 'waiting_model',
          judgement: impactJobJudgement(held, 'no_model'),
          retryAt: later(100),
        },
        NOW,
      );
      expect(
        (await h.jobs.due({ now: NOW, limit: 1000, perCustomer: 100 })).some(
          (row) => row.id === b.id,
        ),
      ).toBe(true);
    });
    it('one claim operation cannot charge two different jobs', async () => {
      const a = await enqueue();
      const b = await enqueue();
      const attemptId = randomUUID();
      const results = await Promise.all([claim(a, { attemptId }), claim(b, { attemptId })]);
      expect(results.filter(Boolean)).toHaveLength(1);
      expect(
        (await h.jobs.budgetUsed(a.customerId, NOW)) + (await h.jobs.budgetUsed(b.customerId, NOW)),
      ).toBe(1);
    });
    it('a governance-map revision creates a new source token and obsoletes old work', async () => {
      const input = impactJobInput();
      const first = await running(await enqueue(input));
      const codeMapVersion = 'changed-map';
      const next = await enqueue({
        ...input,
        codeMapVersion,
        sourceVersion: impactSourceVersion(input.sourceIdentity, codeMapVersion),
      });
      expect(next.sourceVersion).not.toBe(first.sourceVersion);
      expect(
        await h.jobs.settle(
          impactClaimOf(first),
          { state: 'ready', judgement: impactJobJudgement(first) },
          NOW,
        ),
      ).toBe(false);
    });
    it('a lease crossing during the judgement write rolls the provisional record back', async () => {
      const job = await running(await enqueue());
      h.advanceOnSave(later(1001));
      expect(
        await h.jobs.settle(
          impactClaimOf(job),
          { state: 'ready', judgement: impactJobJudgement(job) },
          NOW,
        ),
      ).toBe(false);
      expect(await h.store.judgementsOf([job.changeRequestId])).toEqual([]);
      expect(await h.jobs.get(job.id)).toMatchObject({ state: 'running' });
      expect(await h.jobs.attemptsOf(job.id)).toMatchObject([{ state: 'running', paid: true }]);
    });
    it('a UTC day crossing during legacy quota seeding does not reserve the wrong day', async () => {
      const job = await enqueue();
      const before = later(43_199_999);
      const after = later(43_200_001);
      h.setClock(before);
      h.advanceOnLegacyRead(after);
      expect(await claim(job, { now: before, maxPerDay: 1 })).toBeNull();
      expect(await h.jobs.budgetUsed(job.customerId, before)).toBe(0);
      expect(await h.jobs.budgetUsed(job.customerId, after)).toBe(0);
      expect(await h.jobs.attemptsOf(job.id)).toEqual([]);
    });
    it('a rejected publication rolls back a no-model refund and its record', async () => {
      const job = await running(await enqueue());
      await expect(
        h.transaction(async (tx) => {
          expect(
            await h.jobs.settle(
              impactClaimOf(job),
              {
                state: 'waiting_model',
                judgement: impactJobJudgement(job, 'no_model'),
                retryAt: later(100),
              },
              NOW,
              tx,
            ),
          ).toBe(true);
          throw new Error('source moved');
        }),
      ).rejects.toThrow('source moved');
      expect(await h.jobs.budgetUsed(job.customerId, NOW)).toBe(1);
      expect(await h.jobs.attemptsOf(job.id)).toMatchObject([{ paid: true, state: 'running' }]);
      expect(await h.store.judgementsOf([job.changeRequestId])).toEqual([]);
    });
    it('an explicitly reactivated source gets a fresh retry window while receipts and quota remain', async () => {
      const input = impactJobInput();
      const first = await running(await enqueue(input));
      await h.jobs.settle(
        impactClaimOf(first),
        {
          state: 'retryable_failed',
          judgement: impactJobJudgement(first, 'failed'),
          retryAt: later(1),
          failureClass: 'failed',
          reason: 'Failed.',
        },
        NOW,
      );
      h.setClock(later(1));
      const second = await running(first, { now: later(1) });
      await h.jobs.settle(
        impactClaimOf(second),
        { state: 'ready', judgement: impactJobJudgement(second) },
        later(1),
      );
      const sourceIdentity = { ...input.sourceIdentity, sourceVersion: 'temporary edit' };
      const other = await running(
        await enqueue({
          ...input,
          sourceIdentity,
          sourceVersion: impactSourceVersion(sourceIdentity, input.codeMapVersion),
        }),
        { now: later(1) },
      );
      await h.jobs.settle(
        impactClaimOf(other),
        { state: 'ready', judgement: impactJobJudgement(other) },
        later(1),
      );
      const restored = await enqueue(input);
      expect(restored.id).toBe(first.id);
      expect(restored.attempts).toBe(0);
      const renewed = await running(restored, { now: later(1) });
      expect(renewed.attempts).toBe(1);
      expect(renewed.epoch).toBeGreaterThan(second.epoch);
      expect(await h.jobs.attemptsOf(first.id)).toHaveLength(3);
      expect(await h.jobs.budgetUsed(first.customerId, NOW)).toBe(4);
    });
    it('caller-owned dates cannot change a retained retry or judgement timestamp', async () => {
      const job = await running(await enqueue(), { hasModel: false });
      const retryAt = later(100);
      await h.jobs.settle(
        impactClaimOf(job),
        { state: 'waiting_model', judgement: impactJobJudgement(job, 'no_model'), retryAt },
        NOW,
      );
      retryAt.setUTCFullYear(2100);
      expect(await h.jobs.get(job.id)).toMatchObject({ retryAt: later(100) });
      const at = new Date(NOW);
      await h.store.saveJudgement(impactJobJudgement(job, 'failed'), { now: at });
      at.setUTCFullYear(2100);
      expect(await h.store.judgementsOf([job.changeRequestId])).toMatchObject([{ createdAt: NOW }]);
    });
    it('deleting a CR or repository removes jobs and their receipts', async () => {
      const job = await running(await enqueue());
      await h.jobs.removeForChangeRequest(job.changeRequestId);
      expect(await h.jobs.get(job.id)).toBeNull();
      expect(await h.jobs.attemptsOf(job.id)).toEqual([]);
      const other = await running(await enqueue());
      await h.jobs.removeForRepository(other.repositoryId);
      expect(await h.jobs.get(other.id)).toBeNull();
      expect(await h.jobs.attemptsOf(other.id)).toEqual([]);
    });
  });
}
function impactDay(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
}
async function customersExcept(jobs: IImpactJobs, allowed: readonly string[]): Promise<string[]> {
  const due = await jobs.due({ now: NOW, limit: 10_000, perCustomer: 10_000 });
  return [...new Set(due.map((job) => job.customerId))].filter((id) => !allowed.includes(id));
}
