// Change request intake as the work items screens word it (stage 2, chunk
// 4f): each state in words, which ones wait for the person, what the pane
// offers to start or continue, and what is left of a verdict half done.

import type {
  ChangeRequestSummary,
  IntakeView,
  WorkItemChangeRequestsView,
} from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';

import {
  createdBy,
  halfDoneOf,
  intakeEntryOf,
  intakeHref,
  intakeWords,
  repositoryNames,
  waitsForPerson,
} from './paneIntakes';

const T = '2026-09-27T12:00:00.000Z';
const INTAKE_ID = '00000000-0000-4000-8000-00000000aaaa';

function intake(over: Partial<IntakeView> = {}): IntakeView {
  return {
    id: INTAKE_ID,
    customerId: '00000000-0000-4000-8000-000000000002',
    workItemId: '00000000-0000-4000-8000-000000000022',
    workItemRef: 'RQ-22',
    kind: 'request',
    purpose: 'shape',
    reason: null,
    failureReason: null,
    number: 1,
    status: 'reading',
    mode: 'auto_session',
    sessionKey: null,
    pinned: {},
    doneWhen: [],
    workItemVersion: T,
    workItemDigest: 'd',
    assignments: null,
    verdict: null,
    submittedVersion: null,
    createdBy: null,
    approvedBy: null,
    createdAt: T,
    updatedAt: T,
    approvedAt: null,
    ...over,
  };
}

function summary(n: number, over: Partial<ChangeRequestSummary> = {}): ChangeRequestSummary {
  return {
    id: `00000000-0000-4000-8000-0000000000${String(n)}`,
    number: n,
    displayNumber: `CR-${String(n)}`,
    repositoryId: '00000000-0000-4000-8000-0000000000b1',
    repositoryName: 'rogo-mvp',
    title: `Change ${String(n)}`,
    status: 'design',
    state: 'moving',
    waitingForYou: false,
    prUrl: null,
    completedAt: null,
    projection: { generation: 0, seq: 1, updatedAt: T },
    unreadable: null,
    updatedAt: T,
    ...over,
  };
}

function viewOf(
  entries: { summary: ChangeRequestSummary; source?: { feature: string; id: string | null } }[],
): WorkItemChangeRequestsView {
  return {
    changeRequests: entries.map((e, index) => ({
      changeRequestId: e.summary.id,
      repositoryId: e.summary.repositoryId,
      position: index + 1,
      covers: [],
      after: [],
      source: e.source ?? { feature: 'cr-intake', id: INTAKE_ID },
      createdAt: T,
      summary: e.summary,
      readiness: { kind: 'ready', since: T },
    })),
    doneWhen: [],
    uncovered: [],
    plan: null,
    readyToClose: false,
  };
}

const REQUEST = { kind: 'request', status: 'in_progress' } as const;

function submitted(verdict: IntakeView['verdict']): string {
  return intakeWords(intake({ status: 'submitted', verdict }));
}

describe('intakeWords', () => {
  it('says what it is doing, and how many questions wait', () => {
    expect(intakeWords(intake())).toBe('Reading the code');
    expect(intakeWords(intake({ status: 'drafting' }))).toBe('Updating the proposal');
    expect(intakeWords(intake({ status: 'asking' }), { questionsWaiting: 3 })).toBe(
      '3 questions waiting for you',
    );
    expect(intakeWords(intake({ status: 'asking' }), { questionsWaiting: 1 })).toBe(
      '1 question waiting for you',
    );
    expect(intakeWords(intake({ status: 'asking' }))).toBe('Questions waiting for you');
    expect(intakeWords(intake({ status: 'approving' }))).toBe('Creating the change requests');
  });

  it('words a submitted proposal by its verdict', () => {
    expect(submitted('proceed')).toBe('Ready for your review');
    expect(submitted('needs_epic')).toBe('Proposes making it an Epic');
    expect(submitted('duplicate_of')).toBe('Thinks it is a duplicate');
    expect(submitted('reject')).toBe('Recommends not doing this now');
    expect(submitted('defer')).toBe('Recommends not doing this now');
  });

  it('says when a settled one ended, and what approving created', () => {
    const approved = intake({ status: 'approved', approvedAt: T });
    expect(intakeWords(approved, { created: ['CR-51'] })).toBe('Approved Sep 27, created CR-51');
    expect(intakeWords(approved)).toBe('Approved Sep 27');
    expect(intakeWords(intake({ status: 'closed' }))).toBe('Closed Sep 27');
    expect(intakeWords(intake({ status: 'cancelled' }))).toBe('Cancelled Sep 27');
    expect(intakeWords(intake({ status: 'failed' }))).toBe('Failed Sep 27');
    expect(intakeWords({ status: 'approved', verdict: 'proceed' })).toBe('Approved');
  });

  it('says a rework of an Epic’s plan is one (stage 4, 9b)', () => {
    const rework = { purpose: 'rework' as const, reason: 'Minor units.' };
    expect(intakeWords(intake(rework))).toBe('Rework: reading the code');
    expect(intakeWords(intake({ ...rework, status: 'submitted', verdict: 'proceed' }))).toBe(
      'Rework: ready for your review',
    );
    expect(
      intakeWords(intake({ ...rework, status: 'approved', approvedAt: T }), {
        created: ['CR-17'],
      }),
    ).toBe('Rework, approved Sep 27, created CR-17');
  });
});

describe('waitsForPerson', () => {
  it('is questions to answer, or a proposal or verdict submitted', () => {
    expect(waitsForPerson({ status: 'asking' })).toBe(true);
    expect(waitsForPerson({ status: 'submitted' })).toBe(true);
    for (const status of ['reading', 'drafting', 'approving', 'approved', 'closed'] as const) {
      expect(waitsForPerson({ status })).toBe(false);
    }
  });
});

describe('halfDoneOf', () => {
  it('offers Close intake for an intake still open on a Canceled or Done work item', () => {
    const open = intake({ status: 'submitted', verdict: 'reject' });
    expect(halfDoneOf(open, { kind: 'request', status: 'canceled' })).toEqual({
      kind: 'close',
      via: 'close',
    });
    expect(halfDoneOf(intake(), { kind: 'bug', status: 'done' })).toEqual({
      kind: 'close',
      via: 'close',
    });
  });

  it('cancels a proceed one instead: it is approved or cancelled, never closed', () => {
    const proceed = intake({ status: 'submitted', verdict: 'proceed' });
    expect(halfDoneOf(proceed, { kind: 'request', status: 'canceled' })).toEqual({
      kind: 'close',
      via: 'cancel',
    });
  });

  it('offers Go on as an Epic for a needs_epic verdict on a work item already an Epic', () => {
    const needsEpic = intake({ status: 'submitted', verdict: 'needs_epic' });
    expect(halfDoneOf(needsEpic, { kind: 'epic', status: 'in_progress' })).toEqual({
      kind: 'epic',
    });
    expect(halfDoneOf(needsEpic, REQUEST)).toBeNull();
    // Gone on already: the analyst is at work again.
    const drafting = intake({ status: 'drafting', verdict: 'needs_epic' });
    expect(halfDoneOf(drafting, { kind: 'epic', status: 'in_progress' })).toBeNull();
  });

  it('offers nothing on a settled or approving intake, or on an open work item', () => {
    const closed = { kind: 'request', status: 'canceled' } as const;
    expect(halfDoneOf(intake({ status: 'closed' }), closed)).toBeNull();
    expect(halfDoneOf(intake({ status: 'approving', verdict: 'proceed' }), closed)).toBeNull();
    expect(halfDoneOf(intake({ status: 'submitted', verdict: 'proceed' }), REQUEST)).toBeNull();
  });
});

describe('intakeEntryOf', () => {
  it('continues the open intake', () => {
    const open = intake({ status: 'asking', number: 2 });
    expect(intakeEntryOf(REQUEST, [intake({ status: 'closed' }), open], null)).toEqual({
      kind: 'continue',
      intake: open,
    });
  });

  it('offers Start intake with no CR, and after its CR was cancelled or failed', () => {
    expect(intakeEntryOf(REQUEST, [], viewOf([]))).toEqual({ kind: 'start', another: false });
    const ended = viewOf([{ summary: summary(51, { status: 'cancelled' }) }]);
    expect(intakeEntryOf(REQUEST, [intake({ status: 'approved' })], ended)).toEqual({
      kind: 'start',
      another: false,
    });
    // Unread, the api refuses a second open one and names it.
    expect(intakeEntryOf(REQUEST, null, viewOf([]))).toEqual({ kind: 'start', another: false });
  });

  it('offers nothing to a Request with a live CR, an Initiative or a closed work item', () => {
    const live = viewOf([{ summary: summary(51) }]);
    expect(intakeEntryOf(REQUEST, [], live)).toBeNull();
    expect(intakeEntryOf({ kind: 'initiative', status: 'todo' }, [], null)).toBeNull();
    expect(intakeEntryOf({ kind: 'request', status: 'done' }, [], null)).toBeNull();
    expect(intakeEntryOf({ kind: 'bug', status: 'canceled' }, [], null)).toBeNull();
  });

  it('offers an Epic with CRs another intake', () => {
    const epic = { kind: 'epic', status: 'in_progress' } as const;
    const live = viewOf([{ summary: summary(51) }]);
    expect(intakeEntryOf(epic, [], live)).toEqual({ kind: 'start', another: true });
    expect(intakeEntryOf(epic, [], viewOf([]))).toEqual({ kind: 'start', another: false });
  });
});

describe('the rest', () => {
  it('names the CRs an intake created, from the links it made', () => {
    const view = viewOf([
      { summary: summary(51) },
      { summary: summary(52), source: { feature: 'manual', id: null } },
      { summary: summary(53), source: { feature: 'cr-intake', id: 'another' } },
    ]);
    expect(createdBy(INTAKE_ID, view)).toEqual(['CR-51']);
    expect(createdBy(INTAKE_ID, null)).toEqual([]);
  });

  it("links to the intake's page, and names the repositories", () => {
    expect(intakeHref('RQ-22', 1)).toBe('/work-items/RQ-22/intake/1');
    expect(repositoryNames(['rogo-mvp'])).toBe('rogo-mvp');
    expect(repositoryNames(['rogo-mvp', 'rogo-admin'])).toBe('rogo-mvp and rogo-admin');
    expect(repositoryNames(['a', 'b', 'c'])).toBe('a, b and c');
    expect(repositoryNames([])).toBe('its repositories');
  });
});
