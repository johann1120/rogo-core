// `pnpm decide:try`'s pure parts (_plans/jev/jev-pilots-implementation.md 2.8): its arguments,
// the request it sends, and how it prints an answer and the attempts; its probes
// (_plans/jev/jev-openrouter-and-fallback.md 1.6). The run itself needs the model's route; without
// it the run prints `no_route` and writes no row (checked on the e2e stack).

import { describe, expect, it } from 'vitest';

import {
  chainSource,
  describeAnswers,
  describeAttempts,
  parseDecideTryArgs,
  SAMPLE_QUESTIONS,
  SAMPLE_SCORE,
  SAMPLE_STATE,
  tryPurpose,
  tryRequest,
} from '../../../scripts/decide-try.js';
import type { DecisionRow } from '../../../src/change-requests/core/decide/ports/DecisionLog.port.js';
import { questionProblems } from '../../../src/change-requests/core/decide/types.js';

describe('decide:try', () => {
  it('takes its flags after the separator pnpm forwards, and no positional or unknown flag', () => {
    const none = { model: null, fallbacks: [], stateChars: null, nouls: null, score: false };
    expect(parseDecideTryArgs([])).toEqual(none);
    expect(parseDecideTryArgs(['--', '--model', 'typesafe/jev-1.13.0'])).toEqual({
      ...none,
      model: 'typesafe/jev-1.13.0',
    });
    expect(() => parseDecideTryArgs(['park_triage'])).toThrow(/usage: pnpm decide:try/);
    expect(() => parseDecideTryArgs(['--fast'])).toThrow(/usage: pnpm decide:try/);
  });

  it('prints each answer by its statistic, a Choice ranked', () => {
    expect(
      describeAnswers(
        {
          status: 'answered',
          decisionId: 'd',
          model: 'typesafe/jev-1.13.0',
          modelVersion: 'jev-1.13.0',
          mode: 'advise',
          answers: {
            cause: {
              kind: 'choice',
              choice: 'provider',
              probabilities: {
                environment: 0.1,
                provider: 0.85,
                requirements: 0.02,
                agent: 0.02,
                unknown: 0.01,
              },
              confidence: 0.81,
            },
            resume_alone_passes: { kind: 'noul', pYes: 0.7 },
          },
        },
        SAMPLE_QUESTIONS,
      ),
    ).toEqual([
      '  cause (choice, top_p 0.850, confidence 0.810): provider 0.850 · environment 0.100 · requirements 0.020 · agent 0.020 · unknown 0.010',
      '  resume_alone_passes (noul): p_yes 0.700',
    ]);
    expect(
      describeAnswers(
        { status: 'abstained', decisionId: null, reason: 'no_route', answers: {} },
        SAMPLE_QUESTIONS,
      ),
    ).toEqual([]);
  });

  it('prints every attempt, or that no row was written', () => {
    expect(describeAttempts(null)).toEqual(['  (no row)']);
    const row = {
      attempts: [
        {
          model: 'typesafe/jev-1.13.0',
          modelEntryId: 'e',
          outcome: 'failed',
          durationMs: 120,
          inputTokens: 0,
          outputTokens: 0,
          costUsd: null,
          modelVersion: null,
          detail: 'POST https://api.typesafe.ai/v1/systemone answered 401',
        },
        {
          model: 'backup/jev-1.13.0',
          modelEntryId: 'f',
          outcome: 'ok',
          durationMs: 80,
          inputTokens: 296,
          outputTokens: 0,
          costUsd: 0.000_012_432,
          modelVersion: 'jev-1.13.0',
          detail: null,
        },
      ],
    } as unknown as DecisionRow;
    expect(describeAttempts(row)).toEqual([
      '  1. typesafe/jev-1.13.0 failed 120 ms, 0 tokens, unpriced — POST https://api.typesafe.ai/v1/systemone answered 401',
      '  2. backup/jev-1.13.0 ok 80 ms, 296 tokens, $0.0000124',
    ]);
  });
});

// Phase 0 baseline of _plans/jev/jev-openrouter-and-fallback.md (0.1): today's arguments and the
// request a try sends. 1.6 adds `--fallback`, `--state-chars`, `--nouls` and `--score`; with none
// of them given, these rows still hold.
describe('decide:try, as today (Phase 0 baseline)', () => {
  it('reads --model: unset, `--model x` or `--model=x`, the last of two; no value or a positional refused', () => {
    expect(parseDecideTryArgs([]).model).toBeNull();
    expect(parseDecideTryArgs(['--']).model).toBeNull();
    expect(parseDecideTryArgs(['--model', 'typesafe/jev-1.13.0']).model).toBe(
      'typesafe/jev-1.13.0',
    );
    expect(parseDecideTryArgs(['--', '--model=typesafe/jev-1.13.0']).model).toBe(
      'typesafe/jev-1.13.0',
    );
    expect(parseDecideTryArgs(['--model', 'a/x', '--model', 'b/y']).model).toBe('b/y');
    expect(() => parseDecideTryArgs(['--model'])).toThrow(/usage: pnpm decide:try/);
    expect(() => parseDecideTryArgs(['--', 'typesafe/jev-1.13.0'])).toThrow(
      /usage: pnpm decide:try/,
    );
  });

  it('sends the TLS-drop park and its two questions, on a try subject, scope empty', () => {
    expect(tryRequest('k1')).toEqual({
      state: {
        reason:
          'post-run: push failed: gnutls_handshake() failed: The TLS connection was non-properly terminated.',
        step: 'design_review_l2 (Design review)',
        level: 'change request',
      },
      questions: [
        {
          id: 'cause',
          kind: 'choice',
          instructions: 'What caused this change request to park?',
          options: [
            {
              key: 'provider',
              criterion: 'A model provider or the network failed, not the work.',
            },
            { key: 'environment', criterion: 'The box, the repository or a tool, not the agent.' },
            {
              key: 'requirements',
              criterion: 'The requirements are unclear or contradict each other.',
            },
            { key: 'agent', criterion: "The agent's work fell short." },
          ],
        },
        {
          id: 'resume_alone_passes',
          kind: 'noul',
          instructions: 'Would resuming the step, unchanged, get past this park?',
          criteria: { yes: 'The failure is transient: the same step run again would pass.' },
        },
      ],
      subject: { kind: 'try', key: 'k1' },
      scope: {},
      correlationId: 'decide-try-k1',
    });
  });
});

// The probes (_plans/jev/jev-openrouter-and-fallback.md 1.6): each changes this run alone; with
// none of them, the run and its request are today's (the Phase 0 rows above).
describe('decide:try probes', () => {
  const none = { model: null, fallbacks: [], stateChars: null, nouls: null, score: false };
  const OR_JEV = 'openrouter/typesafe/jev-1.13';
  const MERCURY = 'openrouter/inception/mercury-decide';
  const SOLAR = 'openrouter/upstage/solar-decide-flash';
  // The sample state with an empty `log`: the least `--state-chars` can pad to.
  const MIN_STATE_CHARS = JSON.stringify({ ...SAMPLE_STATE, log: '' }).length;

  it('reads each, alone or together', () => {
    expect(parseDecideTryArgs(['--', '--fallback', MERCURY, '--fallback', SOLAR])).toEqual({
      ...none,
      fallbacks: [MERCURY, SOLAR],
    });
    expect(
      parseDecideTryArgs(['--', '--model', OR_JEV, '--fallback', MERCURY, '--fallback', SOLAR]),
    ).toEqual({ ...none, model: OR_JEV, fallbacks: [MERCURY, SOLAR] });
    expect(parseDecideTryArgs(['--state-chars', '300000'])).toEqual({
      ...none,
      stateChars: 300_000,
    });
    expect(parseDecideTryArgs(['--nouls', '40'])).toEqual({ ...none, nouls: 40 });
    expect(parseDecideTryArgs(['--score'])).toEqual({ ...none, score: true });
    expect(
      parseDecideTryArgs(['--', '--model', MERCURY, '--state-chars=5000', '--nouls=39', '--score']),
    ).toEqual({ model: MERCURY, fallbacks: [], stateChars: 5000, nouls: 39, score: true });
  });

  const refused: [string, string[], RegExp][] = [
    [
      'three fallbacks',
      ['--fallback', 'a/x', '--fallback', 'b/y', '--fallback', 'c/z'],
      /at most 2 --fallback/,
    ],
    ['a fallback twice', ['--fallback', 'a/x', '--fallback', 'a/x'], /'a\/x' is given twice/],
    [
      'a fallback that is the model',
      ['--model', 'a/x', '--fallback', 'a/x'],
      /is the --model itself/,
    ],
    ['a fallback with no value', ['--fallback'], /argument missing/],
    [
      'state chars not a number',
      ['--state-chars', 'big'],
      /--state-chars takes a whole number over 0, not 'big'/,
    ],
    ['state chars of 0', ['--state-chars', '0'], /whole number over 0/],
    ['negative state chars', ['--state-chars=-5'], /whole number over 0/],
    ['fractional state chars', ['--state-chars', '1000.5'], /whole number over 0/],
    [
      'state chars under the sample',
      ['--state-chars', '100'],
      /under the sample state's own \d+ characters/,
    ],
    ['no Nouls', ['--nouls', '0'], /--nouls takes a whole number over 0/],
    ['Nouls not a number', ['--nouls', 'many'], /whole number over 0/],
    [
      'more Nouls than the ledger takes',
      ['--nouls', '41'],
      /--nouls 41 is over the 40 the review comment ledger takes/,
    ],
    [
      '40 Nouls beside a Score',
      ['--nouls', '40', '--score'],
      /over the 39 the review comment ledger takes beside --score/,
    ],
    ['a value on --score', ['--score=yes'], /does not take an argument/],
  ];
  for (const [what, argv, message] of refused) {
    it(`refuses ${what}, with the usage`, () => {
      expect(() => parseDecideTryArgs(argv)).toThrow(message);
      expect(() => parseDecideTryArgs(argv)).toThrow(/usage: pnpm decide:try/);
    });
  }

  it('asks as park triage, and as the review comment ledger for Nouls — its purpose, its use', () => {
    expect(tryPurpose(none)).toBe('park_triage');
    expect(tryPurpose({ ...none, score: true, stateChars: 300_000 })).toBe('park_triage');
    expect(tryPurpose({ ...none, nouls: 1 })).toBe('gate_comment_addressed');
  });

  it('pads the state with a log to exactly the characters asked, the sample kept', () => {
    const state = tryRequest('k', { ...none, stateChars: 300_000 }).state;
    expect(JSON.stringify(state)).toHaveLength(300_000);
    expect(state).toMatchObject(SAMPLE_STATE);
    expect(state['log']).toMatch(/^git push origin: fatal: unable to access the remote/);
    // At the least, the log is empty.
    expect(tryRequest('k', { ...none, stateChars: MIN_STATE_CHARS }).state).toEqual({
      ...SAMPLE_STATE,
      log: '',
    });
  });

  it("asks n Nouls in place of the sample's questions, each id its own", () => {
    const questions = tryRequest('k', { ...none, nouls: 40 }).questions;
    expect(questions).toHaveLength(40);
    expect(new Set(questions.map((q) => q.id)).size).toBe(40);
    expect(questions[0]).toEqual({
      id: 'resume_alone_passes_1',
      kind: 'noul',
      instructions: 'Would resuming the step, unchanged, get past this park?',
      criteria: { yes: 'The failure is transient: the same step run again would pass.' },
    });
    expect(questions.at(-1)?.id).toBe('resume_alone_passes_40');
    expect(questions.every((q) => q.kind === 'noul')).toBe(true);
    expect(questionProblems(questions)).toEqual([]);
  });

  it('adds one Score question with its legend of levels', () => {
    expect(SAMPLE_SCORE).toEqual({
      id: 'clearing_effort',
      kind: 'score',
      instructions: 'How much work would clear this park?',
      levels: [
        'None: resuming the step clears it.',
        'A small fix to the box, the repository or a setting.',
        'A change to the work itself.',
        'A person must rethink the change request.',
      ],
    });
    expect(tryRequest('k', { ...none, score: true }).questions).toEqual([
      ...SAMPLE_QUESTIONS,
      SAMPLE_SCORE,
    ]);
    const withNouls = tryRequest('k', { ...none, nouls: 39, score: true }).questions;
    expect(withNouls).toHaveLength(40);
    expect(withNouls.at(-1)).toEqual(SAMPLE_SCORE);
    expect(questionProblems(withNouls)).toEqual([]);
  });

  it("with none of them, today's request", () => {
    expect(tryRequest('k', parseDecideTryArgs([]))).toEqual(tryRequest('k'));
    expect(tryRequest('k', parseDecideTryArgs(['--model', OR_JEV]))).toEqual(tryRequest('k'));
  });

  it('says where the chain came from: the use, --model, --fallback', () => {
    expect(chainSource('decide.park_triage', null, [])).toBe('use decide.park_triage');
    expect(chainSource('decide.park_triage', OR_JEV, [])).toBe('--model');
    expect(chainSource('decide.park_triage', null, [MERCURY])).toBe(
      'use decide.park_triage, --fallback',
    );
    expect(chainSource('decide.park_triage', OR_JEV, [MERCURY, SOLAR])).toBe('--model, --fallback');
  });
});
