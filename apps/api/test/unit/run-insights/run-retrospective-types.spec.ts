// The retrospective types (_plans/cr-retro/run-retrospective-service.md, Phase 3): each type's
// kind joins the one kinds factory, is answered by the Null agent through the engine with findings
// that keep their key, refuses a payload that breaks a limit or cites what is not there, and gives
// the same fingerprint for the same finding in another run.

import pino from 'pino';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { FeatureHeadlessRuns } from '../../../src/change-requests/core/ports/FeatureHeadlessRuns.port.js';
import { createNullHost } from '../../../src/change-requests/core/structured-contract/index.js';
import { CheckRegistry } from '../../../src/run-insights/core/run-analysis/checks/rule-check.js';
import { findingFingerprint } from '../../../src/run-insights/core/run-analysis/domain/finding.js';
import {
  type AnalysisGateContext,
  analysisContractOf,
} from '../../../src/run-insights/core/run-analysis/kinds/contract.js';
import { NO_CODE } from '../../../src/run-insights/core/run-analysis/kinds/kind.js';
import { ModelAnalyst } from '../../../src/run-insights/core/run-analysis/model/model-analyst.js';
import {
  registerRunAnalysisReads,
  resetRunAnalysisReads,
} from '../../../src/run-insights/core/run-analysis/model/reads.js';
import { InMemoryAnalysisStore } from '../../../src/run-insights/core/run-analysis/ports/__fakes__/InMemoryAnalysisStore.js';
import type { RunCheckouts } from '../../../src/run-insights/core/run-analysis/ports/RunCheckouts.port.js';
import { RunAnalysisService } from '../../../src/run-insights/core/run-analysis/RunAnalysisService.js';
import { CURRENT_AUDIT_SET } from '../../../src/run-insights/core/run-audit/check-sets.js';
import { InMemoryRunRecordStore } from '../../../src/run-insights/core/run-record/ports/__fakes__/InMemoryRunRecordStore.js';
import {
  findingDraftsOf,
  type RetrospectivePayload,
} from '../../../src/run-insights/core/run-retrospectives/payload.js';
import { COST } from '../../../src/run-insights/core/run-retrospectives/types/cost.js';
import { defaultRetrospectiveTypes } from '../../../src/run-insights/core/run-retrospectives/types/index.js';
import type { RunRetrospectiveType } from '../../../src/run-insights/core/run-retrospectives/types/type.js';
import { WORKFLOW_IMPROVEMENT } from '../../../src/run-insights/core/run-retrospectives/types/workflow-improvement.js';
import { analysisKinds } from '../../../src/run-insights/infrastructure/analysis-kinds.js';
import { writeFixtureRecord } from '../../_helpers/run-records.js';
import { specRunTools } from '../../_helpers/run-tools.js';

const CUSTOMER = '00000000-0000-4000-8000-0000000000a1';
const logger = pino({ level: 'silent' });
const noop = (): undefined => undefined;

const noCheckouts: RunCheckouts = {
  prepare: (analysisId) => Promise.resolve({ root: `/tmp/run-analysis/${analysisId}`, dirs: [] }),
  release: () => Promise.resolve(),
  lookOnlyCopy: () => ({
    open: () => Promise.reject(new Error('no copy here')),
    changes: () => Promise.reject(new Error('no copy here')),
    remove: () => Promise.resolve(),
  }),
  files: () => Promise.resolve(new Set(['src/a.ts'])),
  diff: () => Promise.resolve(''),
  sweep: () => Promise.resolve([]),
};

const types = defaultRetrospectiveTypes().all();

function gateContext(): AnalysisGateContext {
  return {
    question: 'q',
    defaultRecordId: 'rec-1',
    records: new Map([
      [
        'rec-1',
        {
          repositoryId: 'repo-1',
          roles: new Set(['cr', 'attempts/a1#1']),
          attempts: new Set(['a1#1', 'a1']),
          sessions: new Set(['s-a1']),
          commits: new Set(['d1']),
          files: new Map([['d1', new Set(['src/a.ts'])]]),
        },
      ],
    ]),
  };
}

function valid(type: RunRetrospectiveType): RetrospectivePayload {
  const [category = ''] = type.categories;
  return {
    synopsis: 'The developer step was sent back twice for the same missing rollback.',
    findings: [
      {
        category,
        target: 'target_documents',
        severity: 'minor',
        step: 'developer',
        key: 'missing-rollback',
        title: 'The plan never names its rollback',
        suggestion: 'Add a rollback section to the plan template.',
        evidence: [
          { kind: 'record', attempt: 'a1#1' },
          { kind: 'code', commit: 'd1', path: 'src/a.ts' },
        ],
      },
    ],
  };
}

describe('the retrospective types', () => {
  it('registers workflow_improvement@1 and cost@1, each asking its own kind', () => {
    expect(types.map((t) => t.id)).toEqual([WORKFLOW_IMPROVEMENT, COST]);
    const kinds = analysisKinds();
    for (const type of types) {
      expect(type.kind.id).toBe(type.id);
      expect(kinds.has(type.id)).toBe(true);
      expect(type.runs).toEqual({ completed: 'auto', failed: 'offered', cancelled: 'offered' });
    }
    // Workflow retrospectives keep develop's review-cycle evidence under audit@11;
    // CR-17's numbers upgrade became current independently under audit@12, and each design's size
    // under audit@13 (design-levels-adoption 10.1); waiver counts are current under audit@14.
    expect(types.find((t) => t.id === WORKFLOW_IMPROVEMENT)?.checks).toBe('audit@11');
    expect(CURRENT_AUDIT_SET).toBe('audit@14');
    expect(types.find((t) => t.id === COST)?.checks).toEqual([
      'run.numbers@1',
      'cost.unpriced@1',
      'subscriptions.failovers@1',
      'submits.rejected@1',
    ]);
    expect(types.find((t) => t.id === COST)?.kind.code).toEqual(NO_CODE);
  });

  describe.each(types.map((t) => [t.id, t] as const))('%s', (_id, type) => {
    const contract = analysisContractOf(type.kind);
    const accepts = (payload: unknown): string | null => {
      const parsed = contract.schema.safeParse(payload);
      if (!parsed.success) return parsed.error.issues.map((i) => i.path.join('.')).join(', ');
      return contract.gate(parsed.data, gateContext());
    };

    it('accepts a valid payload and its own null payload', () => {
      expect(accepts(valid(type))).toBeNull();
      expect(accepts(contract.nullPayload('minimal', gateContext()))).toBeNull();
    });

    it('refuses a finding citing what is not in the record', () => {
      const payload = valid(type);
      const [finding] = payload.findings;
      if (finding === undefined) throw new Error('one finding');
      finding.evidence = [{ kind: 'record', attempt: 'nope#1' }];
      expect(accepts(payload)).toBe('citations[0]: no attempt "nope#1" in the record');
    });

    it('refuses a 21st finding, an over-long synopsis, a code fence and no evidence', () => {
      const [one] = valid(type).findings;
      if (one === undefined) throw new Error('one finding');
      expect(
        accepts({ ...valid(type), findings: Array.from({ length: 21 }, () => one) }),
      ).toContain('findings');
      expect(accepts({ ...valid(type), synopsis: 'x'.repeat(1501) })).toBe('synopsis');
      expect(accepts({ ...valid(type), synopsis: 'see ```ts\nx\n```' })).toBe('synopsis');
      expect(accepts({ ...valid(type), findings: [{ ...one, evidence: [] }] })).toBe(
        'findings.0.evidence',
      );
      expect(accepts({ ...valid(type), findings: [{ ...one, category: 'not-one' }] })).toBe(
        'findings.0.category',
      );
    });

    it('gives the synopsis as the text, and every finding’s evidence as the citations', () => {
      const answer = type.kind.answerOf(valid(type));
      expect(answer.text).toBe(valid(type).synopsis);
      expect(answer.citations).toHaveLength(2);
    });
  });

  it('the same step, category, target and key give the same fingerprint; another key another', () => {
    const [type] = types;
    if (type === undefined) throw new Error('a type');
    const [a] = findingDraftsOf(valid(type));
    if (a === undefined) throw new Error('a finding');
    const reworded = { ...a, title: 'Rollback missing again', severity: 'major' as const };
    expect(findingFingerprint(type.id, reworded)).toBe(findingFingerprint(type.id, a));
    expect(findingFingerprint(type.id, { ...a, key: 'missing-migration' })).not.toBe(
      findingFingerprint(type.id, a),
    );
    // Recurrence is per type: the same finding under another type is another history.
    expect(findingFingerprint(COST, a)).not.toBe(findingFingerprint(WORKFLOW_IMPROVEMENT, a));
  });
});

describe('a retrospective answered by the Null agent', () => {
  let records: InMemoryRunRecordStore;
  let analyses: InMemoryAnalysisStore;
  let recordId: string;
  let crId: string;
  const runs: FeatureHeadlessRuns = {
    open: () =>
      Promise.resolve({
        host: createNullHost('minimal'),
        usage: () => null,
        finish: () => Promise.resolve(),
      }),
  };

  beforeEach(async () => {
    records = new InMemoryRunRecordStore();
    analyses = new InMemoryAnalysisStore();
    ({ recordId, crId } = await writeFixtureRecord(records, {
      customerId: CUSTOMER,
      repositoryId: 'repo-1',
      base: 'b0',
      attempts: [{ id: 'a1', activityType: 'developer', headAtStart: 'b0', deliveredSha: 'd1' }],
    }));
    registerRunAnalysisReads({
      reader: records,
      catalog: records,
      findings: analyses,
      analyses,
      checkouts: noCheckouts,
      files: (repositoryId, sha) => noCheckouts.files(repositoryId, sha),
    });
  });

  afterEach(() => {
    resetRunAnalysisReads();
  });

  it.each(
    types.map((t) => [t.id] as const),
  )('%s: answered, its finding stored with its key', async (typeId) => {
    const service = new RunAnalysisService({
      reader: records,
      catalog: records,
      snapshots: { snapshot: () => Promise.resolve(null) },
      analyses,
      findings: analyses,
      checks: new CheckRegistry(),
      launcher: { launch: () => Promise.resolve() },
      kinds: analysisKinds(),
      logger,
    });
    const asked = await service.ask(
      { crIds: [crId], as: 'final' },
      'What can be improved?',
      { kind: 'service', name: 'run-retrospectives', customerId: CUSTOMER },
      { kind: typeId, primer: 'The checks found nothing.' },
    );
    const analyst = new ModelAnalyst({
      analyses,
      findings: analyses,
      reads: {
        reader: records,
        catalog: records,
        findings: analyses,
        analyses: analyses,
        checkouts: noCheckouts,
        files: (repositoryId, sha) => noCheckouts.files(repositoryId, sha),
      },
      checkouts: noCheckouts,
      kinds: analysisKinds(),
      featureRuns: () => runs,
      agentFor: () => Promise.resolve('agent-null'),
      engine: () => ({
        ...specRunTools(),
        persister: {} as never,
        comments: {} as never,
        audit: { emit: noop },
      }),
      rogoSource: null,
      logger,
    });
    expect(await analyst.run(asked.id)).toBe('answered');
    expect(await service.answerOf(asked.id)).toMatchObject({
      state: 'answered',
      kind: typeId,
      customerId: CUSTOMER,
      answerText: expect.stringContaining('Null analyst'),
    });
    const [finding] = await service.findingsOf(asked.id);
    expect(finding).toMatchObject({
      recordId,
      source: 'model',
      checkOrKind: typeId,
      key: 'null-analyst',
      step: 'null',
      evidence: [{ attempt: 'a1#1' }],
    });
  });
});
