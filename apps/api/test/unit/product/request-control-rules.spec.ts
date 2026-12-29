import { describe, expect, it } from 'vitest';
import type { MemberChange } from '../../../src/product/core/ports/RequestWork.port.js';
import {
  controlsVersion,
  type MemberFacts,
  offersOf,
  previewOf,
  REASONS,
  type RequestFacts,
  stageOf,
} from '../../../src/product/core/site/request-control-rules.js';

const ON = { offered: true };
const off = (reason: string) => ({ offered: false, reason });

function member(overrides: Partial<MemberFacts> = {}): MemberFacts {
  return { workItemId: 'w-1', state: 'todo', intake: null, changes: [], ...overrides };
}

function intake(
  status: NonNullable<MemberFacts['intake']>['status'],
  verdict: NonNullable<MemberFacts['intake']>['verdict'] = null,
): MemberFacts['intake'] {
  return {
    id: 'i-1',
    status,
    verdict,
    submittedVersion: status === 'submitted' ? 2 : null,
  };
}

function change(overrides: Partial<MemberChange> = {}): MemberChange {
  return {
    id: 'cr-1',
    lifecycle: 'running',
    built: false,
    reviewTicketId: null,
    reviewOpenedAt: null,
    preview: null,
    ...overrides,
  };
}

function request(members: MemberFacts[], held = false): RequestFacts {
  return {
    requestId: 'w-1',
    members,
    hold: held
      ? { heldBy: 'person:owner', heldAt: new Date('2026-12-21T10:00:00Z'), paused: [] }
      : null,
  };
}

const ownerHold = {
  hold: ON,
  resume: off(REASONS.notHeld),
  close: off(REASONS.nothingToClose),
};

describe('the stage table (2.3)', () => {
  it('no intake (its start failed): Start starts the intake, Hold, Cancel withdraws', () => {
    for (const facts of [member(), member({ intake: intake('failed') })]) {
      expect(stageOf(facts).kind).toBe('no_intake');
      expect(offersOf(request([facts]))).toEqual({
        start: ON,
        ...ownerHold,
        cancel: ON,
        release: off(REASONS.nothingToRelease),
      });
    }
  });

  it('intake running or asking: Start refused with the analysis, Hold, Cancel', () => {
    for (const status of ['reading', 'drafting', 'asking'] as const) {
      const facts = member({ intake: intake(status) });
      expect(stageOf(facts).kind).toBe('intake_running');
      expect(offersOf(request([facts]))).toEqual({
        start: off(REASONS.analysisRunning),
        ...ownerHold,
        cancel: ON,
        release: off(REASONS.nothingToRelease),
      });
    }
  });

  it('intake submitted with proceed: Start approves the submitted version', () => {
    const facts = member({ intake: intake('submitted', 'proceed') });
    expect(stageOf(facts)).toEqual({
      kind: 'intake_submitted',
      intakeId: 'i-1',
      verdict: 'proceed',
      version: 2,
    });
    expect(offersOf(request([facts]))).toEqual({
      start: ON,
      ...ownerHold,
      cancel: ON,
      release: off(REASONS.nothingToRelease),
    });
  });

  it('intake submitted with any other verdict: Start refused in product words', () => {
    for (const verdict of ['needs_epic', 'duplicate_of', 'reject', 'defer'] as const) {
      const offers = offersOf(request([member({ intake: intake('submitted', verdict) })]));
      expect(offers.start.offered).toBe(false);
      expect(offers.start).not.toEqual(off(REASONS.analysisRunning));
      expect(offers.cancel).toEqual(ON);
      expect(offers.hold).toEqual(ON);
    }
  });

  it('drafts waiting: Start starts them, Cancel cancels them and withdraws', () => {
    const facts = member({
      state: 'in_progress',
      intake: intake('approved', 'proceed'),
      changes: [change({ lifecycle: 'draft' })],
    });
    expect(stageOf(facts)).toEqual({ kind: 'drafts', drafts: ['cr-1'] });
    expect(offersOf(request([facts]))).toEqual({
      start: ON,
      ...ownerHold,
      cancel: ON,
      release: off(REASONS.nothingToRelease),
    });
  });

  it('running before the first implementation commit: Hold pauses, Cancel cancels', () => {
    for (const lifecycle of ['running', 'paused', 'waiting'] as const) {
      const facts = member({ state: 'in_progress', changes: [change({ lifecycle })] });
      expect(stageOf(facts)).toMatchObject({ kind: 'running', built: false });
      expect(offersOf(request([facts]))).toEqual({
        start: off(REASONS.started),
        ...ownerHold,
        cancel: ON,
        release: off(REASONS.nothingToRelease),
      });
    }
  });

  it('running with the implementation committed: Cancel refused, built', () => {
    const facts = member({ state: 'in_progress', changes: [change({ built: true })] });
    expect(offersOf(request([facts]))).toEqual({
      start: off(REASONS.started),
      ...ownerHold,
      cancel: off(REASONS.built),
      release: off(REASONS.nothingToRelease),
    });
  });

  it('waiting at integration_review: Release approves the ticket, its preview shown', () => {
    const facts = member({
      state: 'in_progress',
      changes: [
        change({
          lifecycle: 'waiting',
          built: true,
          reviewTicketId: 't-1',
          preview: 'https://p.example',
        }),
      ],
    });
    expect(stageOf(facts)).toMatchObject({ kind: 'review', ticketId: 't-1' });
    const facts1 = request([facts]);
    expect(offersOf(facts1)).toEqual({
      start: off(REASONS.started),
      ...ownerHold,
      cancel: off(REASONS.built),
      release: ON,
    });
    expect(previewOf(facts1)).toBe('https://p.example');
  });

  it('held by the owner: only Resume, and Cancel as the stage underneath', () => {
    const atReview = member({
      state: 'in_progress',
      changes: [change({ lifecycle: 'paused', built: true, reviewTicketId: 't-1' })],
    });
    expect(offersOf(request([atReview], true))).toEqual({
      start: off(REASONS.held),
      hold: off(REASONS.heldAlready),
      resume: ON,
      cancel: off(REASONS.built),
      release: off(REASONS.held),
      close: off(REASONS.held),
    });
    const waiting = member({ intake: intake('submitted', 'proceed') });
    expect(offersOf(request([waiting], true))).toMatchObject({
      start: off(REASONS.held),
      resume: ON,
      cancel: ON,
    });
  });

  it('done, failed or cancelled: nothing', () => {
    for (const facts of [
      member({ state: 'done' }),
      member({ state: 'canceled' }),
      member({ state: 'in_progress', changes: [change({ lifecycle: 'failed' })] }),
      member({ state: 'in_progress', changes: [change({ lifecycle: 'completed' })] }),
      member({ state: 'in_progress', changes: [change({ lifecycle: 'cancelled' })] }),
    ]) {
      expect(stageOf(facts).kind).toBe('ended');
      expect(offersOf(request([facts]))).toEqual({
        start: off(REASONS.finished),
        hold: off(REASONS.finished),
        resume: off(REASONS.notHeld),
        cancel: off(REASONS.finished),
        release: off(REASONS.nothingToRelease),
        close: facts.changes.some((item) => item.lifecycle === 'completed')
          ? ON
          : off(REASONS.nothingToClose),
      });
    }
  });
});

describe('a request of several parts', () => {
  const atReview = member({
    workItemId: 'w-1',
    state: 'in_progress',
    changes: [change({ id: 'cr-1', lifecycle: 'waiting', built: true, reviewTicketId: 't-1' })],
  });
  const later = member({
    workItemId: 'w-2',
    state: 'in_progress',
    intake: intake('approved', 'proceed'),
    changes: [change({ id: 'cr-2', lifecycle: 'draft' })],
  });

  it('offers Start and Release when one part offers each, Cancel only when every part can', () => {
    const offers = offersOf(request([atReview, later]));
    expect(offers.start).toEqual(ON);
    expect(offers.release).toEqual(ON);
    expect(offers.hold).toEqual(ON);
    expect(offers.cancel).toEqual(off(REASONS.built));
  });

  it('offers Cancel when both parts can still be cancelled', () => {
    const first = member({ workItemId: 'w-1', intake: intake('submitted', 'proceed') });
    expect(offersOf(request([first, later])).cancel).toEqual(ON);
  });

  it('ignores a finished part', () => {
    const done = member({ workItemId: 'w-1', state: 'done' });
    expect(offersOf(request([done, later]))).toMatchObject({ start: ON, cancel: ON });
  });
});

describe('marking a request done', () => {
  const finished = member({
    workItemId: 'w-1',
    state: 'in_progress',
    changes: [change({ lifecycle: 'completed' })],
  });
  const running = member({ workItemId: 'w-2', state: 'in_progress', changes: [change()] });

  it('is offered once every open part has finished, and never on hold', () => {
    const done = member({ workItemId: 'w-3', state: 'done' });
    expect(offersOf(request([finished, done])).close).toEqual(ON);
    expect(offersOf(request([finished, running])).close).toEqual(off(REASONS.nothingToClose));
    expect(offersOf(request([finished], true)).close).toEqual(off(REASONS.held));
  });
});

describe('the controls version', () => {
  it('changes with each fact the offers read, and not with the order members are read', () => {
    const a = member({ workItemId: 'w-1', intake: intake('submitted', 'proceed') });
    const b = member({ workItemId: 'w-2' });
    const base = controlsVersion(request([a, b]));
    expect(controlsVersion(request([b, a]))).toBe(base);
    expect(controlsVersion(request([a, b], true))).not.toBe(base);
    expect(
      controlsVersion(request([{ ...a, intake: intake('approving', 'proceed') }, b])),
    ).not.toBe(base);
    expect(controlsVersion(request([a, { ...b, changes: [change()] }]))).not.toBe(base);
    expect(
      controlsVersion(request([a, { ...b, changes: [change({ reviewTicketId: 't' })] }])),
    ).not.toBe(controlsVersion(request([a, { ...b, changes: [change()] }])));
  });
});
