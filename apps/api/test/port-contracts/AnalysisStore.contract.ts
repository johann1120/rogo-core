// The analysis and finding stores' CONTRACT (_plans/cr-retro/run-analysis-service.md, 5.1): an
// analysis moves queued → running → ended once, then never changes; findings are append-only and
// found by analysis, record and fingerprint. Run against the in-memory store in `pnpm check`
// (AnalysisStore.fake.spec.ts) and against Prisma on the e2e database
// (test/e2e/run-insights/analysis-store.contract.e2e.spec.ts).

import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { NewAnalysis } from '../../src/run-insights/core/run-analysis/domain/analysis.js';
import {
  type RulesAnswer,
  rulesAnswerOf,
} from '../../src/run-insights/core/run-analysis/domain/rules-answer.js';
import type { AnalysisStore } from '../../src/run-insights/core/run-analysis/ports/AnalysisStore.port.js';
import type {
  FindingStore,
  NewFinding,
} from '../../src/run-insights/core/run-analysis/ports/FindingStore.port.js';

export interface AnalysisStoreHarness {
  analyses: AnalysisStore;
  findings: FindingStore;
  teardown?(): Promise<void>;
}

function asked(over: Partial<NewAnalysis> = {}): NewAnalysis {
  const cr = randomUUID();
  return {
    id: randomUUID(),
    asker: { kind: 'person', sub: 'auth0|ada', customerId: randomUUID() },
    customerId: null,
    changeRequestId: cr,
    conversationId: null,
    scopeRequest: { crIds: [cr], as: 'final' },
    recordIds: [randomUUID()],
    analyst: 'model',
    checks: null,
    kind: 'run_question@1',
    question: 'Why did the review send it back?',
    state: 'queued',
    ...over,
  };
}

function finding(analysisId: string, recordId: string, fingerprint: string): NewFinding {
  return {
    id: randomUUID(),
    analysisId,
    recordId,
    source: 'rule',
    checkOrKind: 'documents.unanswered@1',
    step: 'developer',
    category: 'document_gap',
    target: 'target_documents',
    key: 'rule.systems-default-deny',
    severity: 'major',
    title: 'A blocking document went unanswered',
    suggestion: 'Answer it',
    fingerprint,
    evidence: [{ role: 'attempts/a#1' }],
  };
}

export function describeAnalysisStoreContract(
  name: string,
  factory: () => Promise<AnalysisStoreHarness>,
): void {
  describe(`Analysis store contract — ${name}`, () => {
    let h: AnalysisStoreHarness;

    beforeAll(async () => {
      h = await factory();
    });

    afterAll(async () => {
      await h.teardown?.();
    });

    it('stores an analysis as asked', async () => {
      const analysis = asked();
      const created = await h.analyses.create(analysis);
      expect(created).toMatchObject({
        id: analysis.id,
        asker: analysis.asker,
        scopeRequest: analysis.scopeRequest,
        recordIds: analysis.recordIds,
        analyst: 'model',
        kind: 'run_question@1',
        question: analysis.question,
        state: 'queued',
        answerText: null,
        startedAt: null,
        endedAt: null,
      });
      expect(await h.analyses.get(analysis.id)).toMatchObject({ state: 'queued' });
    });

    it('moves queued → running → answered once, then never again', async () => {
      const analysis = asked();
      await h.analyses.create(analysis);
      expect(await h.analyses.markRunning(analysis.id)).toBe(true);
      expect(await h.analyses.markRunning(analysis.id)).toBe(false);
      expect(
        await h.analyses.end(analysis.id, {
          state: 'answered',
          answerText: 'Because the plan left out the migration.',
          answer: { answer: 'x', citations: [] },
          evidence: [],
          usage: {
            model: 'claude-opus-5-5',
            harness: 'claude_code',
            tokensInput: 10,
            tokensOutput: 5,
            costUsd: 0.25,
            durationMs: 1200,
          },
        }),
      ).toBe(true);
      expect(await h.analyses.end(analysis.id, { state: 'failed', error: 'late' })).toBe(false);
      const ended = await h.analyses.get(analysis.id);
      expect(ended).toMatchObject({
        state: 'answered',
        answerText: 'Because the plan left out the migration.',
        answer: { answer: 'x', citations: [] },
        error: null,
        model: 'claude-opus-5-5',
        harness: 'claude_code',
        tokensInput: 10,
        tokensOutput: 5,
        costUsd: 0.25,
        durationMs: 1200,
      });
      expect(ended?.startedAt).not.toBeNull();
      expect(ended?.endedAt).not.toBeNull();
    });

    // run-audit-service 2.0: a rules answer's rows and record summary come back as written.
    it("keeps a rules answer's outcome rows and record summary as written", async () => {
      const analysis = asked({
        analyst: 'rules',
        kind: null,
        checks: ['audit@1'],
        state: 'running',
      });
      await h.analyses.create(analysis);
      const recordId = randomUUID();
      const answer: RulesAnswer = {
        outcomes: [
          {
            recordId,
            checkId: 'run.numbers@1',
            status: 'pass',
            findings: 0,
            metrics: { attempts: 2 },
            rows: [
              { scope: 'run', key: 'run', metric: 'cost_usd', value: 1.25 },
              { scope: 'step', key: 'developer', metric: 'wall_ms', value: 600_000 },
              { scope: 'model', key: 'gpt-5', metric: 'unpriced', value: null },
              { scope: 'run', key: 'run', metric: 'partial', value: true },
            ],
          },
          {
            recordId,
            checkId: 'documents.unanswered@1',
            status: 'error',
            findings: 0,
            metrics: {},
            error: 'bug',
          },
        ],
        records: [
          {
            recordId,
            changeRequestId: analysis.changeRequestId ?? '',
            crNumber: 12,
            customerId: null,
            repositoryId: randomUUID(),
            kind: 'final',
            crStatus: 'completed',
            asOf: '2026-10-05T08:00:00.000Z',
            sealedAt: '2026-10-05T08:01:00.000Z',
          },
        ],
      };
      await h.analyses.end(analysis.id, {
        state: 'answered',
        answerText: '2 checks',
        answer: { ...answer },
        evidence: null,
      });
      const reloaded = await h.analyses.get(analysis.id);
      expect(reloaded === null ? null : rulesAnswerOf(reloaded)).toEqual(answer);
    });

    it('ends a queued analysis as unavailable', async () => {
      const analysis = asked();
      await h.analyses.create(analysis);
      expect(
        await h.analyses.end(analysis.id, { state: 'unavailable', error: 'no slot free' }),
      ).toBe(true);
      expect(await h.analyses.get(analysis.id)).toMatchObject({
        state: 'unavailable',
        error: 'no slot free',
      });
    });

    it('lists by change request and by the step that asked', async () => {
      const step = randomUUID();
      const a = asked({
        asker: { kind: 'step', activityRecordId: step, customerId: randomUUID() },
      });
      await h.analyses.create(a);
      expect((await h.analyses.list({ askedByActivityId: step })).map((x) => x.id)).toEqual([a.id]);
      expect(
        (await h.analyses.list({ changeRequestId: a.changeRequestId ?? '' })).map((x) => x.id),
      ).toEqual([a.id]);
    });

    it('appends findings and finds them by analysis, record and fingerprint', async () => {
      const analysis = asked({ analyst: 'rules', kind: null, checks: ['audit'], state: 'running' });
      await h.analyses.create(analysis);
      const record = randomUUID();
      const fingerprint = randomUUID().replaceAll('-', '').padEnd(64, '0');
      await h.findings.add([finding(analysis.id, record, fingerprint)]);
      const found = await h.findings.ofAnalysis(analysis.id);
      expect(found).toEqual([
        expect.objectContaining({
          analysisId: analysis.id,
          recordId: record,
          source: 'rule',
          checkOrKind: 'documents.unanswered@1',
          step: 'developer',
          category: 'document_gap',
          target: 'target_documents',
          // Kept (run-retrospective-service 2.1).
          key: 'rule.systems-default-deny',
          severity: 'major',
          suggestion: 'Answer it',
          fingerprint,
          evidence: [{ role: 'attempts/a#1' }],
        }),
      ]);
      expect((await h.findings.ofRecord(record)).map((f) => f.id)).toEqual(found.map((f) => f.id));
      expect(await h.findings.byId(found[0]?.id ?? '')).toEqual(found[0]);
      expect(await h.findings.byId(randomUUID())).toBeNull();
      expect((await h.findings.byFingerprint(fingerprint, 10)).map((f) => f.id)).toEqual(
        found.map((f) => f.id),
      );
    });
  });
}
