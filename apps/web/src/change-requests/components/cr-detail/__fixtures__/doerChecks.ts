// A doer's run that went through every check before it delivered (in-session-doer-validation
// 11.4, 11.5): two refused submits (a gate refusal naming an obligation, then a schema one), a
// ready-for-review turn answered with one change, and two judge rounds — round 1 called
// `#1` contradicts (fixed in the work, supported in round 2) and `#2` unsupported (the doer
// replied and kept its answer). Shared by the timeline's and the ledger's specs.

import type { ObligationLedger } from '@rogo/api-schemas';

import { record } from '../../../../shared/lib/__fixtures__/snapshot';
import type { ActivityRecordRow } from '../../../lib/snapshotTypes';

export const CHECKS_DIGEST = 'c0ffee00c0ffee00';

export const CHECKS_LEDGER: ObligationLedger = {
  digest: CHECKS_DIGEST,
  obligations: [
    {
      id: 'check.harness-change#1',
      documentId: 'check.harness-change',
      n: 1,
      text: 'The launch profile names every per-run file.',
      level: 'must',
      evidence: 'quote_line',
      digest: '11111111',
    },
    {
      id: 'check.harness-change#2',
      documentId: 'check.harness-change',
      n: 2,
      text: 'A harness state lives under $DATA_DIR/harness/<id>/.',
      level: 'must',
      evidence: 'quote_line',
      digest: '22222222',
    },
    {
      id: 'std.naming#1',
      documentId: 'std.naming',
      n: 1,
      text: 'Files are kebab-case.',
      level: 'explain',
      evidence: 'cite_file',
      digest: '33333333',
    },
  ],
};

export const REPLY = 'stateDir() is join(DATA_DIR, "harness", id) — line 30 shows the call.';
export const CONTRADICTS_SENTENCE = 'The quoted line lists no settings file.';
export const UNSUPPORTED_SENTENCE = 'Nothing quoted shows stateDir() resolving under $DATA_DIR.';
export const LAST_REJECTION = 'documentConformance.0.items.1.locator: at most 500 characters.';

// As the gate stamps them: per item `verified`, the doer's reply to the judge on `#2`.
export const CHECKED_ANSWERS = [
  {
    documentId: 'check.harness-change',
    status: 'holds',
    items: [
      {
        n: 1,
        status: 'holds',
        locator: 'harnesses/dsh/launch-profile.ts:12 — files: [settingsFile]',
        verified: 'checked',
      },
      {
        n: 2,
        status: 'holds',
        locator: 'harnesses/dsh/launch-profile.ts:30 — stateDir()',
        judgeReply: REPLY,
        verified: 'not_checked',
      },
    ],
  },
  {
    documentId: 'std.naming',
    status: 'holds',
    items: [
      { n: 1, status: 'holds', locator: 'harnesses/dsh/launch-profile.ts', verified: 'checked' },
    ],
  },
];

const READY_TURN = {
  issuedAt: '2026-10-16T10:00:00Z',
  questions: [
    { ref: 'check.harness-change#1', obligationId: 'check.harness-change#1', level: 'must' },
    { ref: 'weakest-1' },
  ],
};

export const VALIDATION_RECORD = {
  version: 1,
  activityRecordId: 'rec-design',
  judge: {
    rounds: [
      {
        round: 1,
        startedAt: '2026-10-16T10:01:00Z',
        finishedAt: '2026-10-16T10:01:30Z',
        calls: 1,
        asked: [],
        exchange: 'sent',
      },
      {
        round: 2,
        startedAt: '2026-10-16T10:02:00Z',
        finishedAt: '2026-10-16T10:02:20Z',
        calls: 1,
        asked: [],
      },
    ],
    results: [
      {
        round: 1,
        obligationId: 'check.harness-change#1',
        documentId: 'check.harness-change',
        level: 'must',
        locator: 'harnesses/dsh/launch-profile.ts:12 — files: []',
        workDigest: 'digest-1a',
        result: 'contradicts',
        call: 'contradicts',
        sentence: CONTRADICTS_SENTENCE,
        quote: 'files: []',
        model: 'openrouter/deepseek-v4-flash',
        family: 'deepseek',
        at: '2026-10-16T10:01:20Z',
      },
      {
        round: 1,
        obligationId: 'check.harness-change#2',
        documentId: 'check.harness-change',
        level: 'must',
        locator: 'harnesses/dsh/launch-profile.ts:30 — stateDir()',
        workDigest: 'digest-2',
        result: 'unsupported',
        call: 'unsupported',
        sentence: UNSUPPORTED_SENTENCE,
        at: '2026-10-16T10:01:25Z',
      },
      {
        round: 2,
        obligationId: 'check.harness-change#1',
        documentId: 'check.harness-change',
        level: 'must',
        locator: 'harnesses/dsh/launch-profile.ts:12 — files: [settingsFile]',
        workDigest: 'digest-1b',
        result: 'supports',
        call: 'supports',
        sentence: 'The line lists the settings file.',
        at: '2026-10-16T10:02:10Z',
      },
    ],
    replies: [
      {
        obligationId: 'check.harness-change#2',
        round: 1,
        workDigest: 'digest-2',
        reply: REPLY,
        at: '2026-10-16T10:01:50Z',
      },
    ],
  },
  readyCheck: [READY_TURN],
  droppedFollowUps: [],
};

export const DELIVERED_VALIDATION = {
  version: 1,
  judge: {
    rounds: 2,
    calls: 2,
    answers: [
      {
        obligationId: 'check.harness-change#1',
        documentId: 'check.harness-change',
        level: 'must',
        locator: 'harnesses/dsh/launch-profile.ts:12 — files: [settingsFile]',
        workDigest: 'digest-1b',
        result: 'supports',
        round: 2,
        sentence: 'The line lists the settings file.',
      },
      {
        obligationId: 'check.harness-change#2',
        documentId: 'check.harness-change',
        level: 'must',
        locator: 'harnesses/dsh/launch-profile.ts:30 — stateDir()',
        workDigest: 'digest-2',
        result: 'unsupported',
        call: 'unsupported',
        round: 1,
        sentence: UNSUPPORTED_SENTENCE,
        reply: REPLY,
      },
    ],
  },
  readyCheck: [READY_TURN],
  droppedFollowUps: [],
};

export const READY_ANSWERS = [
  {
    ref: 'check.harness-change#1',
    outcome: 'changed',
    proof: 'Quoted the right line: harnesses/dsh/launch-profile.ts:12 — files: [settingsFile]',
  },
  { ref: 'weakest-1', outcome: 'confirmed', proof: 'The retry bound has its own test.' },
];

/** The design record after all of it, delivered. */
export function checkedDoerRecord(over: Partial<ActivityRecordRow> = {}): ActivityRecordRow {
  return record({
    id: 'rec-design',
    activityType: 'solution_architect',
    inputData: { parameters: { cycle: 1 } },
    outputData: {
      shape: 'structured',
      contractId: 'solution_design@1',
      payload: { documentConformance: CHECKED_ANSWERS, readyCheck: READY_ANSWERS },
      documentConformance: CHECKED_ANSWERS,
      obligationLedger: CHECKS_LEDGER,
      validationRecord: VALIDATION_RECORD,
      validation: DELIVERED_VALIDATION,
    },
    submitRejections: [
      {
        kind: 'gate',
        issues: [],
        codes: ['quote_line_mismatch'],
        obligationIds: ['check.harness-change#1'],
      },
      {
        kind: 'schema',
        issues: [{ path: 'documentConformance.0.items.1.locator', code: 'too_big' }],
      },
    ],
    lastRejection: LAST_REJECTION,
    ...over,
  });
}
