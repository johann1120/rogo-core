// _plans/intake-reruns-and-ask-about-intake.md: the rerun's prompt sections (1.2) and a headless
// run's liveness from its pending activity (2.1).

import { describe, expect, it } from 'vitest';

import { intakeKind } from '../../../src/change-requests/core/cr-intake/kinds/registry.js';
import type { IntakeRunLiveness } from '../../../src/change-requests/core/cr-intake/ports/IntakeRunState.port.js';
import {
  buildIntakePrompt,
  type IntakePromptInput,
} from '../../../src/change-requests/core/cr-intake/prompt.js';
import { isLive, lastOutcomeOf } from '../../../src/change-requests/core/cr-intake/run-state.js';
import { livenessOfActivity } from '../../../src/change-requests/infrastructure/temporal/cr-intake/TemporalIntakeRunState.js';
import { workItemOf } from '../../_helpers/cr-intake.js';

function promptWith(over: Partial<IntakePromptInput>): string {
  const workItem = workItemOf('request');
  return buildIntakePrompt({
    base: 'base',
    kindSection: intakeKind('request').promptSection(workItem),
    workItem,
    doneWhen: workItem.doneWhen,
    checkouts: [],
    carried: [],
    existing: [],
    similarWorkItems: [],
    similarChangeRequests: [],
    epicPlan: null,
    ...over,
  }).first;
}

describe('the rerun prompt (1.2)', () => {
  it('none of the rerun parts: no section, the first-run closing line', () => {
    const first = promptWith({});
    expect(first).not.toContain('## Since your last submission');
    expect(first).not.toContain('## Your last submitted proposal');
    expect(first).not.toContain('## Decided so far');
    expect(first).toMatch(/post your first draft with `update_proposal`/);
  });

  it('the decisions so far, the last submitted proposal and the follow-up, in that order', () => {
    const first = promptWith({
      recorded: [
        {
          id: 'D2',
          decision: 'Shape',
          chosen: 'one',
          reason: 'the owner said so',
          source: 'owner',
        },
      ],
      lastProposal: { version: 3, proposal: { verdict: { outcome: 'needs_epic' } } },
      followUp: '- "Keep it as one."',
    });
    const decided = first.indexOf('## Decided so far');
    const last = first.indexOf('## Your last submitted proposal (version 3)');
    const since = first.indexOf('## Since your last submission');
    expect(decided).toBeGreaterThan(-1);
    expect(last).toBeGreaterThan(decided);
    expect(since).toBeGreaterThan(last);
    expect(first).toContain('- **D2** (owner) Shape: one (the owner said so)');
    expect(first).toContain('it binds you');
    expect(first).toContain('- "Keep it as one."');
    expect(first).toContain('"outcome": "needs_epic"');
    expect(first.trimEnd().endsWith('and submit again.')).toBe(true);
  });
});

// A protobuf Timestamp as the client's protos type it (`seconds` a Long off the wire).
const at = (ms: number) =>
  ({ seconds: { toNumber: () => Math.floor(ms / 1000) }, nanos: 0 }) as unknown as NonNullable<
    Parameters<typeof livenessOfActivity>[0]['scheduledTime']
  >;

describe("a headless run's liveness (2.1)", () => {
  const limits = { heartbeatTimeoutMs: 90_000, queuedTooLongMs: 120_000 };
  const now = 1_000_000_000;

  it('scheduled: queued, then unresponsive once no worker took it in time', () => {
    expect(livenessOfActivity({ state: 1, scheduledTime: at(now - 10_000) }, now, limits)).toBe(
      'queued',
    );
    expect(livenessOfActivity({ state: 1, scheduledTime: at(now - 200_000) }, now, limits)).toBe(
      'unresponsive',
    );
  });

  it('started: running while it beats, unresponsive once silent past its heartbeat timeout', () => {
    expect(
      livenessOfActivity(
        { state: 2, lastStartedTime: at(now - 600_000), lastHeartbeatTime: at(now - 5000) },
        now,
        limits,
      ),
    ).toBe('running');
    expect(
      livenessOfActivity(
        { state: 2, lastStartedTime: at(now - 600_000), lastHeartbeatTime: at(now - 100_000) },
        now,
        limits,
      ),
    ).toBe('unresponsive');
  });

  it('live is queued or running; the outcome is the row’s', () => {
    expect(
      ['queued', 'running', 'unresponsive', 'closed', 'unavailable'].map((s) =>
        isLive(s as IntakeRunLiveness),
      ),
    ).toEqual([true, true, false, false, false]);
    expect(lastOutcomeOf({ status: 'failed', submittedVersion: 2, failureReason: 'x' })).toEqual({
      lastOutcome: 'failed',
      lastFailure: 'x',
    });
    expect(lastOutcomeOf({ status: 'drafting', submittedVersion: 2, failureReason: null })).toEqual(
      {
        lastOutcome: 'submitted',
        lastFailure: null,
      },
    );
    expect(
      lastOutcomeOf({ status: 'reading', submittedVersion: null, failureReason: null }),
    ).toEqual({
      lastOutcome: 'none',
      lastFailure: null,
    });
  });
});
