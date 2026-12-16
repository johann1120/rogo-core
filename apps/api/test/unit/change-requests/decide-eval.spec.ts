// `pnpm decide:eval`'s parts on fakes (_plans/jev/jev-pilots-implementation.md 3.3): a corpus for
// another question version or purpose refused; a run printed; the model asked through its port
// directly — the state scrubbed, nothing logged — and a call that fails counted, not thrown; its
// arguments and where a purpose's corpus lives. The run against TypeSafe is the operator's.

import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import {
  corpusPath,
  evaluate,
  modelAsk,
  parseDecideEvalArgs,
} from '../../../scripts/decide-eval.js';
import type { EvalAsk } from '../../../src/change-requests/core/decide/eval.js';
import { FakeDecisionModel } from '../../../src/change-requests/core/decide/ports/__fakes__/FakeDecisionModel.js';
import {
  registerDecisionModel,
  resetDecisionModel,
} from '../../../src/change-requests/core/decide/ports/DecisionModel.port.js';
import type { DecisionQuestion } from '../../../src/change-requests/core/decide/types.js';
import { fakeEntry } from '../../../src/shared/core/ports/__fakes__/FakeProviderRegistry.js';

const RESUME: DecisionQuestion = { id: 'resume', kind: 'noul', instructions: 'Would Resume pass?' };

const corpus = (purpose: string, questionVersion: number) =>
  [
    JSON.stringify({ purpose, questionVersion }),
    JSON.stringify({
      id: 'c1',
      kind: 'plain',
      state: { reason: 'push failed' },
      questions: [RESUME],
      labels: { resume: true },
    }),
  ].join('\n');

const ignore = (): void => {
  // The lines are not what this case reads.
};

const yes: EvalAsk = () =>
  Promise.resolve({
    ok: true,
    answers: { resume: { kind: 'noul', pYes: 0.9 } },
    durationMs: 50,
    costUsd: 0,
  });

const JEV = fakeEntry({
  id: 'e-jev',
  providerId: 'typesafe',
  servedName: 'jev-1.13.0',
  label: 'Jev',
  family: 'jev',
  contextWindow: 64_000,
});

afterEach(() => {
  resetDecisionModel();
});

describe('decide:eval', () => {
  it('runs the corpus and prints it; true when every call answered', async () => {
    const lines: string[] = [];
    expect(await evaluate('park_triage', corpus('park_triage', 1), yes, (l) => lines.push(l))).toBe(
      true,
    );
    expect(lines.slice(0, 3)).toEqual([
      'decide:eval park_triage — questions v1, 1 cases × 2 orders = 2 calls, 0 failed',
      '  latency median 50 ms, p90 50 ms, max 50 ms; cost $0.000000',
      '  resume (noul) — 2 of 2 answered, 0 abstained',
    ]);
  });

  it('refuses a corpus for another question version, or another purpose', async () => {
    await expect(evaluate('park_triage', corpus('park_triage', 2), yes, ignore)).rejects.toThrow(
      'the corpus is for questions v2; park_triage asks v1 — relabel it for the questions asked now.',
    );
    await expect(
      evaluate('park_triage', corpus('tool_call_guard', 1), yes, ignore),
    ).rejects.toThrow("the corpus is tool_call_guard's, not park_triage's.");
  });

  it('asks the model through its port, the state scrubbed, a failure counted not thrown', async () => {
    const model = new FakeDecisionModel();
    model.script('typesafe/jev-1.13.0', new Error('ECONNRESET'));
    registerDecisionModel(model);
    const ask = modelAsk(JEV, 1000);
    const token = `ghp_${'a'.repeat(36)}`;
    const failed = await ask({ reason: `push to https://x:${token}@github.com failed` }, [RESUME]);
    expect(failed).toMatchObject({ ok: false, reason: 'ECONNRESET' });
    const answered = await ask({ reason: 'push failed' }, [RESUME]);
    expect(answered).toMatchObject({ ok: true, answers: { resume: { kind: 'noul', pYes: 0.8 } } });
    expect(JSON.stringify(model.requests[0]?.state)).not.toContain(token);
    expect(JSON.stringify(model.requests[0]?.state)).toContain('[REDACTED]');
  });

  it('says a reply that is no answer as its reason', async () => {
    const model = new FakeDecisionModel();
    model.script('typesafe/jev-1.13.0', { ok: false, reason: 'failed', detail: 'answered 429' });
    registerDecisionModel(model);
    expect(await modelAsk(JEV, 1000)({}, [RESUME])).toMatchObject({
      ok: false,
      reason: 'failed: answered 429',
    });
  });

  it('takes a purpose, --model and --corpus; a purpose’s corpus lives beside its tests', () => {
    expect(parseDecideEvalArgs(['--', 'park_triage'])).toEqual({
      purpose: 'park_triage',
      model: null,
      corpus: null,
    });
    expect(
      parseDecideEvalArgs([
        'park_triage',
        '--model',
        'typesafe/jev-1.13.0',
        '--corpus',
        'corpora/c.jsonl',
      ]),
    ).toEqual({ purpose: 'park_triage', model: 'typesafe/jev-1.13.0', corpus: 'corpora/c.jsonl' });
    expect(() => parseDecideEvalArgs(['nope'])).toThrow(/name a purpose/);
    expect(corpusPath('park_triage').split(path.sep).slice(-5)).toEqual([
      'test',
      'fixtures',
      'decide',
      'park_triage',
      'corpus.jsonl',
    ]);
  });
});
