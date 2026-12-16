// `pnpm decide:label` driven by scripted answers (_plans/jev/jev-pilots-implementation.md 3.2,
// 3.5) — never a person in a gate: the rows no person labelled, newest first and never
// `decide:try`'s; each question shown with the model's answer; a label per answer typed, written
// as `person`; a skip, a retry after a typo, a stop; and its arguments.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  type LabelIO,
  labelSession,
  parseDecideLabelArgs,
  readAnswer,
} from '../../../scripts/decide-label.js';
import { FakeDecisionLog } from '../../../src/change-requests/core/decide/ports/__fakes__/FakeDecisionLog.js';
import {
  registerDecisionLog,
  resetDecisionLog,
} from '../../../src/change-requests/core/decide/ports/DecisionLog.port.js';
import type { DecisionQuestion } from '../../../src/change-requests/core/decide/types.js';

const CAUSE: DecisionQuestion = {
  id: 'cause',
  kind: 'choice',
  instructions: 'What caused it?',
  options: [
    { key: 'provider', criterion: 'The provider.' },
    { key: 'environment', criterion: 'The box.' },
    { key: 'unknown', criterion: 'Cannot tell.' },
  ],
};
const RESUME: DecisionQuestion = { id: 'resume', kind: 'noul', instructions: 'Would Resume pass?' };
const SEVERITY: DecisionQuestion = {
  id: 'severity',
  kind: 'score',
  instructions: 'How bad?',
  levels: ['none', 'a step', 'the run'],
};

// The operator, scripted: each `ask` takes the next answer; null when they run out.
function scripted(answers: (string | null)[]): LabelIO & { out: string[]; asked: string[] } {
  const queue = [...answers];
  const out: string[] = [];
  const asked: string[] = [];
  return {
    out,
    asked,
    print: (line) => {
      out.push(line);
    },
    ask: (prompt) => {
      asked.push(prompt);
      return Promise.resolve(queue.length === 0 ? null : (queue.shift() ?? null));
    },
  };
}

async function answered(
  log: FakeDecisionLog,
  id: string,
  minute: number,
  subjectKind = 'park',
): Promise<void> {
  await log.claim({
    id,
    purpose: 'park_triage',
    questionVersion: 1,
    mode: 'advise',
    subject: { kind: subjectKind, key: id },
    clientId: null,
    customerId: null,
    repositoryId: null,
    changeRequestId: null,
    correlationId: null,
    questions: [CAUSE, RESUME, SEVERITY],
    stateSummary: `reason: push failed (${id})`,
    state: id === 'd2' ? '{"reason":"push failed","step":"design_review"}' : null,
    createdAt: new Date(Date.UTC(2026, 9, 8, 10, minute)),
  });
  await log.complete(id, {
    outcome: 'ok',
    model: 'typesafe/jev-1.13.0',
    provider: 'typesafe',
    modelEntryId: 'e',
    modelVersion: 'jev-1.13.0',
    attempts: [],
    answers: {
      cause: {
        kind: 'choice',
        choice: 'provider',
        probabilities: { provider: 0.8, environment: 0.15, unknown: 0.05 },
        confidence: 0.7,
      },
      resume: { kind: 'noul', pYes: 0.72 },
      severity: {
        kind: 'score',
        score: 0.4,
        probabilities: [0.6, 0.4, 0],
        legend: ['none', 'a step', 'the run'],
        confidence: 0.3,
      },
    },
    tokensInput: 1,
    durationMs: 1,
    costUsd: 0,
    completedAt: new Date(),
  });
}

describe('decide:label', () => {
  let log: FakeDecisionLog;

  beforeEach(async () => {
    log = new FakeDecisionLog();
    registerDecisionLog(log);
    await answered(log, 'd1', 1);
    await answered(log, 'd2', 2);
    await answered(log, 'try-1', 3, 'try');
  });
  afterEach(() => {
    resetDecisionLog();
  });

  const labels = () =>
    [...log.labels.values()].map((l) => [
      l.decisionId,
      l.questionId,
      l.source,
      l.value,
      l.labelledBy,
    ]);

  it('shows each row and its answers, newest first, never a decide:try row, and writes person labels', async () => {
    // d2: cause by number, resume y, severity 1; d1: environment, typo then n, skip severity.
    const io = scripted(['1', 'y', '1', 'environment', 'maybe', 'n', '']);
    const result = await labelSession({ purpose: 'park_triage', limit: 20, by: 'cli:ada' }, io);
    expect(result).toEqual({ rows: 2, labelled: 5, skipped: 1, stopped: false });
    expect(labels()).toEqual([
      ['d2', 'cause', 'person', 'provider', 'cli:ada'],
      ['d2', 'resume', 'person', true, 'cli:ada'],
      ['d2', 'severity', 'person', 1, 'cli:ada'],
      ['d1', 'cause', 'person', 'environment', 'cli:ada'],
      ['d1', 'resume', 'person', false, 'cli:ada'],
    ]);
    expect(io.out[0]).toBe(
      'decide:label park_triage — 2 rows no person has labelled; labels by cli:ada',
    );
    // Its summary, its whole state when captured, and the model's answer under each question.
    expect(io.out).toContain('  reason: push failed (d2)');
    expect(io.out).toContain('    {"reason":"push failed","step":"design_review"}');
    expect(io.out).toContain('      1. provider 0.800 — The provider.  ← model');
    expect(io.out).toContain('      model: P(yes) 0.720');
    expect(io.out).toContain('      1. 0.400 — a step');
    expect(io.out).toContain('    not a label: y or n');
    expect(io.out.at(-1)).toBe('done — 5 labelled, 1 skipped');
    expect(io.out.join('\n')).not.toContain('try-1');
  });

  it('stops on q, keeping what was labelled', async () => {
    const io = scripted(['unknown', 'q']);
    const result = await labelSession({ purpose: 'park_triage', limit: 20, by: 'cli:ada' }, io);
    expect(result).toEqual({ rows: 2, labelled: 1, skipped: 0, stopped: true });
    expect(labels()).toEqual([['d2', 'cause', 'person', 'unknown', 'cli:ada']]);
    expect(io.out.at(-1)).toBe('stopped — 1 labelled, 0 skipped');
  });

  it('stops when the input ends', async () => {
    const result = await labelSession(
      { purpose: 'park_triage', limit: 20, by: 'cli:ada' },
      scripted([]),
    );
    expect(result).toMatchObject({ labelled: 0, stopped: true });
  });

  it('skips a question after three answers that are no label', async () => {
    const io = scripted(['x', 'y?', '9', 'q']);
    await labelSession({ purpose: 'park_triage', limit: 1, by: 'cli:ada' }, io);
    expect(io.asked.slice(0, 4)).toEqual([
      '    label cause (Enter skips, q stops): ',
      '    label cause (Enter skips, q stops): ',
      '    label cause (Enter skips, q stops): ',
      '    label resume (Enter skips, q stops): ',
    ]);
    expect(labels()).toEqual([]);
  });

  it('offers a row no more once a person labelled it, and --n bounds the rows', async () => {
    await labelSession(
      { purpose: 'park_triage', limit: 1, by: 'cli:ada' },
      scripted(['provider', '', '']),
    );
    const io = scripted(['q']);
    const result = await labelSession({ purpose: 'park_triage', limit: 20, by: 'cli:ada' }, io);
    expect(result.rows).toBe(1);
    expect(io.out.join('\n')).toContain('(d1)');
  });
});

describe('reading an answer', () => {
  it('reads keys or numbers, yes and no, levels, skip and stop', () => {
    expect(readAnswer(CAUSE, 'environment')).toEqual({ kind: 'value', value: 'environment' });
    expect(readAnswer(CAUSE, ' 3 ')).toEqual({ kind: 'value', value: 'unknown' });
    expect(readAnswer(CAUSE, '4')).toMatchObject({ kind: 'invalid' });
    expect(readAnswer(RESUME, 'yes')).toEqual({ kind: 'value', value: true });
    expect(readAnswer(RESUME, 'false')).toEqual({ kind: 'value', value: false });
    expect(readAnswer(SEVERITY, '2')).toEqual({ kind: 'value', value: 2 });
    expect(readAnswer(SEVERITY, '3')).toEqual({ kind: 'invalid', why: 'a level from 0 to 2' });
    expect(readAnswer(RESUME, 's')).toEqual({ kind: 'skip' });
    expect(readAnswer(RESUME, 'quit')).toEqual({ kind: 'quit' });
    expect(readAnswer(RESUME, null)).toEqual({ kind: 'quit' });
  });

  it('takes a purpose, --n and --by', () => {
    expect(parseDecideLabelArgs(['--', 'tool_call_guard'])).toEqual({
      purpose: 'tool_call_guard',
      limit: 20,
      by: null,
    });
    expect(parseDecideLabelArgs(['park_triage', '--n', '5', '--by', 'auth0|ada'])).toEqual({
      purpose: 'park_triage',
      limit: 5,
      by: 'auth0|ada',
    });
    expect(() => parseDecideLabelArgs([])).toThrow(/name a purpose/);
    expect(() => parseDecideLabelArgs(['park_triage', '--n', '0'])).toThrow(
      /--n is a whole number/,
    );
  });
});
