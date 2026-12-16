// Baseline (_plans/cr-diagnosis-finds-the-cause.md, 0.3): the blocks `answer_cr_errors` and
// `answer_cr_now` render for a fixed `cr_logs` read that carries `lines` only — as an api from
// before Phase 3 answers. Phase 3 (3.4) reads `groups` when the api sends them and groups `lines`
// as today otherwise: these blocks stay exactly as they are.

import { type CrLogGroup, crLogsResultSchema } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';

import type { AnswerContext } from '../../../src/change-requests/core/agent-interface/answers/block.js';
import {
  renderCrErrors,
  renderCrNow,
} from '../../../src/change-requests/core/agent-interface/answers/cr.js';
import {
  API_SHA,
  CR_ID,
  crLogs,
  explainCrAt,
  foundOne,
  READ_AT,
  WEB_URL,
} from '../../_helpers/editor-answer-fixtures.js';

const CTX: AnswerContext = { env: 'prod', readAt: READ_AT, apiSha: API_SHA, webUrl: WEB_URL };
const [MATCH] = foundOne.matches;

const invariant = (minute: number): string =>
  JSON.stringify({
    time: `2026-10-18T21:${String(minute).padStart(2, '0')}:00.000Z`,
    service: 'api',
    level: 'warn',
    msg: 'invariant.violation',
    changeRequestId: CR_ID,
    invariant: 'legal-transition',
  });

// A fixed read: invariant repeats, a failure with its cause chain in `err.message` (pino's
// `messageWithCauses`), our failed-attempt line and the SDK's for the same attempt.
const LINES = [
  invariant(10),
  invariant(11),
  invariant(12),
  JSON.stringify({
    time: '2026-10-18T21:20:00.000Z',
    service: 'worker',
    level: 'error',
    msg: 'executor.failed',
    changeRequestId: CR_ID,
    err: {
      type: 'LeaseLostInterruptedError',
      message:
        'the run lost its session lease: session anchor write failed: new row violates check constraint "hosted_sessions_end_reason_known"',
    },
  }),
  JSON.stringify({
    time: '2026-10-18T21:20:01.000Z',
    service: 'worker',
    level: 'warn',
    msg: 'activity.attempt.failed',
    activityType: 'executeActivityFn',
    attempt: 1,
    changeRequestId: CR_ID,
    err: { type: 'ApplicationFailure', message: 'Interrupted' },
  }),
  JSON.stringify({
    time: '2026-10-18T21:20:02.000Z',
    service: 'worker',
    level: 'warn',
    msg: 'Activity failed',
    workflowId: `cr-${CR_ID}`,
    activityType: 'executeActivityFn',
    attempt: 1,
    err: { type: 'ApplicationFailure', message: 'Interrupted' },
  }),
  invariant(21),
];
const READ = { ...crLogs, lines: LINES };

const OPEN = `open        ${WEB_URL}/change-requests/${CR_ID}`;
const READ_LINE = 'read at     2026-10-18T22:14Z · api 1d6a1aa';
const EXPECTED_ERRORS = [
  '── rogo cr-errors · prod · CR-5 ──',
  'CR-5        Add a ledger',
  'repository  rogo-mvp-test',
  'status      blocked',
  'read        7 warn/error lines; 1 SDK "Activity failed" line shown with its attempt',
  'groups:',
  '  api  warn  ×4  2026-10-18T21:10Z..2026-10-18T21:21Z  invariant.violation',
  '    invariant=legal-transition',
  '  worker  error  ×1  2026-10-18T21:20Z..2026-10-18T21:20Z  executor.failed  [LeaseLostInterruptedError]',
  '    the run lost its session lease: session anchor write failed: new row violates check constraint "hosted_sessions_end_reason_known"',
  '  worker  warn  ×1  2026-10-18T21:20Z..2026-10-18T21:20Z  activity.attempt.failed  [ApplicationFailure]',
  '    Interrupted',
  OPEN,
  READ_LINE,
  '── end ──',
];
const EXPECTED_NOW = [
  '── rogo cr-now · prod · CR-5 ──',
  'CR-5        Add a ledger',
  'repository  rogo-mvp-test',
  'status      failed',
  'state       stuck',
  'step        Developer (phase 1 of 2)',
  'since       2026-10-18T21:31Z',
  'says        failed at Developer (phase 1 of 2) (attempt 3)',
  'waits on    step_failed · developer · phase 1',
  'next        retry_step (also explain_cr, cr_timing)',
  'pr          —',
  'errors      7 lines (cr_logs): api · invariant.violation ×4; worker · executor.failed (LeaseLostInterruptedError: the run lost its session lease: session anchor write failed: new row violates check constraint "hosted_sessions_end_rea…); worker · activity.attempt.failed (ApplicationFailure: Interrupted)',
  OPEN,
  READ_LINE,
  '── end ──',
];

describe('the cr-errors and cr-now blocks for a fixed cr_logs read, baseline', () => {
  it('cr-errors: the whole block', () => {
    if (MATCH === undefined) throw new Error('foundOne has its match');
    expect(renderCrErrors({ match: MATCH, logs: READ }, CTX).split('\n')).toEqual(EXPECTED_ERRORS);
  });

  it('cr-now, a failed step: the whole block', () => {
    if (MATCH === undefined) throw new Error('foundOne has its match');
    expect(
      renderCrNow({ match: MATCH, explained: explainCrAt('step_failed'), logs: READ }, CTX).split(
        '\n',
      ),
    ).toEqual(EXPECTED_NOW);
  });
});

const group = (message: string, count: number, extra: Partial<CrLogGroup> = {}): CrLogGroup => ({
  service: 'worker',
  level: 'warn',
  message,
  errType: null,
  errMessage: null,
  detail: null,
  count,
  first: '2026-10-18T21:10:00.000Z',
  last: '2026-10-18T21:20:00.000Z',
  sample: '{}',
  ...extra,
});

// 3.4 (_plans/cr-diagnosis-finds-the-cause.md): an api that sends `groups` — every line it read,
// newest group first — is shown by them; `lines` (at most `limit`) no longer bound the answer.
describe('the cr-errors and cr-now blocks read `groups` when the api sends them', () => {
  const GROUPS = [
    group('executor.failed', 1, {
      level: 'error',
      errType: 'LeaseLostInterruptedError',
      errMessage: 'the run lost its session lease: session anchor write failed',
    }),
    group('harness.run.end', 1, { level: 'info', detail: 'stopReason=end_turn numTurns=61' }),
    group('invariant.violation', 400, { service: 'api', detail: 'invariant=legal-transition' }),
  ];
  // The api answered 5 lines (answer_cr_now asks for 5) but read 402, one SDK line folded.
  const WITH_GROUPS = crLogsResultSchema.parse({
    ...crLogs,
    status: 'truncated',
    lines: LINES.slice(0, 5),
    groups: GROUPS,
    groupsFolded: 1,
    groupsOmitted: 0,
    attemptRecordId: 'rec-dev-1',
  });

  it('the schema keeps them (additive and optional)', () => {
    expect(WITH_GROUPS.groups).toEqual(GROUPS);
    expect(crLogsResultSchema.parse(crLogs).groups).toBeUndefined();
  });

  it('cr-errors: the api’s groups in its order, the lines they stand for', () => {
    if (MATCH === undefined) throw new Error('foundOne has its match');
    expect(renderCrErrors({ match: MATCH, logs: WITH_GROUPS }, CTX).split('\n')).toEqual([
      '── rogo cr-errors · prod · CR-5 ──',
      'CR-5        Add a ledger',
      'repository  rogo-mvp-test',
      'status      blocked',
      'read        403 lines read (warn and worse, and attempt rec-dev-1 at any level) (truncated); 1 SDK "Activity failed" line shown with its attempt',
      'groups:',
      '  worker  error  ×1  2026-10-18T21:10Z..2026-10-18T21:20Z  executor.failed  [LeaseLostInterruptedError]',
      '    the run lost its session lease: session anchor write failed',
      '  worker  info  ×1  2026-10-18T21:10Z..2026-10-18T21:20Z  harness.run.end',
      '    stopReason=end_turn numTurns=61',
      '  api  warn  ×400  2026-10-18T21:10Z..2026-10-18T21:20Z  invariant.violation',
      '    invariant=legal-transition',
      OPEN,
      READ_LINE,
      '── end ──',
    ]);
  });

  it('cr-errors: groups the api left out are said', () => {
    if (MATCH === undefined) throw new Error('foundOne has its match');
    const logs = { ...WITH_GROUPS, groupsOmitted: 7, attemptRecordId: null };
    expect(renderCrErrors({ match: MATCH, logs }, CTX)).toContain(
      '\nread        403 warn/error lines read (truncated); 1 SDK "Activity failed" line shown with its attempt; 7 older groups left out\n',
    );
  });

  it('cr-now: the errors line names the newest groups, at most five, and counts the rest', () => {
    if (MATCH === undefined) throw new Error('foundOne has its match');
    const now = renderCrNow(
      { match: MATCH, explained: explainCrAt('step_failed'), logs: WITH_GROUPS },
      CTX,
    );
    expect(now).toContain(
      '\nerrors      403 lines (cr_logs): worker · executor.failed (LeaseLostInterruptedError: the run lost its session lease: session anchor write failed); worker · harness.run.end; api · invariant.violation ×400\n',
    );
    const many = {
      ...WITH_GROUPS,
      groups: Array.from({ length: 7 }, (_, n) => group(`m${String(n)}`, 1)),
      groupsFolded: 0,
      groupsOmitted: 2,
    };
    expect(
      renderCrNow({ match: MATCH, explained: explainCrAt('step_failed'), logs: many }, CTX),
    ).toContain(
      '\nerrors      7 lines (cr_logs): worker · m0; worker · m1; worker · m2; worker · m3; worker · m4; +4 more groups\n',
    );
  });

  it('empty groups: none, as with no lines', () => {
    if (MATCH === undefined) throw new Error('foundOne has its match');
    const logs = { ...WITH_GROUPS, lines: [], groups: [], groupsFolded: 0 };
    expect(
      renderCrNow({ match: MATCH, explained: explainCrAt('step_failed'), logs }, CTX),
    ).toContain('\nerrors      none (cr_logs)\n');
  });
});
