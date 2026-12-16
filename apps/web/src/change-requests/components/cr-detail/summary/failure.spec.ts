// A failure in plain words, and a record a restart closed told from one (failure.ts,
// _plans/activity-view-rework/implementation-plan.md 4.4).

import { describe, expect, it } from 'vitest';

import { deriveStepState } from '@/change-requests/lib/stepState';
import { round, run, runStep } from '@/shared/lib/__fixtures__/runTree';
import { record, snapshot } from '@/shared/lib/__fixtures__/snapshot';

import type { ActivityRecordRow, CrSnapshot, RunNode } from '../../../lib/snapshotTypes';
import { closedByRestart, failureOf, plainCause, runOfRecord } from './failure';

const ENDED = '2026-01-01T01:00:00.000Z';

function withRun(r: ActivityRecordRow, over: Partial<RunNode>): CrSnapshot {
  return snapshot({
    crActivityRecords: [r],
    runs: [run('run-1', 1, [runStep('s0', [round('r-1', 1, [r])])], over)],
    currentRunId: over.current === true ? 'run-1' : null,
    unplaced: [],
  });
}

const failed = (over: Partial<ActivityRecordRow> = {}): ActivityRecordRow =>
  record({ id: 'f', status: 'failed', errorMessage: 'boom', completedAt: ENDED, ...over });

describe('plainCause: the known causes, in plain words', () => {
  it.each([
    ['developer hit maxTurns before calling submit_code', 'It ran out of turns'],
    ['developer hit a budget cap (spend or tokens) before calling submit_code', 'spending limit'],
    ['developer finished without calling submit_code — the submit', 'without handing in'],
    ['design: submit_design was refused too many times in a row', 'turned down'],
    ['x: submit_x was accepted, then the same payload kept drawing the same finding', 'same'],
    ['session capped (3 sessions of 3 used)', 'sessions it is allowed'],
    ['push failed: gnutls_handshake()', 'saved to the repository'],
    ['Activity task timed out', 'took too long'],
    ['provider overloaded (529)', 'model service'],
    ['x: a person stepped in; the run stopped before calling submit_x', 'stepped in'],
  ])('%s', (message, words) => {
    expect(plainCause(message)).toContain(words);
  });

  it('an unknown message, a server code or nothing: no cause, never the raw text', () => {
    expect(plainCause('gave up')).toBeNull();
    expect(plainCause('INTERNAL_ERROR')).toBeNull();
    expect(plainCause(null)).toBeNull();
    expect(plainCause('  ')).toBeNull();
  });
});

describe('closedByRestart: a failed record its run’s restart closed', () => {
  it('a failed record of a restarted run, closed at the run’s end', () => {
    const r = failed();
    const snap = withRun(r, { endedAt: ENDED, endReason: 'restarted' });
    expect(runOfRecord(snap.runs ?? [], 'f')?.id).toBe('run-1');
    expect(closedByRestart(snap, r)).toBe(true);
  });

  it('a stranded reset closes too; a record still without an end counts', () => {
    const r = failed({ completedAt: null });
    expect(closedByRestart(withRun(r, { endedAt: ENDED, endReason: 'stranded_reset' }), r)).toBe(
      true,
    );
  });

  it('a record that failed before the run ended is a failure', () => {
    const r = failed({ completedAt: '2026-01-01T00:30:00.000Z' });
    expect(closedByRestart(withRun(r, { endedAt: ENDED, endReason: 'restarted' }), r)).toBe(false);
  });

  it('a run still going, a record that did not fail, no runs (the fallback): no', () => {
    const r = failed();
    expect(closedByRestart(withRun(r, { current: true }), r)).toBe(false);
    const ok = record({ id: 'f', status: 'success' });
    expect(closedByRestart(withRun(ok, { endedAt: ENDED, endReason: 'restarted' }), ok)).toBe(
      false,
    );
    expect(closedByRestart(snapshot({ crActivityRecords: [r] }), r)).toBe(false);
  });
});

const of = (snap: CrSnapshot, r: ActivityRecordRow) =>
  failureOf(snap, r, deriveStepState(r, false));

describe('failureOf: what the Summary says first', () => {
  it('closed by a restart: stopped, never failed', () => {
    const r = failed();
    const f = of(withRun(r, { endedAt: ENDED, endReason: 'restarted' }), r);
    expect(f).toMatchObject({ kind: 'restart', headline: 'Stopped by a restart', tone: 'neutral' });
  });

  it('failed: the plain cause, or none — never the raw message', () => {
    const known = failed({ errorMessage: 'developer hit maxTurns before calling submit_code' });
    expect(of(snapshot({ crActivityRecords: [known] }), known)).toMatchObject({
      kind: 'failed',
      headline: 'This step failed',
      why: 'It ran out of turns before handing in its result.',
    });
    const unknown = failed({ errorMessage: 'gave up' });
    expect(of(snapshot({ crActivityRecords: [unknown] }), unknown)?.why).toBeNull();
  });

  it('blocked after delivery: the result was kept, saving it failed', () => {
    const r = record({ deliveryError: 'post-run: push failed: gnutls_handshake()' });
    expect(of(snapshot(), r)).toMatchObject({
      kind: 'blocked',
      headline: 'Its result was kept, but saving it failed',
      why: 'Its work could not be saved to the repository.',
    });
  });

  it('an invalid deliverable: how many problems, the reasons left to Detail', () => {
    const r = record({
      outputData: { deliverable: { state: 'invalid', reasons: ['no VERDICT line', 'no ref'] } },
    });
    expect(of(snapshot(), r)).toMatchObject({
      kind: 'invalid',
      why: '2 problems to fix; Detail lists them.',
    });
  });

  it('ended: says it ended, with its own word when there is one', () => {
    const r = record({
      outputData: { deliverable: { state: 'ended', marker: { status: 'won-t-fix' } } },
    });
    expect(of(snapshot(), r)).toMatchObject({
      kind: 'ended',
      headline: 'This step ended: won t fix',
    });
  });

  it('a step that is fine says nothing', () => {
    expect(of(snapshot(), record())).toBeNull();
    expect(failureOf(snapshot(), null, deriveStepState(null, false))).toBeNull();
  });
});
