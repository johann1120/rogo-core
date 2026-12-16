// The intake, work item and approval subjects' fixtures (_plans/next-actions.md 7.1–7.3), over
// faked operations that take effect once per call and move the subject on.

import type { IntakeState } from '../../../src/change-requests/core/next-actions/intake.js';
import { intakeIdOf } from '../../../src/change-requests/core/next-actions/intake.js';
import type {
  IntakeActions,
  IntakeExplained,
} from '../../../src/change-requests/core/ports/IntakeActions.port.js';
import { intakeSubject } from '../../../src/change-requests/features/next-actions/intake-subject.js';
import type { ApprovalRequest } from '../../../src/platform/core/agent-approvals/ApprovalRequests.port.js';
import {
  type ApprovalState,
  approvalSubject,
} from '../../../src/platform/features/next-actions/approval-subject.js';
import type { WorkItemFacts } from '../../../src/work-tracking/core/agent-interface/facts.js';
import {
  type WorkItemState,
  workItemIdOf,
} from '../../../src/work-tracking/core/next-actions/work-item.js';
import { workItemSubject } from '../../../src/work-tracking/features/next-actions/work-item-subject.js';
import type { SubjectFixture } from './subject.contract.js';

const CUSTOMER = 'cust-1';

function counter() {
  const effects = new Map<string, number>();
  return {
    effects,
    hit: (key: string) => effects.set(key, (effects.get(key) ?? 0) + 1),
  };
}

// ── intakes ──
function explained(
  id: string,
  status: string,
  over: Partial<IntakeExplained['facts']> = {},
): IntakeExplained {
  return {
    facts: {
      id,
      status,
      waiting: status === 'asking' ? ['q1'] : [],
      verdict: null,
      submittedVersion: 2,
      latestVersion: 2,
      ...over,
    },
    kind: 'request',
    run: { live: false, state: 'closed' },
    verdictReason: null,
    proposedChangeRequests: 1,
    ownerShape: null,
    submittedAt: null,
    writesSinceSubmission: [],
    questionsWaiting: [],
    failureReason: null,
  } as unknown as IntakeExplained;
}

export function intakeFixture(): SubjectFixture<IntakeState> {
  const { effects, hit } = counter();
  const intakes = new Map<string, IntakeExplained>([
    ['i-asking', explained('i-asking', 'asking')],
    ['i-proceed', explained('i-proceed', 'submitted', { verdict: 'proceed' })],
    ['i-epic', explained('i-epic', 'submitted', { verdict: 'needs_epic' })],
    ['i-failed', explained('i-failed', 'failed')],
    ['i-cancelled', explained('i-cancelled', 'cancelled')],
  ]);
  const act = (kind: string) => (id: string) => {
    hit(`${id}:${kind}`);
    return Promise.resolve({} as never);
  };
  const actions = {
    explain: (id: string) => {
      const found = intakes.get(id);
      return found === undefined ? Promise.reject(new Error('missing')) : Promise.resolve(found);
    },
    answer: act('answer'),
    skip: act('skip'),
    approve: (id: string) => {
      hit(`${id}:approve`);
      return Promise.resolve([]);
    },
    decideShape: act('decide_shape'),
    continueAsEpic: act('continue_as_epic'),
    close: act('close'),
    rerun: act('rerun'),
    restart: act('restart'),
    cancel: act('cancel'),
  } as unknown as IntakeActions;
  return {
    registration: intakeSubject(actions),
    rows: [...intakes.keys()].map((id) => ({ name: id, id: intakeIdOf(CUSTOMER, id) })),
    advance: (id) => {
      const intakeId = id.slice(id.indexOf(':') + 1);
      const found = intakes.get(intakeId);
      if (found !== undefined)
        intakes.set(intakeId, { ...found, facts: { ...found.facts, latestVersion: 9 } });
    },
    effects: (id, kind) => effects.get(`${id.slice(id.indexOf(':') + 1)}:${kind}`) ?? 0,
    argsOf: (kind) => {
      if (kind === 'answer') return { answers: [{ questionId: 'Q1', text: 'yes' }] };
      if (kind === 'skip') return { text: 'go on' };
      return kind === 'decide_shape' ? { shape: 'one' } : undefined;
    },
  };
}

// ── work items ──
function item(id: string, over: Partial<WorkItemFacts>): WorkItemFacts {
  return {
    id,
    customerId: CUSTOMER,
    kind: 'request',
    number: 7,
    displayNumber: 'R-7',
    title: 't',
    status: 'todo',
    cancelReason: null,
    updatedAt: 'u1',
    reopenedAt: null,
    changeRequests: [],
    danglingChangeRequestIds: [],
    doneWhen: [],
    uncovered: [],
    readyToClose: false,
    planVersion: null,
    lastMovement: null,
    ...over,
  };
}

export function workItemFixture(): SubjectFixture<WorkItemState> {
  const { effects, hit } = counter();
  const draft = {
    id: 'cr-d',
    displayNumber: 'CR-9',
    status: 'draft',
    started: false,
    readiness: { kind: 'ready' },
  };
  const items = new Map<string, WorkItemFacts>([
    ['w-close', item('w-close', { readyToClose: true })],
    ['w-draft', item('w-draft', { changeRequests: [draft] as never })],
    ['w-empty', item('w-empty', {})],
  ]);
  return {
    registration: workItemSubject({
      facts: (_c, id) => Promise.resolve(items.get(id) ?? null),
      complete: (_c, facts) => {
        hit(`${facts.id}:mark_done`);
        return Promise.resolve(true);
      },
      startDraft: () => {
        hit('w-draft:start_ready_draft');
        return Promise.resolve();
      },
    }),
    rows: [...items.keys()].map((id) => ({ name: id, id: workItemIdOf(CUSTOMER, id) })),
    advance: (id) => {
      const workItemId = id.slice(id.indexOf(':') + 1);
      const found = items.get(workItemId);
      if (found !== undefined) items.set(workItemId, { ...found, updatedAt: 'u2' });
    },
    effects: (id, kind) => effects.get(`${id.slice(id.indexOf(':') + 1)}:${kind}`) ?? 0,
  };
}

// ── approvals ──
export function approvalFixture(): SubjectFixture<ApprovalState> {
  const { effects, hit } = counter();
  const requests = new Map<string, ApprovalRequest>([
    [
      'r-1',
      {
        id: 'r-1',
        subject: { kind: 'change_request', id: 'cr-1' },
        tool: 'retry_step',
        reason: 'it failed on infrastructure',
        status: 'pending',
      } as unknown as ApprovalRequest,
    ],
  ]);
  const decide = (kind: string) => (id: string) => {
    hit(`${id}:${kind}`);
    return Promise.resolve();
  };
  return {
    registration: approvalSubject({
      get: (id) => Promise.resolve(requests.get(id) ?? null),
      approve: decide('approve'),
      reject: decide('reject'),
    }),
    rows: [{ name: 'a pending request', id: 'r-1' }],
    advance: (id) => {
      const found = requests.get(id);
      if (found !== undefined) requests.set(id, { ...found, status: 'approved' });
    },
    effects: (id, kind) => effects.get(`${id}:${kind}`) ?? 0,
  };
}
