// The Improvement Suggestion Service (_plans/tech-debt-from-retros/top-improvements-tool.md,
// phase 6): a System refused; two starts at once in one scope start one analysis; a start while one
// runs answers that one; no candidates answers empty with no analysis; a run across customers asks
// with no owner, a pinned one as its customer; a pinned caller reads its own only; the row keeps the
// candidates and no answer; `read` follows the analysis as it moves; the history pages newest first.

import pino from 'pino';
import { beforeEach, describe, expect, it } from 'vitest';

import { ImprovementSuggestionService } from '../../../src/run-insights/core/improvement-suggestions/ImprovementSuggestionService.js';
import { InMemoryImprovementSuggestionStore } from '../../../src/run-insights/core/improvement-suggestions/ports/__fakes__/InMemoryImprovementSuggestionStore.js';
import { CheckRegistry } from '../../../src/run-insights/core/run-analysis/checks/rule-check.js';
import { InMemoryAnalysisStore } from '../../../src/run-insights/core/run-analysis/ports/__fakes__/InMemoryAnalysisStore.js';
import { RunAnalysisService } from '../../../src/run-insights/core/run-analysis/RunAnalysisService.js';
import { InMemoryRunRecordStore } from '../../../src/run-insights/core/run-record/ports/__fakes__/InMemoryRunRecordStore.js';
import type { RetrospectiveCountInput } from '../../../src/run-insights/core/run-retrospectives/domain.js';
import type {
  FindingAcross,
  FindingsAcrossPage,
} from '../../../src/run-insights/core/run-retrospectives/RunRetrospectiveService.js';
import { analysisKinds } from '../../../src/run-insights/infrastructure/analysis-kinds.js';
import { writeFixtureRecord } from '../../_helpers/run-records.js';

const CUSTOMER_A = '00000000-0000-4000-8000-0000000000a1';
const CUSTOMER_B = '00000000-0000-4000-8000-0000000000b1';
const logger = pino({ level: 'silent' });
const OPERATOR = { id: 'auth0|op', system: false, pinnedCustomerId: null };
const byName = (a: string, b: string): number => a.localeCompare(b);
const PINNED_A = { id: 'auth0|ada', system: false, pinnedCustomerId: CUSTOMER_A };

describe('the Improvement Suggestion Service', () => {
  let records: InMemoryRunRecordStore;
  let analyses: InMemoryAnalysisStore;
  let store: InMemoryImprovementSuggestionStore;
  let analysis: RunAnalysisService;
  let rows: FindingAcross[];
  let launched: string[];
  let counted: RetrospectiveCountInput[];
  let service: ImprovementSuggestionService;

  async function finding(customerId: string, over: Partial<FindingAcross> = {}) {
    const { recordId, crId } = await writeFixtureRecord(records, {
      customerId,
      repositoryId: customerId === CUSTOMER_A ? 'repo-a' : 'repo-b',
      attempts: [{ id: 'a1', activityType: 'developer', deploySha: 'aaaaaaa' }],
    });
    const row: FindingAcross = {
      findingId: crypto.randomUUID(),
      retrospectiveId: crypto.randomUUID(),
      recordId,
      fingerprint: 'f'.repeat(64),
      evidencePaths: ['src/a.ts'],
      targetHead: null,
      typeId: 'workflow_improvement@1',
      changeRequestId: crId,
      crNumber: rows.length + 1,
      customerId,
      repositoryId: customerId === CUSTOMER_A ? 'repo-a' : 'repo-b',
      createdAt: `2026-11-1${String(rows.length)}T00:00:00.000Z`,
      rogoShas: ['aaaaaaa'],
      category: 'failed_attempt',
      target: 'rogo_prompt',
      severity: 'major',
      step: 'developer',
      key: 'max-turns',
      title: 'The developer ran out of turns',
      suggestion: null,
      evidenceCount: 1,
      decision: null,
      fixedIn: null,
      scopeDecision: null,
      scopeFixedIn: null,
      scopeFixedAt: null,
      workItemRef: null,
      scopeWorkItemRef: null,
      seenInCrs: 1,
      raisedAfterFix: false,
      ...over,
    };
    rows.push(row);
    return row;
  }

  beforeEach(() => {
    records = new InMemoryRunRecordStore();
    analyses = new InMemoryAnalysisStore();
    store = new InMemoryImprovementSuggestionStore();
    rows = [];
    launched = [];
    counted = [];
    analysis = new RunAnalysisService({
      reader: records,
      catalog: records,
      snapshots: { snapshot: () => Promise.resolve(null) },
      analyses,
      findings: analyses,
      checks: new CheckRegistry(),
      launcher: {
        launch: (id) => {
          launched.push(id);
          return Promise.resolve();
        },
      },
      kinds: analysisKinds(),
      logger,
    });
    service = new ImprovementSuggestionService({
      store,
      retrospectives: {
        findingsAcross: (filter): Promise<FindingsAcrossPage> =>
          Promise.resolve({
            rows: rows.filter(
              (r) => filter.customerId === undefined || r.customerId === filter.customerId,
            ),
            next: null,
            truncated: false,
          }),
        retrospectiveCount: (input) => {
          counted.push(input);
          return Promise.resolve(2);
        },
      },
      analysis,
      rogoRepository: () => Promise.resolve(null),
      logger,
      sleep: () => Promise.resolve(),
    });
  });

  it('refuses a System', async () => {
    await expect(
      service.start({}, { id: 'system:s1', system: true, pinnedCustomerId: null }),
    ).rejects.toMatchObject({ code: 'SYSTEMS_NOT_ALLOWED' });
    expect(store.rows.size).toBe(0);
  });

  it('starts one analysis when two starts arrive at once in one scope', async () => {
    await finding(CUSTOMER_A);
    const [one, two] = await Promise.all([
      service.start({}, OPERATOR),
      service.start({}, OPERATOR),
    ]);
    expect(launched).toHaveLength(1);
    expect(one.suggestion.id).toBe(two.suggestion.id);
    expect([one.created, two.created].filter(Boolean)).toHaveLength(1);
  });

  it('answers the run still going to a second start, and starts anew once it ended', async () => {
    await finding(CUSTOMER_A);
    const first = await service.start({}, OPERATOR);
    const again = await service.start({ n: 5 }, OPERATOR);
    expect(again).toEqual({ created: false, suggestion: first.suggestion });
    expect(launched).toHaveLength(1);
    await analyses.end(first.suggestion.analysisId ?? '', {
      state: 'answered',
      answerText: 'x',
      answer: { top: [], excluded: [] },
      evidence: [],
    });
    const next = await service.start({}, OPERATOR);
    expect(next.created).toBe(true);
    expect(next.suggestion.id).not.toBe(first.suggestion.id);
    // Another scope is not held by this one's run.
    await finding(CUSTOMER_B);
    expect((await service.start({ customerId: CUSTOMER_B }, OPERATOR)).created).toBe(true);
  });

  it('answers empty with no analysis when there is no candidate', async () => {
    const started = await service.start({}, OPERATOR);
    expect(started).toMatchObject({
      created: true,
      suggestion: { analysisId: null, candidates: { given: [], counted: 0 } },
    });
    expect(launched).toEqual([]);
    expect(await service.read(started.suggestion.id, OPERATOR)).toMatchObject({
      state: 'answered',
      top: [],
      excluded: [],
    });
  });

  it('asks with no owner across customers, and as its customer when pinned', async () => {
    await finding(CUSTOMER_A);
    const latest = await finding(CUSTOMER_B);
    const across = await service.start({ n: 2 }, OPERATOR);
    const asked = await analysis.answerOf(across.suggestion.analysisId ?? '');
    expect(asked).toMatchObject({
      kind: 'improvement_suggestions@1',
      customerId: null,
      changeRequestId: null,
      asker: { kind: 'service', name: 'improvement-suggestions' },
      primer: expect.stringContaining('top 2 improvements from these 1 candidates'),
    });
    // One candidate across both customers: its latest record.
    expect(asked?.recordIds).toEqual([latest.recordId]);

    const pinned = await service.start({}, PINNED_A);
    const pinnedAsked = await analysis.answerOf(pinned.suggestion.analysisId ?? '');
    expect(pinnedAsked).toMatchObject({
      customerId: CUSTOMER_A,
      asker: { kind: 'service', customerId: CUSTOMER_A },
    });
    expect(pinned.suggestion.customerId).toBe(CUSTOMER_A);
    // Its runs since last seen are counted in its scope.
    expect(counted.at(-1)).toMatchObject({
      customerId: CUSTOMER_A,
      typeIds: ['workflow_improvement@1'],
    });
  });

  it('keeps a pinned caller to its own customer’s runs', async () => {
    await finding(CUSTOMER_A);
    const across = await service.start({}, OPERATOR);
    await expect(service.read(across.suggestion.id, PINNED_A)).rejects.toMatchObject({
      code: 'OUTSIDE_CUSTOMER',
    });
    await expect(service.start({ customerId: CUSTOMER_B }, PINNED_A)).rejects.toMatchObject({
      code: 'OUTSIDE_CUSTOMER',
    });
    await expect(service.read(undefined, PINNED_A)).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('keeps the candidates in the row and no answer, and reads the answer as the analysis moves', async () => {
    const row = await finding(CUSTOMER_A);
    const started = await service.start({}, OPERATOR);
    const stored = store.rows.get(started.suggestion.id);
    expect(Object.keys(stored ?? {}).toSorted(byName)).toEqual(
      ['analysisId', 'askedBy', 'candidates', 'createdAt', 'customerId', 'id', 'params'].toSorted(
        byName,
      ),
    );
    const [candidate] = stored?.candidates.given ?? [];
    expect(candidate).toMatchObject({
      groupKey: 'rogo:rogo_prompt:max-turns',
      runsSinceLastSeen: 2,
    });

    expect(await service.read(undefined, OPERATOR)).toMatchObject({
      id: started.suggestion.id,
      state: 'queued',
      top: [],
    });
    const analysisId = started.suggestion.analysisId ?? '';
    await analyses.markRunning(analysisId);
    expect((await service.read(started.suggestion.id, OPERATOR)).state).toBe('running');
    await analyses.end(analysisId, {
      state: 'answered',
      answerText: '1. Raise the cap',
      answer: {
        top: [
          {
            rank: 1,
            title: 'Raise the cap',
            why: 'Twice.',
            groupKeys: ['rogo:rogo_prompt:max-turns'],
            suggestedChange: 'Raise it.',
            confidence: 'medium',
          },
        ],
        excluded: [],
      },
      evidence: [],
      usage: { costUsd: 0.5, durationMs: 1000 },
    });
    expect(await service.read(started.suggestion.id, OPERATOR)).toMatchObject({
      state: 'answered',
      costUsd: 0.5,
      top: [
        {
          title: 'Raise the cap',
          findings: [row.findingId],
          crs: [{ id: row.changeRequestId, number: row.crNumber }],
        },
      ],
    });
  });

  it('lists the history newest first, with each run’s state and top titles, page by page', async () => {
    await finding(CUSTOMER_A);
    const first = await service.start({}, OPERATOR);
    await analyses.end(first.suggestion.analysisId ?? '', {
      state: 'answered',
      answerText: 'x',
      answer: { top: [{ title: 'Raise the cap', groupKeys: [] }], excluded: [] },
      evidence: [],
    });
    const second = await service.start({}, OPERATOR);
    const page = await service.history({ limit: 1 }, OPERATOR);
    expect(page.runs).toEqual([
      expect.objectContaining({ id: second.suggestion.id, state: 'queued', topTitles: [] }),
    ]);
    expect(page.next).not.toBeNull();
    const rest = await service.history({ limit: 1, after: page.next ?? '' }, OPERATOR);
    expect(rest.runs).toEqual([
      expect.objectContaining({
        id: first.suggestion.id,
        state: 'answered',
        topTitles: ['Raise the cap'],
      }),
    ]);
    await expect(service.history({ after: 'nope' }, OPERATOR)).rejects.toMatchObject({
      code: 'VALIDATION_FAILED',
    });
    expect((await service.history({}, PINNED_A)).runs).toEqual([]);
  });
});
