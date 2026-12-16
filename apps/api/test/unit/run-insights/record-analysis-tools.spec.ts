// Run analysis's typed facts (_plans/model-step-tools/model-step-tools.md, 10.5): `run_costs_by`
// groups the record's money, tokens and time as the run audit reads them, with the discarded work
// said; `run_rework` lists what ran again, was refused or replaced, with its cost; `run_parts`
// lists what a citation may name; `run_findings` pages, filters by check and leaves the evidence
// out unless asked; `check_answer` is the submit's dry run — schema, then citations — saving
// nothing; and the analyst's prompt names only the tools its run is handed.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type {
  SessionToolContext,
  SessionToolDefinition,
} from '../../../src/agent-execution/core/ports/session-tools.js';
import { analysisContractOf } from '../../../src/run-insights/core/run-analysis/kinds/contract.js';
import { NO_CODE } from '../../../src/run-insights/core/run-analysis/kinds/kind.js';
import { runQuestionKind } from '../../../src/run-insights/core/run-analysis/kinds/run-question.js';
import { toolsLine } from '../../../src/run-insights/core/run-analysis/model/model-analyst.js';
import {
  registerRunAnalysisReads,
  resetRunAnalysisReads,
} from '../../../src/run-insights/core/run-analysis/model/reads.js';
import { buildRecordTools } from '../../../src/run-insights/core/run-analysis/model/record-tools.js';
import { InMemoryAnalysisStore } from '../../../src/run-insights/core/run-analysis/ports/__fakes__/InMemoryAnalysisStore.js';
import { InMemoryRunRecordStore } from '../../../src/run-insights/core/run-record/ports/__fakes__/InMemoryRunRecordStore.js';
import { writeFixtureRecord } from '../../_helpers/run-records.js';

const CUSTOMER = '00000000-0000-4000-8000-0000000000a1';
const ctx = {} as SessionToolContext;
const person = { kind: 'person' as const, sub: 'auth0|ada', customerId: CUSTOMER };

const checkouts = {
  diff: () => Promise.resolve(''),
};

async function call(
  tools: Map<string, SessionToolDefinition>,
  name: string,
  input: Record<string, unknown> = {},
): Promise<unknown> {
  const found = tools.get(name);
  if (found === undefined) throw new Error(`no tool ${name}`);
  return found.handler(input, ctx);
}

describe('the run analysis facts (10.5)', () => {
  let records: InMemoryRunRecordStore;
  let findings: InMemoryAnalysisStore;
  let recordId: string;

  beforeEach(async () => {
    records = new InMemoryRunRecordStore();
    findings = new InMemoryAnalysisStore();
    ({ recordId } = await writeFixtureRecord(records, {
      customerId: CUSTOMER,
      repositoryId: 'repo-1',
      base: 'b0',
      attempts: [
        { id: 'a1', activityType: 'solution_architect', headAtStart: 'b0', deliveredSha: 'd1' },
        // The same step twice: the first is replaced by the second.
        {
          id: 'a2',
          activityType: 'developer',
          status: 'failed',
          headAtStart: 'd1',
          extra: {
            errorMessage: 'max turns',
            submitRejections: [{ code: 'schema', reason: 'steps: Required' }],
          },
        },
        {
          id: 'a3',
          activityType: 'developer',
          headAtStart: 'd1',
          deliveredSha: 'd2',
          extra: { trigger: { trigger: 'resume', cycle: 1 } },
        },
      ],
    }));
    registerRunAnalysisReads({
      reader: records,
      catalog: records,
      findings,
      analyses: findings,
      checkouts,
      files: () => Promise.resolve(new Set(['src/a.ts'])),
    });
  });

  afterEach(() => {
    resetRunAnalysisReads();
  });

  function tools(): Map<string, SessionToolDefinition> {
    const built = buildRecordTools(
      { reader: records, catalog: records, findings, analyses: findings, checkouts },
      { asker: person, recordIds: [recordId], readBudget: 400_000 },
    );
    return new Map(built.map((tool) => [tool.name, tool]));
  }

  it('run_costs_by: by step, most costly first, the replaced attempt counted as discarded', async () => {
    const answer = (await call(tools(), 'run_costs_by', { by: 'step' })) as {
      rows: { key: string; attempts: number; costUsd: number; discarded: { attempts: number } }[];
      totals: { attempts: number; sessions: number; costUsd: number; tokensIn: number };
    };
    expect(answer.rows.map((row) => [row.key, row.attempts, row.costUsd])).toEqual([
      ['developer', 2, 1],
      ['solution_architect', 1, 0.5],
    ]);
    expect(answer.rows[0]?.discarded.attempts).toBe(1);
    expect(answer.totals).toMatchObject({ attempts: 3, sessions: 3, costUsd: 1.5, tokensIn: 300 });
    const byTrigger = (await call(tools(), 'run_costs_by', { by: 'trigger' })) as {
      rows: { key: string }[];
    };
    expect(byTrigger.rows.map((row) => row.key).toSorted((a, b) => a.localeCompare(b))).toEqual([
      'first',
      'resume',
    ]);
  });

  it('run_rework: the retry, the refused submit and the replaced attempt, each with its cost', async () => {
    const answer = (await call(tools(), 'run_rework')) as {
      items: { kind: string; attempt: string | null; costUsd: number | null; detail: string }[];
      counts: Record<string, number>;
    };
    expect(answer.counts).toEqual({ retry: 1, gate_refusal: 1, discarded: 1 });
    expect(answer.items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: 'gate_refusal',
          attempt: 'a2#1',
          detail: 'steps: Required',
        }),
        expect.objectContaining({ kind: 'discarded', attempt: 'a2#1', costUsd: 0.5 }),
        expect.objectContaining({ kind: 'retry', attempt: 'a3#1' }),
      ]),
    );
  });

  it('run_parts: the roles, attempts, sessions and commits a citation may name', async () => {
    const parts = (await call(tools(), 'run_parts')) as {
      roles: string[];
      attempts: string[];
      sessions: string[];
      commits: string[];
    };
    expect(parts.roles).toEqual(expect.arrayContaining(['cr', 'events', 'attempts/a1#1']));
    expect(parts.attempts).toEqual(['a1#1', 'a2#1', 'a3#1']);
    expect(parts.sessions).toEqual(['s-a1', 's-a2', 's-a3']);
    expect(parts.commits).toEqual(expect.arrayContaining(['b0', 'd1', 'd2']));
  });

  it('run_findings: a page at a time, by check, the evidence only when asked', async () => {
    await findings.add(
      ['f1', 'f2', 'f3'].map((id, i) => ({
        id,
        analysisId: 'an-1',
        recordId,
        source: 'model' as const,
        checkOrKind: 'workflow_improvement@1',
        category: 'rework',
        target: 'target_documents' as const,
        severity: 'minor' as const,
        title: `finding ${String(i)}`,
        fingerprint: `fp-${id}`,
        evidence: [{ attempt: 'a2#1' }],
      })),
    );
    const first = (await call(tools(), 'run_findings', { limit: 2 })) as {
      findings: Record<string, unknown>[];
      total: number;
      nextOffset: number | null;
    };
    expect(first.total).toBe(3);
    expect(first.nextOffset).toBe(2);
    expect(first.findings).toHaveLength(2);
    expect(first.findings[0]).not.toHaveProperty('evidence');
    const rest = (await call(tools(), 'run_findings', { offset: 2, evidence: true })) as {
      findings: Record<string, unknown>[];
      nextOffset: number | null;
    };
    expect(rest.nextOffset).toBeNull();
    expect(rest.findings[0]).toHaveProperty('evidence', [{ attempt: 'a2#1' }]);
    expect(await call(tools(), 'run_findings', { check: 'cost@1' })).toEqual({
      findings: [],
      total: 0,
      nextOffset: null,
      checksPresent: ['workflow_improvement@1'],
    });
  });

  it('check_answer: the schema first, then each citation that would be refused; nothing saved', async () => {
    const contract = analysisContractOf(runQuestionKind);
    const merged: unknown[] = [];
    const config = contract.buildTools({
      owner: { kind: 'feature', feature: 'run-analysis', id: 'an', customerId: CUSTOMER },
      workspace: { cwd: '/tmp', readOnlyDirs: [] },
      mergeDraft: (patch) => {
        merged.push(patch);
        return Promise.resolve();
      },
      priorOutputs: {},
      stepParameters: { analysisId: 'an', asker: person, recordIds: [recordId], question: 'q' },
    });
    const byName = new Map(config.sessionTools.tools.map((tool) => [tool.name, tool]));
    expect([...byName.keys()]).toEqual(expect.arrayContaining(['check_answer', 'submit_analysis']));
    const check = byName.get('check_answer');
    if (check === undefined) throw new Error('no check_answer');

    const shapeless = (await check.handler({ answer: '' }, ctx)) as {
      ok: boolean;
      schema: { path: string }[];
    };
    expect(shapeless.ok).toBe(false);
    expect(shapeless.schema.map((problem) => problem.path)).toEqual(
      expect.arrayContaining(['answer', 'citations', 'confidence']),
    );

    const cited = (await check.handler(
      {
        answer: 'The developer ran out of turns.',
        confidence: 'high',
        citations: [
          { kind: 'record', attempt: 'a2#1' },
          { kind: 'record', role: 'overview' },
        ],
      },
      ctx,
    )) as { ok: boolean; citations: { code: string; reason: string }[] };
    expect(cited.ok).toBe(false);
    expect(cited.citations).toEqual([
      { code: 'record_part_unknown', reason: 'citations[1]: no part "overview" in the record' },
    ]);
    expect(merged).toEqual([]);
  });

  it('the analyst names only the tools its run has: no code reads for a kind that reads none', () => {
    expect(toolsLine(runQuestionKind)).toContain('and the code with Read, Grep and Glob');
    expect(toolsLine(runQuestionKind)).toContain('run_costs_by');
    const recordOnly = toolsLine({ ...runQuestionKind, code: NO_CODE });
    expect(recordOnly).not.toMatch(/Read|Grep|Glob/);
    expect(recordOnly).toContain('this question reads no code');
  });
});
