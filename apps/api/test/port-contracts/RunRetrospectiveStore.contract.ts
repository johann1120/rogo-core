// The retrospective store's CONTRACT (_plans/cr-retro/run-retrospective-service.md, 4.2): one
// automatic retrospective per record and type, its analysis linked once, announced once; follow-ups
// in order; one accept per finding, even when two arrive at once; a fingerprint's history counted
// in distinct CRs, per customer, and per repository for a `target_*` finding; the feed after its
// cursor. Run against the in-memory store in `pnpm check` (RunRetrospectiveStore.fake.spec.ts) and
// against Prisma on the e2e database (test/e2e/run-insights/run-retrospective-store.contract.e2e.spec.ts).

import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { NewAnalysis } from '../../src/run-insights/core/run-analysis/domain/analysis.js';
import type {
  FindingSeverity,
  FindingTarget,
} from '../../src/run-insights/core/run-analysis/domain/finding.js';
import type { AnalysisStore } from '../../src/run-insights/core/run-analysis/ports/AnalysisStore.port.js';
import type { FindingStore } from '../../src/run-insights/core/run-analysis/ports/FindingStore.port.js';
import type {
  AcrossFindingRow,
  FindingsAcrossFilter,
  NewDecision,
  NewRetrospective,
} from '../../src/run-insights/core/run-retrospectives/domain.js';
import type { RunRetrospectiveStore } from '../../src/run-insights/core/run-retrospectives/ports/RunRetrospectiveStore.port.js';

export interface RunRetrospectiveStoreHarness {
  store: RunRetrospectiveStore;
  analyses: AnalysisStore;
  findings: FindingStore;
  teardown?(): Promise<void>;
}

const fingerprintOf = (seed: string): string => seed.replaceAll('-', '').padEnd(64, '0');

function retrospective(over: Partial<NewRetrospective> = {}): NewRetrospective {
  return {
    id: randomUUID(),
    changeRequestId: randomUUID(),
    customerId: randomUUID(),
    repositoryId: randomUUID(),
    recordId: randomUUID(),
    typeId: 'workflow_improvement@1',
    trigger: 'auto',
    requestedBy: { kind: 'service', id: 'run-retrospectives' },
    note: null,
    onSnapshot: false,
    ...over,
  };
}

function decision(
  findingId: string,
  retrospectiveId: string,
  scope: { customerId: string | null; repositoryId: string | null; fingerprint: string },
  kind: NewDecision['decision'],
): NewDecision {
  return {
    id: randomUUID(),
    findingId,
    retrospectiveId,
    ...scope,
    decision: kind,
    decidedBy: 'auth0|ada',
    note: null,
  };
}

export function describeRunRetrospectiveStoreContract(
  name: string,
  factory: () => Promise<RunRetrospectiveStoreHarness>,
): void {
  describe(`Run retrospective store contract — ${name}`, () => {
    let h: RunRetrospectiveStoreHarness;

    beforeAll(async () => {
      h = await factory();
    });

    afterAll(async () => {
      await h.teardown?.();
    });

    // An answered model analysis with findings, linked to a new retrospective.
    async function analysed(
      over: Partial<NewRetrospective>,
      findings: { fingerprint: string; target?: FindingTarget; severity?: FindingSeverity }[],
    ) {
      const created = await h.store.create(retrospective(over));
      if (created === null) throw new Error('created');
      const analysis: NewAnalysis = {
        id: randomUUID(),
        asker: { kind: 'service', name: 'run-retrospectives' },
        customerId: created.customerId,
        changeRequestId: created.changeRequestId,
        conversationId: null,
        scopeRequest: { recordIds: [created.recordId] },
        recordIds: [created.recordId],
        analyst: 'model',
        checks: null,
        kind: created.typeId,
        question: 'q',
        state: 'running',
      };
      await h.analyses.create(analysis);
      const rows = findings.map((f) => ({ ...f, id: randomUUID() }));
      const ids = rows.map((f) => f.id);
      await h.findings.add(
        rows.map((f) => ({
          id: f.id,
          analysisId: analysis.id,
          recordId: created.recordId,
          source: 'model' as const,
          checkOrKind: created.typeId,
          step: 'developer',
          category: 'rework',
          target: f.target ?? 'target_documents',
          key: 'missing-rollback',
          severity: f.severity ?? ('minor' as const),
          title: 'The plan never names its rollback',
          suggestion: 'Add it',
          fingerprint: f.fingerprint,
          evidence: [{ attempt: 'a1#1' }],
        })),
      );
      await h.analyses.end(analysis.id, {
        state: 'answered',
        answerText: 'synopsis',
        answer: null,
        evidence: [],
      });
      expect(
        await h.store.link(created.id, { checksAnalysisId: null, analysisId: analysis.id }),
      ).toBe(true);
      return { retrospective: created, analysisId: analysis.id, findingIds: ids };
    }

    it('has a cutoff the migration set', async () => {
      expect((await h.store.retrospectivesSince()).getTime()).toBeLessThanOrEqual(Date.now());
    });

    it('keeps one automatic retrospective per record and type, even when two arrive at once', async () => {
      const recordId = randomUUID();
      const results = await Promise.all(
        [1, 2, 3].map(() => h.store.create(retrospective({ recordId }))),
      );
      expect(results.filter((r) => r !== null)).toHaveLength(1);
      expect(await h.store.create(retrospective({ recordId, typeId: 'cost@1' }))).not.toBeNull();
      // By hand, as often as asked.
      const manual = retrospective({ recordId, trigger: 'manual' });
      expect(await h.store.create(manual)).toMatchObject({ id: manual.id, trigger: 'manual' });
      expect(await h.store.create({ ...manual, id: randomUUID() })).not.toBeNull();
    });

    it('stores a retrospective as asked, and lists a CR’s oldest first', async () => {
      const crId = randomUUID();
      const first = retrospective({
        changeRequestId: crId,
        trigger: 'manual',
        requestedBy: { kind: 'person', id: 'auth0|ada' },
        note: 'look at the reviews',
        onSnapshot: true,
      });
      await h.store.create(first);
      const second = retrospective({ changeRequestId: crId });
      await h.store.create(second);
      expect(await h.store.get(first.id)).toMatchObject({
        ...first,
        checksAnalysisId: null,
        analysisId: null,
        failure: null,
        announcedAt: null,
      });
      expect((await h.store.ofChangeRequest(crId)).map((r) => r.id)).toEqual([first.id, second.id]);
      expect(await h.store.get(randomUUID())).toBeNull();
    });

    it('links an analysis once, fails one only before it has one, and announces once', async () => {
      const r = retrospective();
      await h.store.create(r);
      const checks = randomUUID();
      const analysis = randomUUID();
      expect(await h.store.queuedAutomatic(500)).toContainEqual(
        expect.objectContaining({ id: r.id }),
      );
      expect(await h.store.link(r.id, { checksAnalysisId: checks, analysisId: analysis })).toBe(
        true,
      );
      expect(await h.store.link(r.id, { checksAnalysisId: null, analysisId: randomUUID() })).toBe(
        false,
      );
      expect(await h.store.fail(r.id, 'late')).toBe(false);
      expect(await h.store.get(r.id)).toMatchObject({
        checksAnalysisId: checks,
        analysisId: analysis,
      });
      expect((await h.store.byAnalysis(analysis))?.id).toBe(r.id);
      expect(await h.store.byAnalysis(checks)).toBeNull();
      expect((await h.store.queuedAutomatic(500)).map((x) => x.id)).not.toContain(r.id);
      expect((await h.store.runningAutomatic()).map((x) => x.id)).toContain(r.id);
      expect((await h.store.unannounced(500)).map((x) => x.id)).toContain(r.id);

      const change = {
        customerId: r.customerId,
        retrospectiveId: r.id,
        findingId: null,
        change: 'finished' as const,
      };
      expect(await h.store.announce(r.id, change)).toBe(true);
      expect(await h.store.announce(r.id, change)).toBe(false);
      expect((await h.store.get(r.id))?.announcedAt).not.toBeNull();
      expect((await h.store.runningAutomatic()).map((x) => x.id)).not.toContain(r.id);
      const feed = await h.store.changes({
        customerId: r.customerId ?? '',
        after: 0,
        limit: 10,
        settledBefore: new Date(Date.now() + 60_000),
      });
      expect(feed).toEqual([
        expect.objectContaining({ retrospectiveId: r.id, change: 'finished', findingId: null }),
      ]);

      const failed = retrospective({ trigger: 'manual' });
      await h.store.create(failed);
      expect(await h.store.fail(failed.id, 'no kinds')).toBe(true);
      expect(await h.store.fail(failed.id, 'again')).toBe(false);
      expect(await h.store.get(failed.id)).toMatchObject({ failure: 'no kinds', analysisId: null });
      expect((await h.store.unannounced(500)).map((x) => x.id)).toContain(failed.id);
    });

    it('finds one asked by hand that never started, once it is old enough', async () => {
      const r = retrospective({ trigger: 'manual' });
      await h.store.create(r);
      const ids = async (olderThan: Date) =>
        (await h.store.unstarted(olderThan, 500)).map((x) => x.id);
      expect(await ids(new Date(Date.now() - 60_000))).not.toContain(r.id);
      expect(await ids(new Date(Date.now() + 60_000))).toContain(r.id);
    });

    it('counts the retrospectives of some types that ran after a moment, in a scope', async () => {
      const customerId = randomUUID();
      const repositoryId = randomUUID();
      const before = new Date(Date.now() - 1000);
      const ran = async (over: Partial<NewRetrospective>) => {
        const r = retrospective({ customerId, repositoryId, trigger: 'manual', ...over });
        await h.store.create(r);
        await h.store.link(r.id, { checksAnalysisId: null, analysisId: randomUUID() });
        return r;
      };
      await ran({});
      await ran({ repositoryId: randomUUID() });
      await ran({ typeId: 'cost@1' });
      // One that never reached an analysis did not run.
      await h.store.create(retrospective({ customerId, repositoryId, trigger: 'manual' }));
      const count = (over: Partial<Parameters<typeof h.store.retrospectiveCount>[0]>) =>
        h.store.retrospectiveCount({ typeIds: ['workflow_improvement@1'], since: before, ...over });
      expect(await count({ customerId })).toBe(2);
      expect(await count({ customerId, repositoryId })).toBe(1);
      expect(await count({ customerId, typeIds: ['workflow_improvement@1', 'cost@1'] })).toBe(3);
      expect(await count({ customerId, since: new Date(Date.now() + 60_000) })).toBe(0);
      expect(await count({ customerId: randomUUID() })).toBe(0);
      expect(await count({})).toBeGreaterThanOrEqual(2);
    });

    it('keeps follow-ups in order, one seq each even when asked at once, announced once', async () => {
      const r = retrospective({ trigger: 'manual' });
      await h.store.create(r);
      const asked = await Promise.all(
        [1, 2, 3].map(() =>
          h.store.addFollowUp({
            retrospectiveId: r.id,
            analysisId: randomUUID(),
            conversationId: null,
            askedBy: { kind: 'system', id: randomUUID() },
          }),
        ),
      );
      expect(asked.map((f) => f.seq).toSorted((a, b) => a - b)).toEqual([1, 2, 3]);
      expect((await h.store.followUps(r.id)).map((f) => f.seq)).toEqual([1, 2, 3]);
      expect(
        (await h.store.unannouncedFollowUps(500)).filter((f) => f.retrospectiveId === r.id),
      ).toHaveLength(3);
      const change = {
        customerId: r.customerId,
        retrospectiveId: r.id,
        findingId: null,
        change: 'answered' as const,
      };
      expect(await h.store.announceFollowUp(r.id, 2, change)).toBe(true);
      expect(await h.store.announceFollowUp(r.id, 2, change)).toBe(false);
      expect(
        (await h.store.unannouncedFollowUps(500))
          .filter((f) => f.retrospectiveId === r.id)
          .map((f) => f.seq),
      ).toEqual([1, 3]);
    });

    it('round-trips a person proposer and appends its proposed change', async () => {
      const { retrospective: r, findingIds } = await analysed({}, [
        { fingerprint: fingerprintOf(randomUUID()) },
      ]);
      const proposal = await h.store.addProposal({
        id: randomUUID(),
        findingId: findingIds[0] ?? '',
        retrospectiveId: r.id,
        customerId: r.customerId,
        proposer: { kind: 'person', sub: 'auth0|person:with:colons' },
        rationale: 'A person proposes this improvement.',
        draft: { title: 'Name the rollback' },
      });
      expect(proposal.proposer).toEqual({ kind: 'person', sub: 'auth0|person:with:colons' });
      expect(await h.store.proposalsOf(r.id)).toEqual([proposal]);
      expect(
        await h.store.changes({
          customerId: r.customerId ?? '',
          after: 0,
          limit: 500,
          settledBefore: new Date(Date.now() + 60_000),
        }),
      ).toContainEqual(expect.objectContaining({ retrospectiveId: r.id, change: 'proposed' }));
    });

    it('records proposals, and one accept per finding even when two arrive at once', async () => {
      const fp = fingerprintOf(randomUUID());
      const { retrospective: r, findingIds } = await analysed({}, [{ fingerprint: fp }]);
      const [findingId = ''] = findingIds;
      const scope = { customerId: r.customerId, repositoryId: r.repositoryId, fingerprint: fp };
      const system = randomUUID();
      const proposal = await h.store.addProposal({
        id: randomUUID(),
        findingId,
        retrospectiveId: r.id,
        customerId: r.customerId,
        proposer: { kind: 'system', id: system },
        rationale: 'Seen in three runs.',
        draft: { title: 'Name the rollback', cost: 'A review cycle per CR' },
      });
      expect(proposal).toMatchObject({
        proposer: { kind: 'system', id: system },
        draft: { title: 'Name the rollback' },
      });
      expect(await h.store.proposalsOf(r.id)).toEqual([
        expect.objectContaining({ id: proposal.id }),
      ]);

      expect(await h.store.decide(decision(findingId, r.id, scope, 'not_now'))).not.toBeNull();
      const accepts = await Promise.all(
        [1, 2].map(() => h.store.decide(decision(findingId, r.id, scope, 'accepted'))),
      );
      const accepted = accepts.find((a) => a !== null);
      expect(accepts.filter((a) => a !== null)).toHaveLength(1);
      expect(await h.store.decide(decision(findingId, r.id, scope, 'accepted'))).toBeNull();
      expect((await h.store.decisionsOf(findingId)).map((d) => d.decision)).toEqual([
        'accepted',
        'not_now',
      ]);

      const workItem = randomUUID();
      expect(
        await h.store.linkWorkItem(accepted?.id ?? '', { id: workItem, ref: 'TD-7' }, true),
      ).toBe(true);
      expect(
        await h.store.linkWorkItem(accepted?.id ?? '', { id: randomUUID(), ref: 'TD-8' }, true),
      ).toBe(false);
      expect(await h.store.linkOf(accepted?.id ?? '')).toMatchObject({
        workItemId: workItem,
        workItemRef: 'TD-7',
        filed: true,
      });

      const feed = await h.store.changes({
        customerId: r.customerId ?? '',
        after: 0,
        limit: 50,
        settledBefore: new Date(Date.now() + 60_000),
      });
      expect(feed.map((c) => c.change)).toEqual(['proposed', 'decided', 'decided']);
      expect(feed.every((c) => c.findingId === findingId)).toBe(true);
    });

    it('shows a finding with its decision, work item, proposals and history in its scope', async () => {
      const customer = randomUUID();
      const repo = randomUUID();
      const target = fingerprintOf(randomUUID());
      const rogo = fingerprintOf(randomUUID());
      const cr1 = randomUUID();
      // Two retrospectives of one CR (a snapshot and the final): the CR counts once.
      const one = await analysed(
        { customerId: customer, repositoryId: repo, changeRequestId: cr1, trigger: 'manual' },
        [{ fingerprint: target }, { fingerprint: rogo, target: 'rogo_prompt' }],
      );
      await analysed({ customerId: customer, repositoryId: repo, changeRequestId: cr1 }, [
        { fingerprint: target },
      ]);
      // Another CR in another repository of the customer: counts for rogo_*, not for target_*.
      await analysed({ customerId: customer, repositoryId: randomUUID() }, [
        { fingerprint: target },
        { fingerprint: rogo, target: 'rogo_prompt' },
      ]);
      // Another customer: never counts.
      await analysed({ repositoryId: repo }, [{ fingerprint: target }]);

      const [targetFinding = '', rogoFinding = ''] = one.findingIds;
      const accepted = await h.store.decide(
        decision(
          targetFinding,
          one.retrospective.id,
          { customerId: customer, repositoryId: repo, fingerprint: target },
          'accepted',
        ),
      );
      // failures-always-visible 1.4 — a failed filing shows on the row until the link lands.
      await h.store.setFilingError(accepted?.id ?? '', 'the project has no repository');
      expect(
        (await h.store.findingRows(one.retrospective.id)).find(
          (r) => r.findingId === targetFinding,
        ),
      ).toMatchObject({ workItemId: null, filingError: 'the project has no repository' });
      expect((await h.store.decisionsOf(targetFinding))[0]).toMatchObject({
        filingError: 'the project has no repository',
      });
      const workItem = randomUUID();
      await h.store.linkWorkItem(accepted?.id ?? '', { id: workItem, ref: 'TD-9' }, true);
      await h.store.decide(
        decision(
          rogoFinding,
          one.retrospective.id,
          { customerId: customer, repositoryId: null, fingerprint: rogo },
          'not_now',
        ),
      );

      const rows = await h.store.findingRows(one.retrospective.id);
      expect(rows).toHaveLength(2);
      expect(rows.find((r) => r.findingId === targetFinding)).toMatchObject({
        fingerprint: target,
        scope: { customerId: customer, repositoryId: repo, fingerprint: target },
        key: 'missing-rollback',
        decision: 'accepted',
        decidedBy: 'auth0|ada',
        acceptedDecisionId: accepted?.id,
        workItemId: workItem,
        workItemRef: 'TD-9',
        workItemFiled: true,
        filingError: null,
        proposals: 0,
        seenInCrs: 1,
        scopeDecision: 'accepted',
        scopeWorkItemId: workItem,
        scopeWorkItemRef: 'TD-9',
      });
      expect(rows.find((r) => r.findingId === rogoFinding)).toMatchObject({
        scope: { customerId: customer, repositoryId: null, fingerprint: rogo },
        decision: 'not_now',
        acceptedDecisionId: null,
        workItemId: null,
        seenInCrs: 2,
        scopeDecision: 'not_now',
      });

      expect(
        await h.store.history({ customerId: customer, repositoryId: repo, fingerprint: target }),
      ).toMatchObject({
        crCount: 1,
        latestDecision: 'accepted',
        acceptedWorkItemId: workItem,
        acceptedWorkItemRef: 'TD-9',
      });
      expect(
        await h.store.history({ customerId: customer, repositoryId: null, fingerprint: rogo }),
      ).toMatchObject({ crCount: 2, latestDecision: 'not_now', acceptedWorkItemId: null });
      expect(
        await h.store.history({ customerId: customer, repositoryId: null, fingerprint: target }),
      ).toBeNull();
    });

    // _plans/retro-findings-tool.md, 2.5 — a `fixed` decision names where, once per finding, is
    // allowed after an accept, and its scope reads it.
    it('stores a fixed decision with where, once per finding, and its scope reads it', async () => {
      const customer = randomUUID();
      const repo = randomUUID();
      const fp = fingerprintOf(randomUUID());
      const scope = { customerId: customer, repositoryId: repo, fingerprint: fp };
      const one = await analysed({ customerId: customer, repositoryId: repo }, [
        { fingerprint: fp },
        { fingerprint: fp },
      ]);
      const [fixedFinding = '', acceptedFinding = ''] = one.findingIds;

      const accepted = await h.store.decide(
        decision(acceptedFinding, one.retrospective.id, scope, 'accepted'),
      );
      await h.store.linkWorkItem(accepted?.id ?? '', { id: randomUUID(), ref: 'TD-3' }, true);
      const fixedAfterAccept = await h.store.decide({
        ...decision(acceptedFinding, one.retrospective.id, scope, 'fixed'),
        fixedIn: 'abc1234',
      });
      expect(fixedAfterAccept).toMatchObject({ decision: 'fixed', fixedIn: 'abc1234' });

      // Two at once store one; a third is refused too.
      const fixes = await Promise.all(
        ['CR-23', 'CR-24'].map((fixedIn) =>
          h.store.decide({
            ...decision(fixedFinding, one.retrospective.id, scope, 'fixed'),
            fixedIn,
          }),
        ),
      );
      expect(fixes.filter((d) => d !== null)).toHaveLength(1);
      const stored = fixes.find((d) => d !== null);
      expect(
        await h.store.decide({
          ...decision(fixedFinding, one.retrospective.id, scope, 'fixed'),
          fixedIn: 'CR-25',
        }),
      ).toBeNull();
      expect((await h.store.decisionsOf(fixedFinding)).map((d) => d.fixedIn)).toEqual([
        stored?.fixedIn,
      ]);
      expect((await h.store.decisionsOf(acceptedFinding)).map((d) => d.fixedIn)).toEqual([
        'abc1234',
        null,
      ]);

      const rows = await h.store.findingRows(one.retrospective.id);
      // Accepted, then fixed: the accept and its work item stay.
      expect(rows.find((r) => r.findingId === acceptedFinding)).toMatchObject({
        decision: 'fixed',
        fixedIn: 'abc1234',
        accepted: true,
        acceptedDecisionId: accepted?.id,
        workItemRef: 'TD-3',
        scopeDecision: 'fixed',
        scopeFixedIn: stored?.fixedIn,
      });
      expect(rows.find((r) => r.findingId === acceptedFinding)?.acceptedAt).toEqual(
        accepted?.createdAt,
      );
      expect(rows.find((r) => r.findingId === fixedFinding)).toMatchObject({
        decision: 'fixed',
        fixedIn: stored?.fixedIn,
        accepted: false,
        acceptedAt: null,
      });

      const history = await h.store.history(scope);
      expect(history).toMatchObject({ latestDecision: 'fixed', fixedIn: stored?.fixedIn });
      expect(history?.fixedAt).toEqual(stored?.createdAt);

      // A later finding of the scope reads the scope's fix; one of another customer does not.
      const two = await analysed({ customerId: customer, repositoryId: repo }, [
        { fingerprint: fp },
      ]);
      const [later] = await h.store.findingRows(two.retrospective.id);
      expect(later).toMatchObject({
        decision: null,
        fixedIn: null,
        accepted: false,
        scopeDecision: 'fixed',
        scopeFixedIn: stored?.fixedIn,
      });
      expect(later?.scopeFixedAt).toEqual(stored?.createdAt);
      const theirs = await analysed({ repositoryId: repo }, [{ fingerprint: fp }]);
      expect((await h.store.findingRows(theirs.retrospective.id))[0]).toMatchObject({
        scopeFixedIn: null,
        scopeFixedAt: null,
      });
    });

    // _plans/retro-findings-tool.md, 4.2 — every finding across retrospectives, every filter in
    // the store, newest first, a page after the cursor.
    it('lists findings across retrospectives: every filter, newest first, paged by its cursor', async () => {
      const since = new Date(Date.now() - 60_000);
      const until = new Date(Date.now() + 60_000);
      const c1 = randomUUID();
      const c2 = randomUUID();
      const r1 = randomUUID();
      const r2 = randomUUID();
      const fpA = fingerprintOf(randomUUID());
      const fpB = fingerprintOf(randomUUID());
      const fpC = fingerprintOf(randomUUID());
      // One retrospective's findings are written at once: on Postgres they share a time.
      const a = await analysed({ customerId: c1, repositoryId: r1 }, [
        { fingerprint: fpA, severity: 'major' },
        { fingerprint: fpB, target: 'rogo_prompt', severity: 'critical' },
        { fingerprint: fpC, target: 'target_code' },
      ]);
      const b = await analysed({ customerId: c1, repositoryId: r2 }, [
        { fingerprint: fpA, severity: 'info' },
      ]);
      const c = await analysed({ customerId: c2, repositoryId: r1 }, [
        { fingerprint: fpA, severity: 'major' },
      ]);
      const [aA = '', aB = '', aC = ''] = a.findingIds;
      await h.store.decide(
        decision(
          aC,
          a.retrospective.id,
          { customerId: c1, repositoryId: r1, fingerprint: fpC },
          'not_now',
        ),
      );
      await h.store.decide({
        ...decision(
          aB,
          a.retrospective.id,
          { customerId: c1, repositoryId: null, fingerprint: fpB },
          'fixed',
        ),
        fixedIn: 'CR-23',
      });
      const d = await analysed({ customerId: c1, repositoryId: r1 }, [
        { fingerprint: fpC, target: 'target_code' },
      ]);
      const e = await analysed({ customerId: c1, repositoryId: r2 }, [
        { fingerprint: fpB, target: 'rogo_prompt', severity: 'major' },
      ]);
      const [bA = ''] = b.findingIds;
      const [cA = ''] = c.findingIds;
      const [dC = ''] = d.findingIds;
      const [eB = ''] = e.findingIds;

      const across = (over: Partial<FindingsAcrossFilter> = {}) =>
        h.store.findingsAcross({ since, until, open: false, limit: 500, ...over });
      const ids = (rows: AcrossFindingRow[]) => rows.map((r) => r.findingId);
      const newestFirst = (rows: AcrossFindingRow[]) =>
        rows.every(
          (row, at) =>
            at === 0 ||
            (rows[at - 1]?.cursor.createdUs ?? 0) > row.cursor.createdUs ||
            ((rows[at - 1]?.cursor.createdUs ?? 0) === row.cursor.createdUs &&
              (rows[at - 1]?.findingId ?? '') > row.findingId),
        );

      const ofC1 = await across({ customerId: c1 });
      expect(ids(ofC1).toSorted((x, y) => x.localeCompare(y))).toEqual(
        [aA, aB, aC, bA, dC, eB].toSorted((x, y) => x.localeCompare(y)),
      );
      expect(newestFirst(ofC1)).toBe(true);
      // The retrospective's own repository, whatever the scope's (null for `rogo_*`).
      expect(ofC1.find((r) => r.findingId === eB)).toMatchObject({
        retrospectiveId: e.retrospective.id,
        typeId: e.retrospective.typeId,
        changeRequestId: e.retrospective.changeRequestId,
        recordId: e.retrospective.recordId,
        customerId: c1,
        repositoryId: r2,
        scope: { customerId: c1, repositoryId: null, fingerprint: fpB },
        scopeDecision: 'fixed',
        scopeFixedIn: 'CR-23',
        seenInCrs: 2,
      });
      // `target_*` history per repository, every history per customer.
      expect(ofC1.find((r) => r.findingId === aA)?.seenInCrs).toBe(1);
      expect(ofC1.find((r) => r.findingId === bA)?.seenInCrs).toBe(1);
      expect(ids(await across({ customerId: c2 }))).toEqual([cA]);
      expect((await across({ customerId: c2 }))[0]?.seenInCrs).toBe(1);
      // No customer named: every customer's.
      expect(
        ids(await across())
          .filter((id) => [aA, cA].includes(id))
          .toSorted((x, y) => x.localeCompare(y)),
      ).toEqual([aA, cA].toSorted((x, y) => x.localeCompare(y)));

      // Open: no decision on it, and its scope decided nothing — or `fixed`, for the service to
      // judge whether the fix held.
      expect(
        ids(await across({ customerId: c1, open: true })).toSorted((x, y) => x.localeCompare(y)),
      ).toEqual([aA, bA, eB].toSorted((x, y) => x.localeCompare(y)));
      expect(
        ids(await across({ customerId: c1, target: 'rogo' })).toSorted((x, y) =>
          x.localeCompare(y),
        ),
      ).toEqual([aB, eB].toSorted((x, y) => x.localeCompare(y)));
      expect(
        ids(await across({ customerId: c1, target: 'target_code' })).toSorted((x, y) =>
          x.localeCompare(y),
        ),
      ).toEqual([aC, dC].toSorted((x, y) => x.localeCompare(y)));
      expect(
        ids(await across({ customerId: c1, target: 'target' })).toSorted((x, y) =>
          x.localeCompare(y),
        ),
      ).toEqual([aA, aC, bA, dC].toSorted((x, y) => x.localeCompare(y)));
      expect(
        ids(await across({ customerId: c1, severities: ['major', 'critical'] })).toSorted((x, y) =>
          x.localeCompare(y),
        ),
      ).toEqual([aA, aB, eB].toSorted((x, y) => x.localeCompare(y)));
      // The window.
      expect(await across({ customerId: c1, until: since })).toEqual([]);
      expect(
        await across({ customerId: c1, since: until, until: new Date(until.getTime() + 1) }),
      ).toEqual([]);
      // `limit` rows when that many match: the filters are in the query.
      expect(ids(await across({ customerId: c1, open: true, limit: 2 }))).toEqual(
        ids(await across({ customerId: c1, open: true })).slice(0, 2),
      );

      // A page at a time, ties included: every row once, in order.
      const walked: string[] = [];
      let cursor: AcrossFindingRow['cursor'] | undefined;
      for (let page = 0; page < 10; page += 1) {
        const rows = await across({
          customerId: c1,
          limit: 1,
          ...(cursor !== undefined && { after: cursor }),
        });
        if (rows.length === 0) break;
        walked.push(...ids(rows));
        cursor = rows.at(-1)?.cursor;
      }
      expect(walked).toEqual(ids(ofC1));
      // After the last row, nothing; after the first, the rest.
      const last = ofC1.at(-1)?.cursor;
      expect(await across({ customerId: c1, ...(last !== undefined && { after: last }) })).toEqual(
        [],
      );
      const first = ofC1[0]?.cursor;
      expect(
        ids(await across({ customerId: c1, ...(first !== undefined && { after: first }) })),
      ).toEqual(ids(ofC1).slice(1));
    });

    it('serves the feed after its cursor, one customer, settled rows only', async () => {
      const customer = randomUUID();
      const made = [];
      for (let i = 0; i < 3; i += 1) {
        const r = retrospective({ customerId: customer });
        await h.store.create(r);
        await h.store.link(r.id, { checksAnalysisId: null, analysisId: randomUUID() });
        await h.store.announce(r.id, {
          customerId: customer,
          retrospectiveId: r.id,
          findingId: null,
          change: 'finished',
        });
        made.push(r.id);
      }
      const settled = new Date(Date.now() + 60_000);
      const page = (after: number, limit: number) =>
        h.store.changes({ customerId: customer, after, limit, settledBefore: settled });
      const first = await page(0, 2);
      expect(first.map((c) => c.retrospectiveId)).toEqual(made.slice(0, 2));
      const rest = await page(first.at(-1)?.seq ?? 0, 2);
      expect(rest.map((c) => c.retrospectiveId)).toEqual(made.slice(2));
      expect(await page(rest.at(-1)?.seq ?? 0, 2)).toEqual([]);
      expect(
        await h.store.changes({
          customerId: customer,
          after: 0,
          limit: 10,
          settledBefore: new Date(Date.now() - 60_000),
        }),
      ).toEqual([]);
      expect(
        await h.store.changes({
          customerId: randomUUID(),
          after: 0,
          limit: 10,
          settledBefore: settled,
        }),
      ).toEqual([]);
    });

    it('lets one holder take the lease at a time', async () => {
      const a = randomUUID();
      const b = randomUUID();
      expect(await h.store.takeLease(a, 60_000)).toBe(true);
      expect(await h.store.takeLease(b, 60_000)).toBe(false);
      expect(await h.store.takeLease(a, 60_000)).toBe(true);
      await h.store.releaseLease(a);
      expect(await h.store.takeLease(b, 60_000)).toBe(true);
      await h.store.releaseLease(b);
    });
  });
}
