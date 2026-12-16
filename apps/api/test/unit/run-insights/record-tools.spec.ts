// The record tools (_plans/cr-retro/run-analysis-service.md, 6.3): what each tool reads, the
// read budget, and the customer line — a person's question never reads another customer's run
// (operator decision, 2026-10-04); a service's may.

import { beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import type {
  SessionToolContext,
  SessionToolDefinition,
} from '../../../src/agent-execution/core/ports/session-tools.js';
import type { Asker } from '../../../src/run-insights/core/run-analysis/domain/asker.js';
import {
  buildRecordTools,
  RECORD_TOOL_IDS,
} from '../../../src/run-insights/core/run-analysis/model/record-tools.js';
import { InMemoryAnalysisStore } from '../../../src/run-insights/core/run-analysis/ports/__fakes__/InMemoryAnalysisStore.js';
import { InMemoryRunRecordStore } from '../../../src/run-insights/core/run-record/ports/__fakes__/InMemoryRunRecordStore.js';
import { writeFixtureRecord } from '../../_helpers/run-records.js';

const MINE = '00000000-0000-4000-8000-0000000000a1';
const THEIRS = '00000000-0000-4000-8000-0000000000a2';
const ctx = {} as SessionToolContext;

async function call(
  t: Map<string, SessionToolDefinition>,
  name: string,
  input: Record<string, unknown> = {},
) {
  const found = t.get(name);
  if (found === undefined) throw new Error(`no tool ${name}`);
  return found.handler(input, ctx);
}

// A rule finding on a record, from an analysis (run-audit-service 3.3).
function ruleFinding(id: string, analysisId: string, recordId: string) {
  return {
    id,
    analysisId,
    recordId,
    source: 'rule' as const,
    checkOrKind: 'documents.missing@1',
    step: 'developer',
    category: 'documents',
    target: 'target_documents' as const,
    key: 'rule.a',
    severity: 'major' as const,
    title: `from ${analysisId}`,
    fingerprint: 'fp-rule',
    evidence: [],
  };
}

describe('the record tools', () => {
  let records: InMemoryRunRecordStore;
  let findings: InMemoryAnalysisStore;
  let mine: string;
  let mineCr: string;
  let theirs: string;
  const diffs: unknown[] = [];

  beforeEach(async () => {
    records = new InMemoryRunRecordStore();
    findings = new InMemoryAnalysisStore();
    diffs.length = 0;
    ({ recordId: mine, crId: mineCr } = await writeFixtureRecord(records, {
      customerId: MINE,
      repositoryId: 'repo-1',
      base: 'b0',
      attempts: [
        {
          id: 'a1',
          activityType: 'solution_architect',
          headAtStart: 'b0',
          deliveredSha: 'd1',
          transcript:
            '{"type":"user","text":"design it"}\n{"type":"assistant","text":"submitted the design"}\n',
        },
        {
          id: 'a2',
          activityType: 'developer',
          status: 'failed',
          headAtStart: 'd1',
          deliveredSha: null,
          extra: { errorMessage: 'max turns' },
        },
      ],
      events: [{ eventType: 'cr.workflow.completed' }, { eventType: 'cr.phase.started' }],
    }));
    ({ recordId: theirs } = await writeFixtureRecord(records, {
      customerId: THEIRS,
      attempts: [{ id: 'b1', activityType: 'developer' }],
    }));
  });

  function tools(
    asker: Asker,
    budget = 400_000,
    responseLimit?: { serializedResultChars: number },
  ): Map<string, SessionToolDefinition> {
    const built = buildRecordTools(
      {
        reader: records,
        catalog: records,
        findings,
        analyses: findings,
        checkouts: {
          diff: (_repo, range) => {
            diffs.push(range);
            return Promise.resolve('+changed');
          },
        },
      },
      {
        asker,
        recordIds: [mine],
        readBudget: budget,
        ...(responseLimit !== undefined && { responseLimit }),
      },
    );
    return new Map(built.map((t) => [t.name, t]));
  }

  const person: Asker = { kind: 'person', sub: 'p', customerId: MINE };

  it('offers every tool, and none writes', () => {
    expect([...tools(person).keys()]).toEqual([...RECORD_TOOL_IDS]);
  });

  // model-step-tools 1.2: an answer over the run's result ceiling is paged, never cut.
  it('pages an answer larger than one result; the pages joined are its JSON', async () => {
    const whole = await call(tools(person), 'run_timeline');
    const ceiling = Math.max(400, Math.floor(JSON.stringify(whole).length / 3));
    const t = tools(person, 400_000, { serializedResultChars: ceiling });
    const texts: string[] = [];
    let page: string | undefined;
    do {
      const served = (await call(t, 'run_timeline', page === undefined ? {} : { page })) as {
        paged: true;
        text: string;
        next: string | null;
      };
      expect(served.paged).toBe(true);
      expect(JSON.stringify(served).length).toBeLessThanOrEqual(ceiling);
      texts.push(served.text);
      page = served.next ?? undefined;
    } while (page !== undefined);
    expect(texts.length).toBeGreaterThan(1);
    expect(JSON.parse(texts.join(''))).toEqual(whole);
  });

  // model-step-tools 1.3: filters are enums, and an empty match lists the values present.
  it('takes its filters as enums, and answers an empty match with the values present', async () => {
    const t = tools(person);
    const shape = (name: string) => z.object(t.get(name)?.inputSchema ?? {});
    expect(shape('run_search').safeParse({ query: 'ab', kinds: ['attempts'] }).success).toBe(false);
    expect(shape('run_search').safeParse({ query: 'ab', kinds: ['attempt'] }).success).toBe(true);
    expect(shape('run_events').safeParse({ types: ['cr.nonsense'] }).success).toBe(false);
    expect(shape('runs_find').safeParse({ status: 'finished' }).success).toBe(false);

    expect(await call(t, 'run_events', { types: ['cr.blocked'] })).toEqual({
      events: [],
      typesPresent: ['cr.phase.started', 'cr.workflow.completed'],
    });
    expect(await call(t, 'run_events', { types: ['cr.phase.started'] })).toHaveLength(1);
    expect(
      await call(t, 'run_search', { query: 'no such text anywhere', kinds: ['events'] }),
    ).toMatchObject({ matches: [], kindsPresent: expect.arrayContaining(['events', 'attempt']) });
    expect(await call(t, 'runs_find', { status: 'cancelled' })).toMatchObject({
      runs: [],
      statusesPresent: ['completed'],
    });
    expect(await call(t, 'runs_step_history', { activityType: 'nobody_ran_this' })).toMatchObject({
      runs: [],
      activityTypesPresent: expect.arrayContaining(['developer', 'solution_architect']),
    });
  });

  it('summarises the run and lists its attempts in order', async () => {
    const t = tools(person);
    expect(await call(t, 'run_overview')).toMatchObject({
      recordId: mine,
      changeRequest: { number: 12, title: 'Add a probe', status: 'completed' },
      totals: { attempts: 2, failed: 1, tokensInput: 200, tokensOutput: 40, costUsd: 1 },
    });
    expect(await call(t, 'run_timeline')).toMatchObject([
      {
        attempt: 'a1#1',
        activityType: 'solution_architect',
        trigger: 'first',
        status: 'success',
        model: 'claude-opus-5-5',
      },
      { attempt: 'a2#1', activityType: 'developer', status: 'failed', error: 'max turns' },
    ]);
    expect(await call(t, 'run_attempt', { attemptId: 'a2' })).toMatchObject({
      key: 'a2#1',
      status: 'failed',
    });
  });

  it('pages a transcript and searches the record', async () => {
    const t = tools(person);
    expect(await call(t, 'run_transcript', { sessionId: 's-a1', from: 1, limit: 1 })).toMatchObject(
      {
        total: 2,
        lines: [{ text: '{"type":"assistant","text":"submitted the design"}' }],
      },
    );
    const found = (await call(t, 'run_search', { query: 'submitted' })) as {
      matches: { role: string }[];
    };
    expect(found.matches.map((m) => m.role)).toContain('transcripts/a1#1/s-a1/t.jsonl');
    expect(await call(t, 'run_events', { types: ['cr.workflow.completed'] })).toEqual([
      { eventType: 'cr.workflow.completed' },
    ]);
  });

  it('diffs only commits the record names', async () => {
    const t = tools(person);
    expect(await call(t, 'run_diff', { toSha: 'd1', fromSha: 'b0' })).toMatchObject({
      diff: '+changed',
    });
    expect(diffs).toEqual([{ toSha: 'd1', fromSha: 'b0' }]);
    expect(await call(t, 'run_diff', { toSha: 'not-mine' })).toMatchObject({
      error: expect.stringContaining('not a commit'),
    });
  });

  it("keeps a person inside their customer: no other customer's run is found or read", async () => {
    const t = tools(person);
    const found = (await call(t, 'runs_find')) as { recordId: string }[];
    expect(found.map((r) => r.recordId)).toEqual([mine]);
    await expect(call(t, 'run_overview', { recordId: theirs })).rejects.toThrow(
      /outside the customer/,
    );
    const history = (await call(t, 'runs_step_history', { activityType: 'developer' })) as {
      recordId: string;
    }[];
    expect(history.map((h) => h.recordId)).toEqual([mine]);
  });

  it('lets a service cross customers', async () => {
    const t = tools({ kind: 'service', name: 'retrospectives' });
    const found = (await call(t, 'runs_find', { activityType: 'developer' })) as {
      recordId: string;
    }[];
    expect(found.map((r) => r.recordId).toSorted((a, b) => a.localeCompare(b))).toEqual(
      [mine, theirs].toSorted((a, b) => a.localeCompare(b)),
    );
    expect(await call(t, 'run_overview', { recordId: theirs })).toMatchObject({ recordId: theirs });
  });

  // run-retrospective-service 2.2: the retrospective service asks for the CR's customer.
  it('keeps a service that carries a customer inside it', async () => {
    const t = tools({ kind: 'service', name: 'run-retrospectives', customerId: MINE });
    const found = (await call(t, 'runs_find', { activityType: 'developer' })) as {
      recordId: string;
    }[];
    expect(found.map((r) => r.recordId)).toEqual([mine]);
    const history = (await call(t, 'runs_step_history', { activityType: 'developer' })) as {
      recordId: string;
    }[];
    expect(history.map((h) => h.recordId)).toEqual([mine]);
    await expect(call(t, 'run_search', { recordId: theirs, query: 'x' })).rejects.toThrow(
      /outside the customer/,
    );
  });

  // run-retrospective-service 2.1: the key and the fingerprint, so a model can repeat a finding.
  it('shows a finding with its key and fingerprint', async () => {
    await findings.add([
      {
        id: 'f1',
        analysisId: 'an-1',
        recordId: mine,
        source: 'model',
        checkOrKind: 'workflow_improvement@1',
        step: 'developer',
        category: 'rework',
        target: 'target_documents',
        key: 'missing-rollback',
        severity: 'minor',
        title: 'The plan never names its rollback',
        fingerprint: 'fp-1',
        evidence: [{ attempt: 'a2#1' }],
      },
    ]);
    expect(await call(tools(person), 'run_findings')).toEqual({
      findings: [
        expect.objectContaining({ key: 'missing-rollback', fingerprint: 'fp-1', inOtherRuns: 0 }),
      ],
      total: 1,
      nextOffset: null,
    });
  });

  // run-audit-service 3.3: the audit, each retrospective and a rebuild run the same set over one
  // record; the tools show the rule findings of its latest audit only, and every model finding.
  it("shows the latest audit's rule findings only", async () => {
    const analysisOf = async (id: string, checks: string[], at: number) => {
      await findings.create({
        id,
        asker: { kind: 'service', name: 'run-audit' },
        customerId: MINE,
        changeRequestId: mineCr,
        conversationId: null,
        scopeRequest: { recordIds: [mine] },
        recordIds: [mine],
        analyst: 'rules',
        checks,
        kind: null,
        question: null,
        state: 'running',
      });
      await findings.end(id, { state: 'answered', answerText: null, answer: {}, evidence: null });
      const stored = findings.analyses.get(id);
      if (stored !== undefined) findings.analyses.set(id, { ...stored, createdAt: new Date(at) });
    };
    await analysisOf('an-audit-2-old', ['audit@2'], 1000);
    await analysisOf('an-audit-2', ['audit@2'], 2000);
    await analysisOf('an-audit-1', ['audit@1'], 3000);
    await analysisOf('an-adhoc', ['documents.missing@1'], 4000);
    await findings.add([
      ruleFinding('r-old', 'an-audit-2-old', mine),
      ruleFinding('r-latest', 'an-audit-2', mine),
      ruleFinding('r-v1', 'an-audit-1', mine),
      ruleFinding('r-adhoc', 'an-adhoc', mine),
      {
        ...ruleFinding('m1', 'an-model', mine),
        source: 'model',
        checkOrKind: 'workflow_improvement@1',
        title: 'a model finding',
        fingerprint: 'fp-model',
      },
    ]);
    const { findings: shown } = (await call(tools(person), 'run_findings')) as {
      findings: { title: string }[];
    };
    expect(shown.map((f) => f.title).toSorted((a, b) => a.localeCompare(b))).toEqual([
      'a model finding',
      'from an-audit-2',
    ]);
    const overview = (await call(tools(person), 'run_overview')) as {
      findings: { title: string }[];
    };
    expect(overview.findings.map((f) => f.title).toSorted((a, b) => a.localeCompare(b))).toEqual([
      'a model finding',
      'from an-audit-2',
    ]);
  });

  it('stops reading once the budget is spent', async () => {
    const t = tools(person, 300);
    await call(t, 'run_overview');
    expect(await call(t, 'run_timeline')).toEqual({
      error: 'The read budget of this analysis is spent. Answer from what you have read.',
    });
  });
});
