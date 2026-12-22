// `waitForCr` (_plans/agent-cr-wait-note-and-step-handoff.md 1.2, 1.5): wakes on a new signal, on
// a move of its cause, step or state, at the timeout, or on the abort — over a fake outbox, fake
// facts and a fake clock. The cursor never loses or repeats a signal, two in one millisecond
// included; the facts are not re-read while the marker stands still.

import type { CrFacts } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';

import type { CrSignalRow } from '../../../src/change-requests/core/agent-interface/cr-signal-rows.js';
import {
  type CrWaitDeps,
  factsFingerprint,
  waitForCr,
} from '../../../src/change-requests/core/agent-interface/wait.js';
import { crWait } from '../../../src/change-requests/features/agent-interface/signal-tools.js';
import { EVERYONE } from '../../_helpers/tool-call.js';

const CR = '00000000-0000-4000-8000-0000000000c1';
const T0 = Date.parse('2026-11-17T10:00:00.000Z');

function facts(over: Partial<CrFacts> = {}): CrFacts {
  return {
    changeRequestId: CR,
    displayNumber: 'CR-1',
    status: 'implementation',
    state: 'moving',
    step: {
      activityType: 'developer',
      label: 'Developer',
      phase: { number: 1, of: 2 },
      cycle: null,
    },
    cause: null,
    says: 'It is moving.',
    nextAction: { tool: null, also: [], link: null, says: '', offers: [] },
    since: new Date(T0).toISOString(),
    ...over,
  };
}

let n = 0;
function row(
  at: number,
  id = `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`,
): CrSignalRow {
  return {
    id,
    type: 'cr.signal.needs_you',
    subject: { kind: 'change_request', id: CR },
    changeRequestId: CR,
    customerId: '00000000-0000-4000-8000-0000000000aa',
    causeKey: `${CR}:${id}`,
    data: {} as CrSignalRow['data'],
    createdAt: new Date(at),
    publishedAt: null,
    attempts: 0,
    lastError: null,
  };
}

// A world the deps read: the clock moves only by sleeping; `onSleep` changes it between polls.
function world(options: { onSleep?: (tick: number) => void } = {}) {
  const state = {
    clock: T0,
    facts: facts() as CrFacts | null,
    marker: 1 as number | null,
    rows: [] as CrSignalRow[],
    factsReads: 0,
    sleeps: 0,
  };
  const deps: CrWaitDeps = {
    facts: () => {
      state.factsReads += 1;
      return Promise.resolve(state.facts);
    },
    marker: () => Promise.resolve(state.marker),
    // The outbox's filter: `since` inclusive, newest first.
    signals: (_id, since) =>
      Promise.resolve(
        state.rows
          .filter((r) => r.createdAt.getTime() >= since.getTime())
          .toSorted((a, b) => b.createdAt.getTime() - a.createdAt.getTime()),
      ),
    now: () => state.clock,
    sleep: (ms) => {
      state.clock += ms;
      state.sleeps += 1;
      options.onSleep?.(state.sleeps);
      return Promise.resolve();
    },
    pollMs: 3000,
  };
  return { state, deps };
}

describe('waitForCr', () => {
  it('wakes on a new signal and moves the cursor to it', async () => {
    const { state, deps } = world({
      onSleep: (tick) => {
        if (tick === 2) state.rows.push(row(state.clock));
      },
    });
    const out = await waitForCr(deps, { changeRequestId: CR, timeoutMs: 50_000 }, EVERYONE);
    expect(out.woke).toBe('signal');
    expect(out.signals).toHaveLength(1);
    expect(out.cursor.at.getTime()).toBe(T0 + 6000);
    expect(out.cursor.seenIds).toEqual([out.signals[0]?.id]);
  });

  it('wakes when its cause, step or state moved', async () => {
    const { state, deps } = world({
      onSleep: (tick) => {
        if (tick === 1) {
          state.marker = 2;
          state.facts = facts({ step: { ...facts().step, activityType: 'code_review_l1' } });
        }
      },
    });
    const out = await waitForCr(deps, { changeRequestId: CR, timeoutMs: 50_000 }, EVERYONE);
    expect(out.woke).toBe('changed');
    expect(out.facts?.step.activityType).toBe('code_review_l1');
    expect(out.signals).toEqual([]);
  });

  it('does not wake when the marker moved but nothing the wait compares did', async () => {
    const { state, deps } = world({
      onSleep: (tick) => {
        if (tick === 1) {
          state.marker = 2;
          state.facts = facts({ says: 'Still moving, worded otherwise.' });
        }
      },
    });
    const out = await waitForCr(deps, { changeRequestId: CR, timeoutMs: 9000 }, EVERYONE);
    expect(out.woke).toBe('timeout');
  });

  it('times out at the timeout, keeping the cursor', async () => {
    const { state, deps } = world();
    const out = await waitForCr(deps, { changeRequestId: CR, timeoutMs: 10_000 }, EVERYONE);
    expect(out.woke).toBe('timeout');
    expect(state.clock).toBe(T0 + 10_000);
    expect(out.cursor).toEqual({ at: new Date(T0), seenIds: [] });
  });

  it('does not re-read the facts while the marker stands still', async () => {
    const { state, deps } = world();
    await waitForCr(deps, { changeRequestId: CR, timeoutMs: 30_000 }, EVERYONE);
    // Once at the start; ten polls read the marker alone.
    expect(state.sleeps).toBe(10);
    expect(state.factsReads).toBe(1);
  });

  it('stops on the abort', async () => {
    const controller = new AbortController();
    const { deps } = world({
      onSleep: (tick) => {
        if (tick === 2) controller.abort();
      },
    });
    const out = await waitForCr(
      deps,
      { changeRequestId: CR, timeoutMs: 50_000 },
      EVERYONE,
      controller.signal,
    );
    expect(out.woke).toBe('aborted');
  });

  it('never loses or repeats a signal: two in one millisecond, read across two waits', async () => {
    const { state, deps } = world();
    const at = T0 + 1;
    const first = row(at);
    state.rows.push(first);
    const one = await waitForCr(deps, { changeRequestId: CR, timeoutMs: 5000 }, EVERYONE);
    expect(one.signals.map((s) => s.id)).toEqual([first.id]);

    // A second signal written in the same millisecond, after the first wait returned.
    const second = row(at);
    state.rows.push(second);
    const two = await waitForCr(
      deps,
      {
        changeRequestId: CR,
        cursor: one.cursor,
        timeoutMs: 5000,
      },
      EVERYONE,
    );
    expect(two.signals.map((s) => s.id)).toEqual([second.id]);
    expect(new Set(two.cursor.seenIds)).toEqual(new Set([first.id, second.id]));

    // Nothing new: the third wait times out with neither told again.
    const three = await waitForCr(
      deps,
      {
        changeRequestId: CR,
        cursor: two.cursor,
        timeoutMs: 5000,
      },
      EVERYONE,
    );
    expect(three.woke).toBe('timeout');
    expect(three.signals).toEqual([]);
  });

  it('keys the facts on status, state, cause, activity, phase and cycle', () => {
    expect(factsFingerprint(facts())).toBe(factsFingerprint(facts({ says: 'other words' })));
    expect(factsFingerprint(facts())).not.toBe(factsFingerprint(facts({ state: 'yours' })));
    expect(factsFingerprint(null)).toBe('none');
  });
});

describe('cr_wait', () => {
  it('answers on the wire: the woke reason, the signals and a cursor to pass back', async () => {
    const { state, deps } = world();
    state.rows.push(row(T0 + 5));
    const out = await crWait(
      { kind: 'system', systemId: 's', name: 'Ops', customerId: null },
      { changeRequestId: CR, timeoutSeconds: 50 },
      EVERYONE,
      undefined,
      deps,
    );
    expect(out).toMatchObject({
      woke: 'signal',
      signals: [{ type: 'cr.signal.needs_you', at: new Date(T0 + 5).toISOString() }],
      cursor: { at: new Date(T0 + 5).toISOString() },
    });
    expect(out.says).toContain('cr.signal.needs_you');
  });
});
