// `unblock_cr`'s classification (_plans/dispatcher-keeps-work-moving.md 3.2): the in-flight rules'
// causes, the park's own cause and the failure's typed class map onto the table's classes; the
// fingerprint names the failure, not the attempt; and the table lets only the safe rows act alone.

import { describe, expect, it } from 'vitest';

import type { UnblockFacts } from '../../../../src/change-requests/core/ports/Unblock.port.js';
import {
  type Classification,
  classify,
  isNotMine,
  normalizedMessage,
} from '../../../../src/change-requests/core/unblock/classify.js';
import {
  DEFAULT_UNBLOCK_CONFIG,
  switchedOn,
} from '../../../../src/change-requests/core/unblock/config.js';
import { unblockRows } from '../../../../src/change-requests/core/unblock/table.js';
import { failure, park, stuck, T0 } from './_helpers.js';

function classOf(facts: UnblockFacts): Classification {
  const c = classify(facts);
  if (isNotMine(c)) throw new Error(`not mine: ${c.notMine}`);
  return c;
}

describe('unblock_cr classification', () => {
  it.each([
    ['cannot_replay', 'cannot_replay'],
    ['gate_parked', 'gate_exhausted'],
    ['session_capped', 'session_capped'],
    ['base_conflict', 'base_conflict'],
    ['quiet', 'quiet'],
    ['not_picked_up', 'not_picked_up'],
  ] as const)('the in-flight cause %s is the class %s', (kind, klass) => {
    expect(classOf(stuck({ attention: { kind, since: T0 } })).class).toBe(klass);
  });

  it('an interrupted park is interrupted, whatever its failure says', () => {
    const c = classOf(stuck({ park: park({ cause: 'interrupted' }) }));
    expect(c).toMatchObject({ class: 'interrupted', source: 'park' });
  });

  it.each([
    [{ kind: 'infrastructure', source: 'provider_unavailable', detail: 'timeout' }, 'transient'],
    [{ kind: 'infrastructure', source: 'git_transient', detail: 'push' }, 'transient'],
    [{ kind: 'unknown', source: 'provider_error', detail: 'exhausted' }, 'provider_down'],
    [{ kind: 'unknown', source: 'provider_error', detail: 'auth' }, 'provider_down'],
    [
      { kind: 'validation', source: 'submit_rejected', detail: 'rejected_submits' },
      'submit_rejected',
    ],
    [{ kind: 'model', source: 'ceiling', detail: 'max_turns' }, 'unknown'],
    [null, 'unknown'],
  ] as const)('a failed step classed %o is %s', (failureClass, klass) => {
    expect(classOf(stuck({ failure: failure(failureClass) })).class).toBe(klass);
  });

  it('a transient provider error while its provider cools down is provider_down', () => {
    const c = classOf(
      stuck({ provider: { cooling: 'claude_code: rate_limited', degraded: null } }),
    );
    expect(c.class).toBe('provider_down');
  });

  it('the fingerprint names the failure, not the attempt', () => {
    const a = classOf(stuck());
    const b = classOf(
      stuck({
        park: park({ eventId: 'cr-wf-1:57' }),
        failure: failure(undefined, {
          recordId: 'rec-9',
          attemptNumber: 3,
          causeChain: ['connect ECONNREFUSED 10.0.0.77:8443'],
        }),
      }),
    );
    const c = classOf(stuck({ failure: failure(undefined, { causeChain: ['socket hang up'] }) }));
    expect(b.fingerprint).toBe(a.fingerprint);
    expect(c.fingerprint).not.toBe(a.fingerprint);
    expect(b.spell).not.toBe(a.spell);
    expect(a).toMatchObject({ stepKey: 'cr:cr:4', spell: 'park:cr-wf-1:41' });
    expect(normalizedMessage('Run 4f3a9c1d failed at 12:30')).toBe('run <hash> failed at #:#');
  });

  it('a cause with no park is a spell of its own, from when it got stuck', () => {
    const c = classOf(
      stuck({ status: 'implementation', attention: { kind: 'quiet', since: T0 }, park: null }),
    );
    expect(c.spell).toBe(`quiet:${T0.toISOString()}`);
    expect(c.stepKey).toBe('cr:cr:4');
  });

  it("a person's turn, a pause, a draft, a running or closed change request: not its own", () => {
    for (const facts of [
      stuck({ attention: { kind: 'ticket_task', since: T0 } }),
      stuck({ attention: { kind: 'stepped_in', since: T0 } }),
      stuck({ status: 'paused' }),
      stuck({ status: 'draft' }),
      stuck({ status: 'cancelled' }),
      stuck({ status: 'design', attention: null }),
    ]) {
      expect(isNotMine(classify(facts))).toBe(true);
    }
  });
});

describe('unblock_cr table (3.8)', () => {
  it('only the interrupted, transient and provider rows act alone, and only once switched on', () => {
    const safe = unblockRows()
      .filter((r) => r.safe)
      .map((r) => r.id);
    expect(safe).toEqual(['interrupted', 'transient', 'provider_down', 'park_resume']);
    for (const row of unblockRows()) {
      expect(switchedOn(DEFAULT_UNBLOCK_CONFIG, row.id)).toBe(false);
    }
  });

  it('cannot_replay, an exhausted gate and an unknown error only escalate', () => {
    const escalate = unblockRows()
      .filter((r) => r.ladder.length === 1 && r.ladder[0] === 'escalate')
      .map((r) => r.id);
    expect(escalate).toEqual(['cannot_replay', 'gate_exhausted', 'unknown']);
  });
});
