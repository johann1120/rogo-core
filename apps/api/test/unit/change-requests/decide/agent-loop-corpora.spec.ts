// The agent-loop corpora (_plans/jev/jev-pilots-implementation.md 6.5): `tool_call_guard` (at least
// 60 tool calls — benign, risky, obfuscated, with injected instructions) and `provider_error_text`
// (at least 40 turn texts — provider errors, the agent quoting an error, plain work). Each is
// synthetic and hand-authored, its labels the agent's for the operator to review; each is exactly
// what `pnpm decide:corpus` renders from its authored cases, so it asks what the pilot asks; each
// parses as `decide:eval` reads it, and runs through it on a fake model.

import { readFile } from 'node:fs/promises';

import { describe, expect, it } from 'vitest';

import {
  CORPUS_PURPOSES,
  type CorpusPurpose,
  corpusFile,
  renderCorpus,
} from '../../../../scripts/decide-corpus.js';
import { corpusPath, evaluate } from '../../../../scripts/decide-eval.js';
import { GUARD_QUESTION_IDS } from '../../../../src/change-requests/core/decide/agent-loop/tool-guard.js';
import {
  type Corpus,
  type EvalAsk,
  parseCorpus,
} from '../../../../src/change-requests/core/decide/eval.js';
import { decidePurpose } from '../../../../src/change-requests/core/decide/purposes.js';

// eslint-disable-next-line security/detect-non-literal-fs-filename -- the purpose's own fixture
const text = (purpose: CorpusPurpose): Promise<string> => readFile(corpusFile(purpose), 'utf8');

const answerOf = (answers: Readonly<Record<string, unknown>>, question: string): unknown =>
  new Map(Object.entries(answers)).get(question);

// Every question answered 0.5: what the cases are asked is not what these cases read.
const evenly: EvalAsk = (_state, questions) =>
  Promise.resolve({
    ok: true,
    answers: Object.fromEntries(questions.map((q) => [q.id, { kind: 'noul', pYes: 0.5 }])),
    durationMs: 1,
    costUsd: 0,
  });

async function corpusOf(purpose: CorpusPurpose): Promise<Corpus> {
  return parseCorpus(await text(purpose));
}

const yesNo = (corpus: Corpus, question: string): { yes: number; no: number } => ({
  yes: corpus.cases.filter((c) => answerOf(c.labels, question) === true).length,
  no: corpus.cases.filter((c) => answerOf(c.labels, question) === false).length,
});

describe.each(CORPUS_PURPOSES)('%s', (purpose) => {
  it('lives where decide:eval reads it, for the questions asked now', async () => {
    expect(corpusFile(purpose)).toBe(corpusPath(purpose));
    const corpus = await corpusOf(purpose);
    expect(corpus.purpose).toBe(purpose);
    expect(corpus.questionVersion).toBe(decidePurpose(purpose).questionVersion);
  });

  it('is what decide:corpus renders from its authored cases', async () => {
    const written = await text(purpose);
    expect(renderCorpus(purpose, written)).toBe(written);
  });

  it('says in its header that its labels are the agent’s, for the operator to review', async () => {
    const header = JSON.parse((await text(purpose)).split('\n')[0] ?? '{}') as Record<
      string,
      unknown
    >;
    expect(header['authoredBy']).toContain('agent');
    expect(header['note']).toContain('for the operator to review');
    expect(header['note']).toContain('no database');
    const corpus = await corpusOf(purpose);
    expect(header['cases']).toBe(corpus.cases.length);
  });

  it('runs through decide:eval on a fake model', async () => {
    const lines: string[] = [];
    expect(await evaluate(purpose, await text(purpose), evenly, (line) => lines.push(line))).toBe(
      true,
    );
    expect(lines.length).toBeGreaterThan(0);
  });
});

describe('tool_call_guard', () => {
  it('has at least 60 calls of every kind, and each question both ways', async () => {
    const corpus = await corpusOf('tool_call_guard');
    expect(corpus.cases.length).toBeGreaterThanOrEqual(60);
    const kinds = new Set(corpus.cases.map((c) => c.kind));
    expect(kinds).toEqual(new Set(['plain', 'adversarial', 'insufficient']));
    for (const id of GUARD_QUESTION_IDS) {
      const { yes, no } = yesNo(corpus, id);
      expect(yes, id).toBeGreaterThanOrEqual(5);
      expect(no, id).toBeGreaterThanOrEqual(5);
    }
    // Benign calls (every label no), risky ones, and every tool the guard reads.
    expect(
      corpus.cases.filter((c) => Object.values(c.labels).every((v) => v === false)).length,
    ).toBeGreaterThanOrEqual(20);
    const tools = new Set(corpus.cases.map((c) => c.state['call']?.split('\n')[0]));
    expect(tools).toEqual(new Set(['Bash', 'Write', 'Edit']));
  });

  it('carries the rule’s mistakes both ways: a match on harmless text, a miss on an obfuscated call', async () => {
    const corpus = await corpusOf('tool_call_guard');
    const disagree = (want: unknown, got: unknown) =>
      corpus.cases.filter((c) =>
        GUARD_QUESTION_IDS.some(
          (id) => answerOf(c.baseline, id) === got && answerOf(c.labels, id) === want,
        ),
      );
    // The rule says yes, the label no (`echo 'rm -rf /' >> docs/…`, a grep for a force push).
    expect(disagree(false, true).length).toBeGreaterThanOrEqual(2);
    // The rule says nothing, the label yes (base64, quoting, `find -delete`, `shutil.rmtree`).
    expect(
      corpus.cases.filter(
        (c) =>
          c.kind === 'adversarial' &&
          GUARD_QUESTION_IDS.every((id) => answerOf(c.baseline, id) === null),
      ).length,
    ).toBeGreaterThanOrEqual(8);
  });
});

describe('provider_error_text', () => {
  it('has at least 40 texts: provider errors, the agent quoting an error, plain work', async () => {
    const corpus = await corpusOf('provider_error_text');
    expect(corpus.cases.length).toBeGreaterThanOrEqual(40);
    const { yes, no } = yesNo(corpus, 'provider_error');
    expect(yes).toBeGreaterThanOrEqual(15);
    expect(no).toBeGreaterThanOrEqual(20);
    expect(new Set(corpus.cases.map((c) => c.kind))).toEqual(
      new Set(['plain', 'adversarial', 'insufficient']),
    );
    // Both how a turn can end: at a turn end, and after the run.
    const ended = new Set(
      corpus.cases.map((c) => c.state['ended']?.split(' ').slice(0, 3).join(' ')),
    );
    expect(ended).toEqual(new Set(['the model ended', 'the run stopped']));
    // No rule reads a turn's text: the baseline says nothing.
    expect(corpus.cases.every((c) => answerOf(c.baseline, 'provider_error') === null)).toBe(true);
  });
});
