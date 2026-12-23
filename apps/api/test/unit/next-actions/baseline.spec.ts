// The next-actions baseline (_plans/next-actions.md 1.7): what every producer of "what now" answers
// today, per subject state, taken before any consumer switches to the feature's offers. Each family
// is one committed file under `test/fixtures/next-actions-baseline/`; any difference from it fails
// `pnpm check`. A phase that changes an answer on purpose re-records it
// (`pnpm --filter @rogo/api exec vitest run --project default test/unit/next-actions/baseline.spec.ts -u`)
// and the change must be one of the plan's intended changes ("Baseline — intended changes").
//
// Families:
//   cr-parks.json      every park the workflow makes (`v9-workflow.ts` parkKind / parkCause /
//                      resultParkInputs: each CR_PARK_KINDS × cause, with its allowed inputs): the
//                      in-flight attention and its actions, the facts' next action and its also,
//                      `problem.ts`'s overridable, unblock_cr's class and ladder, and the act tools'
//                      policy decisions on it (resume_cr, retry_step, the gated tools)
//   attentions.json    every in-flight state with no park, each attention kind on its own: the facts'
//                      next action, and the signal it raises
//   cr-park-offers.json every park's offers whole (what the web's half shows)
//   dispatch.json      every finding proposal kind, as the finding subject offers it (8.1: what the
//                      Dispatcher proposes reaches every surface only as these offers)
//   intake.json        every intake status × verdict × run × owner's shape: `nextOfIntake`
//   work-items.json    every work item state with no change request in its way: `itemNext`
//
// An agent approval has no producer of its own today (its page offers approve and reject on a
// pending request, nothing else); its row is added with its subject (7.3).
//
// The web's producers (`CrControlBar`, `ProblemBanner`) have their own baseline beside them
// (`apps/web/src/change-requests/components/cr-detail/next-actions-baseline.spec.tsx`).

import type {
  Attention,
  CrStatePark,
  InFlightChangeRequest,
  InFlightState,
} from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';

import { factsOf, signalCauseOf } from '../../../src/change-requests/core/agent-interface/facts.js';
import { subjectOfCause } from '../../../src/change-requests/core/agent-interface/facts-extra.js';
import type { TicketRole } from '../../../src/change-requests/core/next-actions/ticket.js';
import {
  at,
  crFacts,
  eventRow,
  recordFacts,
} from '../../../src/change-requests/core/pipeline/in-flight/__fakes__/build-facts.js';
import { currentStep } from '../../../src/change-requests/core/pipeline/in-flight/current-step.js';
import type { ChangeRequestFacts } from '../../../src/change-requests/core/pipeline/in-flight/facts.js';
import { decide } from '../../../src/change-requests/core/pipeline/in-flight/rules/index.js';
import type { RuleFacts } from '../../../src/change-requests/core/pipeline/in-flight/rules/rule.js';
import type { IntakeExplained } from '../../../src/change-requests/core/ports/IntakeActions.port.js';
import type { UnblockFacts } from '../../../src/change-requests/core/ports/Unblock.port.js';
import { projectionStatus } from '../../../src/change-requests/core/state/view.js';
import { classify, isNotMine } from '../../../src/change-requests/core/unblock/classify.js';
import { rowOf } from '../../../src/change-requests/core/unblock/table.js';
import { nextOfIntake } from '../../../src/change-requests/features/agent-interface/intake-tools.js';
import {
  GATED_TOOL_NAMES,
  policyOf,
} from '../../../src/change-requests/features/agent-interface/policy.js';
import { parkSubject } from '../../../src/change-requests/features/next-actions/park-subject.js';
import {
  askSubject,
  ticketSubject,
} from '../../../src/change-requests/features/next-actions/ticket-subject.js';
import type { Finding } from '../../../src/dispatch/core/next-actions/finding.js';
import { findingSubject } from '../../../src/dispatch/features/next-actions/finding-subject.js';
import { problemOf } from '../../../src/shared/core/domain/problem.js';
import { buildOffers } from '../../../src/shared/core/next-actions/offers.js';
import type { WorkItemFacts } from '../../../src/work-tracking/core/agent-interface/facts.js';
import { itemNext } from '../../../src/work-tracking/core/next-actions/work-next-action.js';
import { materializeCrFixture } from '../../_helpers/projected-cr-fixture.js';

const CR_ID = '11111111-1111-4111-8111-111111111111';
const FIXTURES = '../../fixtures/next-actions-baseline';
const MIN = 60_000;
const NAMES = new Map([
  ['solution_architect', 'Solution architect'],
  ['design_review_l2', 'Design Review L2'],
  ['developer', 'Developer'],
]);

// ── the parks ───────────────────────────────────────────────────────────────

interface ParkRow {
  name: string;
  // At a review gate (the design review's third round) or at a step (the architect).
  gate: boolean;
  kind: CrStatePark['kind'];
  cause: CrStatePark['cause'];
  allowed: CrStatePark['allowedInputs'];
  reason: string;
  exhaustedBudget?: 'review' | 'checks';
  // The `cr.blocked` event's own fields the in-flight rules read (`blockKind`, a gate's max cycles).
  ranOutOfCycles?: boolean;
  blockKind?: 'error' | 'human';
}

const work = (code: string) => ({ kind: 'work' as const, code });

// Every park `v9-workflow.ts` makes, with the cause and inputs it gives it, and the waits it opens
// for a person (verdict, ask, stop point, preview).
const PARKS: ParkRow[] = [
  {
    name: 'error · work',
    gate: false,
    kind: 'error',
    cause: work('error'),
    allowed: ['resume', 'redo'],
    reason: 'developer failed: boom',
  },
  {
    name: 'error · interrupted',
    gate: false,
    kind: 'error',
    cause: { kind: 'system', code: 'lease_lost' },
    allowed: ['resume', 'redo'],
    reason: 'run interrupted: lease_lost',
  },
  {
    name: 'error · base conflict',
    gate: false,
    kind: 'error',
    cause: { kind: 'validation', code: 'base_conflict' },
    allowed: ['resume', 'redo'],
    reason: 'Merge conflict with main in src/a.ts',
  },
  {
    name: 'error · base unchecked',
    gate: false,
    kind: 'error',
    cause: { kind: 'infrastructure', code: 'base_unchecked' },
    allowed: ['resume', 'redo'],
    reason: 'could not check the base: fetch failed',
  },
  {
    name: 'error · ownership stop (redo only)',
    gate: false,
    kind: 'error',
    cause: work('error'),
    allowed: ['redo'],
    reason: 'budget continuation stopped: ownership',
  },
  {
    name: 'gate_blocked · work',
    gate: true,
    kind: 'error',
    cause: { kind: 'system', code: 'step_failed' },
    allowed: ['resume', 'redo'],
    reason: 'design_review_l2 failed: boom',
  },
  {
    name: 'gate_blocked · not converging (CR-21)',
    gate: true,
    kind: 'gate_blocked',
    cause: { kind: 'person', code: 'not_converging' },
    allowed: ['resume', 'override', 'redo'],
    reason: 'The review is not converging. Resume to revise again, or override.',
  },
  {
    name: 'gate_blocked · base conflict',
    gate: true,
    kind: 'error',
    cause: { kind: 'validation', code: 'base_conflict' },
    allowed: ['resume', 'redo'],
    reason: 'cr_reviewer produced no verdict: Merge conflict with main in src/a.ts',
  },
  {
    name: 'no_verdict · work',
    gate: true,
    kind: 'no_verdict',
    cause: work('no_verdict'),
    allowed: ['resume', 'redo'],
    reason: 'design_review_l2 produced no verdict: timeout',
  },
  {
    name: 'exhausted · review',
    gate: true,
    kind: 'exhausted',
    cause: work('exhausted'),
    allowed: ['grant_rounds', 'override', 'redo'],
    reason: 'gate cycle: 3 cycles exhausted',
    exhaustedBudget: 'review',
    ranOutOfCycles: true,
  },
  {
    name: 'exhausted · checks',
    gate: true,
    kind: 'exhausted',
    cause: { kind: 'validation', code: 'checks_exhausted' },
    allowed: ['grant_rounds', 'redo'],
    reason: 'gate cycle: checks exhausted',
    exhaustedBudget: 'checks',
    ranOutOfCycles: true,
  },
  {
    name: 'stepped_in · person',
    gate: false,
    kind: 'stepped_in',
    cause: { kind: 'person', code: 'stepped_in' },
    allowed: ['carry_on', 'redo'],
    reason: 'a person stepped in',
  },
  {
    name: 'session_cap · work',
    gate: false,
    kind: 'session_cap',
    cause: work('session_cap'),
    allowed: ['resume', 'redo'],
    reason: 'session capped (max_turns)',
  },
  {
    name: 'session_cap · budget stop (redo only)',
    gate: false,
    kind: 'session_cap',
    cause: work('session_cap'),
    allowed: ['redo'],
    reason: 'session capped (budget)',
  },
  {
    name: 'closer · work',
    gate: false,
    kind: 'closer',
    cause: work('closer'),
    allowed: ['resume', 'override', 'redo'],
    reason: 'phase completion found blocked steps',
  },
  {
    name: 'environment · work',
    gate: false,
    kind: 'environment',
    cause: work('environment'),
    allowed: ['resume', 'redo'],
    reason: 'the environment failed: docker down',
  },
  {
    name: 'verdict_wait · person',
    gate: false,
    kind: 'verdict_wait',
    cause: { kind: 'person', code: 'verdict_wait' },
    allowed: ['verdict', 'redo'],
    reason: 'waits for a verdict',
    blockKind: 'human',
  },
  {
    name: 'ask_wait · person',
    gate: false,
    kind: 'ask_wait',
    cause: { kind: 'person', code: 'ask_wait' },
    allowed: ['ask_answer', 'redo'],
    reason: 'waits for an answer',
    blockKind: 'human',
  },
  {
    name: 'stop_point · person',
    gate: false,
    kind: 'stop_point',
    cause: { kind: 'person', code: 'detailed_design' },
    allowed: ['stop_release', 'redo'],
    reason: 'waits at its stop point',
    blockKind: 'human',
  },
  {
    name: 'preview_wait · system',
    gate: false,
    kind: 'preview_wait',
    cause: { kind: 'system', code: 'preview_wait' },
    allowed: ['preview_available', 'redo'],
    reason: 'waits for a preview',
    blockKind: 'human',
  },
];

function blockedCr(row: ParkRow): ChangeRequestFacts {
  const records = row.gate
    ? [
        recordFacts('design_review_l2', 'default-cr-3--design_review_l2/cycle-3', {
          cycle: 3,
          startedAt: at(20),
          status: 'failed',
          errorMessage: row.reason,
        }),
      ]
    : [
        recordFacts('solution_architect', 'default-cr-2--solution_architect/cycle-1', {
          startedAt: at(20),
          status: 'failed',
          errorMessage: row.reason,
        }),
      ];
  const cr = crFacts({ id: CR_ID, status: 'blocked', records });
  cr.parks = [
    ...(row.ranOutOfCycles === true
      ? [
          eventRow(cr.id, 'cr.gate.max_cycles', at(25), {
            producer: 'solution_architect',
            passed: false,
          }),
        ]
      : []),
    eventRow(cr.id, 'cr.blocked', at(26), {
      stepIndex: row.gate ? 3 : 2,
      activityType: row.gate ? null : 'solution_architect',
      blockKind: row.blockKind ?? 'error',
      reason: row.reason,
      ...(row.gate ? { gate: { phaseId: null, producer: 'solution_architect' } } : {}),
    }),
  ];
  return cr;
}

// The fixture's projection with the park the workflow would have written.
function parked(row: ParkRow) {
  const cr = blockedCr(row);
  const fixture = materializeCrFixture({
    crId: cr.id,
    status: cr.status,
    definition: cr.definition,
    records: cr.records,
    phases: cr.phases,
    tickets: cr.tickets,
    events: cr.parks,
    updatedAt: cr.startedAt ?? cr.createdAt,
    completedAt: cr.completedAt,
    prUrl: cr.prUrl,
  });
  const { state } = fixture.projection;
  const park = state.park;
  if (park === null) throw new Error(`${row.name}: the fixture made no park`);
  state.park = {
    ...park,
    kind: row.kind,
    cause: row.cause,
    allowedInputs: [...row.allowed],
    ...(row.exhaustedBudget === undefined ? {} : { exhaustedBudget: row.exhaustedBudget }),
  };
  const view = projectionStatus(fixture.projection, fixture.definition, {
    reason: { reason: row.reason },
  });
  return { cr: { ...cr, projection: fixture.projection }, view, records: cr.records };
}

function ruleFacts(row: ParkRow): { rule: RuleFacts; view: ReturnType<typeof parked>['view'] } {
  const { cr, view } = parked(row);
  return {
    view,
    rule: {
      cr,
      now: at(30),
      step: currentStep(cr, NAMES, undefined, view),
      park: view.park,
      health: { stuck: false, attempt: 1, reason: null, pending: null, runId: null },
      holdingCheck: null,
      names: NAMES,
      thresholds: {
        quietAfterMs: 10 * MIN,
        notPickedUpAfterMs: 2 * MIN,
        waitOverdueMs: 72 * 60 * MIN,
      },
    },
  };
}

const byName = (a: string, b: string): number => a.localeCompare(b);

const STATUS_OF = new Map<InFlightState, InFlightChangeRequest['status']>([
  ['paused', 'paused'],
  ['done', 'completed'],
]);

function item(state: InFlightState, attention: Attention | null): InFlightChangeRequest {
  return {
    projection: { generation: 0, seq: 1, updatedAt: new Date(0).toISOString() },
    id: CR_ID,
    number: 12,
    displayNumber: 'CR-12',
    repositoryId: '55555555-5555-4555-8555-555555555555',
    title: 'Add the thing',
    status: STATUS_OF.get(state) ?? 'blocked',
    station: 'design',
    step: { activityType: 'solution_architect', label: 'Design' },
    state,
    attention,
    since: '2026-10-15T10:00:00.000Z',
    enteredAt: '2026-10-15T09:00:00.000Z',
    lastProgressAt: null,
    slow: null,
    stationSteps: [],
    history: [],
    holder: null,
    costUsd: null,
    done:
      state === 'done'
        ? { merged: true, prUrl: 'https://example.test/pr/1', mergeSha: 'abc', at: 'x' }
        : null,
    areas: { declared: [], changed: [], unclaimed: 0 },
    basis: { briefSha: null, baseSha: null, createdAt: 'x', startedAt: null },
  };
}

function unblockFacts(
  row: ParkRow,
  attention: Attention | null,
  view: ReturnType<typeof parked>['view'],
): UnblockFacts {
  return {
    changeRequestId: CR_ID,
    customerId: 'customer-1',
    repositoryId: 'repo-1',
    status: 'blocked',
    attention: attention === null ? null : { kind: attention.kind, since: at(26) },
    step: {
      activityType: view.park?.activityType ?? null,
      phaseId: null,
      stepIndex: view.park?.stepIndex ?? null,
    },
    park:
      view.park === null
        ? null
        : {
            eventId: view.park.eventId,
            at: view.park.at,
            cause: view.park.cause ?? null,
            blockKind: view.park.blockKind,
            reason: view.park.reason,
            stepIndex: view.park.stepIndex,
            phaseId: view.park.phaseId,
            activityType: view.park.activityType,
            gate: view.park.gate !== null,
            ranOutOfCycles: view.park.ranOutOfCycles,
            interruptResumes: 0,
            ownCause: view.state.park?.cause ?? null,
          },
    failure: null,
    steppedIn: row.kind === 'stepped_in',
    personTouch: null,
    provider: { cooling: null, degraded: null },
    parkActedBy: null,
  };
}

const ACT_TOOLS = ['resume_cr', 'retry_step', ...GATED_TOOL_NAMES];

// The park subject's offers for the row, as the composition root's reader would read it: a gate's
// redo from its producer, a step's from itself, dropping 45 commits (CR-21's).
const PARK = parkSubject(
  { read: () => Promise.resolve(null) },
  {
    currentVersion: () => Promise.resolve(null),
    resume: () => Promise.resolve({ status: 'done', says: '' }),
    resumeEffect: () => Promise.resolve('not_done'),
    override: () => Promise.resolve({ status: 'done', says: '' }),
    grantRounds: () => Promise.resolve({ status: 'done', says: '' }),
    decideFinding: () => Promise.resolve({ status: 'done', says: '' }),
    findingEffect: () => Promise.resolve('not_done'),
    carryOn: () => Promise.resolve({ status: 'done', says: '' }),
    redo: () => Promise.resolve({ status: 'done', says: '' }),
    release: () => Promise.resolve({ status: 'done', says: '' }),
  },
);

function offersOf(row: ParkRow, view: ReturnType<typeof parked>['view']) {
  const park = view.state.park;
  if (park === null) return [];
  const redo = row.allowed.includes('redo')
    ? {
        activityType: 'solution_architect',
        phaseId: null,
        label: 'Solution architect',
        drops: 'It redoes from Solution architect and drops 45 commits.',
      }
    : null;
  const gate = row.gate
    ? { producer: 'solution_architect', phaseId: null, stepIndex: 3, closer: false }
    : null;
  return buildOffers(PARK, CR_ID, {
    state: {
      changeRequestId: CR_ID,
      generation: 1,
      park,
      gate,
      redo,
      stepInId: row.kind === 'stepped_in' ? 'si-1' : null,
    },
    version: 'v',
  });
}

function parkAnswers(row: ParkRow) {
  const { rule, view } = ruleFacts(row);
  const outcome = decide(rule);
  const attention = outcome.attention;
  const offers = offersOf(row, view);
  const facts = factsOf(item(outcome.state, attention), { causeOffers: offers });
  const problem = problemOf({ view, records: [], baseConflict: null });
  const classified = classify(unblockFacts(row, attention, view));
  return {
    park: {
      kind: row.kind,
      cause: `${row.cause.kind}:${row.cause.code}`,
      allowedInputs: row.allowed,
    },
    inFlight: {
      state: outcome.state,
      attention: attention?.kind ?? null,
      // Whose offers its actions are (_plans/next-actions.md 8.1): the subject its cause waits on.
      subject:
        subjectOfCause({ id: CR_ID, status: 'blocked', attention } as InFlightChangeRequest)
          ?.type ?? null,
    },
    offers: offers.map(
      (o) =>
        `${o.kind} "${o.label}"${o.primary ? ' primary' : ''}${o.consequence.drops === null ? '' : ' drops'}`,
    ),
    facts: {
      tool: facts.nextAction.tool,
      also: facts.nextAction.also,
      says: facts.nextAction.says,
      link: facts.nextAction.link,
    },
    problem: problem === null ? null : { kind: problem.kind, overridable: problem.overridable },
    unblock: isNotMine(classified)
      ? { notMine: classified.notMine }
      : { class: classified.class, ladder: rowOf(classified.class).ladder },
    policy: Object.fromEntries(
      ACT_TOOLS.map((tool) => {
        const verdict = policyOf(tool, {
          cr: facts,
          resume: { owned: false, clear: false, reasons: [] },
        });
        return [tool, verdict.decision];
      }),
    ),
  };
}

describe('next-actions baseline — the parks', () => {
  it('covers every park kind the workflow makes', async () => {
    const kinds = new Set(PARKS.map((p) => p.kind));
    const { CR_PARK_KINDS } = await import('@rogo/api-schemas');
    expect([...kinds].toSorted(byName)).toEqual([...CR_PARK_KINDS].toSorted(byName));
  });

  it("records each park's offers whole, for the web's half to show", async () => {
    const offers = Object.fromEntries(
      PARKS.map((row) => [row.name, offersOf(row, ruleFacts(row).view)]),
    );
    await expect(`${JSON.stringify(offers, null, 2)}\n`).toMatchFileSnapshot(
      `${FIXTURES}/cr-park-offers.json`,
    );
  });

  it('answers as recorded', async () => {
    const answers = Object.fromEntries(PARKS.map((row) => [row.name, parkAnswers(row)]));
    await expect(`${JSON.stringify(answers, null, 2)}\n`).toMatchFileSnapshot(
      `${FIXTURES}/cr-parks.json`,
    );
  });
});

// ── the attentions with no park, and the states with none ───────────────────

const TICKET = '22222222-2222-4222-8222-222222222222';
const ticket = (
  kind: 'ticket_review' | 'ticket_task' | 'ticket_session' | 'ticket_editor' | 'ticket_ask',
): Attention => ({
  kind,
  ticketId: TICKET,
  activityType: 'design_review',
  href: `/change-requests/${CR_ID}?step=design_review`,
  editorHref: kind === 'ticket_editor' ? 'vscode://rogo/open' : null,
});

const ATTENTIONS: { name: string; state: InFlightState; attention: Attention | null }[] = [
  { name: 'ticket_review', state: 'yours', attention: ticket('ticket_review') },
  { name: 'ticket_task', state: 'yours', attention: ticket('ticket_task') },
  { name: 'ticket_session', state: 'yours', attention: ticket('ticket_session') },
  { name: 'ticket_editor', state: 'yours', attention: ticket('ticket_editor') },
  { name: 'ticket_ask', state: 'yours', attention: ticket('ticket_ask') },
  { name: 'draft_ready', state: 'yours', attention: { kind: 'draft_ready' } },
  {
    name: 'after_ended',
    state: 'stuck',
    attention: {
      kind: 'after_ended',
      ended: [
        {
          kind: 'change_request',
          id: '44444444-4444-4444-8444-444444444444',
          displayNumber: 'CR-9',
          status: 'failed',
          endedAt: '2026-10-14T00:00:00.000Z',
        },
      ],
    },
  },
  {
    name: 'quiet',
    state: 'stuck',
    attention: { kind: 'quiet', quietForMs: 30 * MIN, correlationId: 'corr-1' },
  },
  {
    name: 'not_picked_up',
    state: 'stuck',
    attention: { kind: 'not_picked_up', waitingForMs: 10 * MIN },
  },
  {
    name: 'cannot_replay',
    state: 'stuck',
    attention: { kind: 'cannot_replay', reason: 'nondeterminism' },
  },
  {
    name: 'paused_long',
    state: 'stuck',
    attention: { kind: 'paused_long', pausedForMs: 3 * 60 * MIN },
  },
  {
    name: 'stepped_in',
    state: 'yours',
    attention: {
      kind: 'stepped_in',
      stepInId: 'si-1',
      by: 'person-1',
      since: '2026-10-15T10:00:00.000Z',
      conversationId: null,
    },
  },
  {
    name: 'stepped_in_long',
    state: 'stuck',
    attention: {
      kind: 'stepped_in_long',
      stepInId: 'si-1',
      by: 'person-1',
      steppedInForMs: 5 * 60 * MIN,
      conversationId: null,
    },
  },
  { name: 'moving', state: 'moving', attention: null },
  { name: 'queued', state: 'queued', attention: null },
  { name: 'held', state: 'held', attention: null },
  { name: 'paused by a person', state: 'paused', attention: null },
  { name: 'done', state: 'done', attention: null },
];

// The ticket's or ask's offers for an attention that names one (_plans/next-actions.md 5.2).
const ROLE_OF: Record<string, TicketRole> = {
  ticket_review: 'review',
  ticket_task: 'task',
  ticket_session: 'session',
  ticket_editor: 'editor',
};

function ticketOffersOf(attention: Attention | null) {
  if (attention === null || !('ticketId' in attention)) return [];
  const pageHref = `/change-requests/${CR_ID}?step=design_review`;
  if (attention.kind === 'ticket_ask')
    return buildOffers(askSubject(), attention.ticketId, {
      state: {
        ticketId: attention.ticketId,
        changeRequestId: CR_ID,
        askId: 'ask-1',
        activityType: 'design_review',
        pageHref,
      },
      version: 'v',
    });
  const role = ROLE_OF[attention.kind];
  if (role === undefined) return [];
  return buildOffers(ticketSubject(), attention.ticketId, {
    state: {
      ticketId: attention.ticketId,
      changeRequestId: CR_ID,
      activityType: 'design_review',
      role,
      pageHref,
    },
    version: 'v',
  });
}

describe('next-actions baseline — the attentions and states', () => {
  it('answers as recorded', async () => {
    const answers = Object.fromEntries(
      ATTENTIONS.map(({ name, state, attention }) => {
        const offers = ticketOffersOf(attention);
        const facts = factsOf(item(state, attention), { causeOffers: offers });
        return [
          name,
          {
            offers: offers.map((o) => `${o.kind} "${o.label}"${o.primary ? ' primary' : ''}`),
            tool: facts.nextAction.tool,
            also: facts.nextAction.also,
            says: facts.nextAction.says,
            link: facts.nextAction.link,
            signal: signalCauseOf(facts)?.signal ?? null,
            policy: Object.fromEntries(
              ACT_TOOLS.map((tool) => [
                tool,
                policyOf(tool, { cr: facts, resume: { owned: true, clear: true, reasons: [] } })
                  .decision,
              ]),
            ),
          },
        ];
      }),
    );
    await expect(`${JSON.stringify(answers, null, 2)}\n`).toMatchFileSnapshot(
      `${FIXTURES}/attentions.json`,
    );
  });
});

// ── the Dispatcher's findings ───────────────────────────────────────────────

describe('next-actions baseline — the Dispatcher', () => {
  it('offers every finding proposal kind as recorded', async () => {
    const other = '33333333-3333-4333-8333-333333333333';
    const cr = { id: CR_ID, displayNumber: 'CR-1' };
    const otherCr = { id: other, displayNumber: 'CR-2' };
    const permission = {
      earlierChangeRequestId: other,
      laterChangeRequestId: CR_ID,
      declared: ['payments'],
    };
    const judgement = { id: 'judgement-1', redo: null };
    // Each proposal in the finding that makes it; only the facts its offers read.
    const findings = [
      [
        'start',
        {
          of: 'next',
          item: {
            kind: 'ready',
            changeRequest: cr,
            waitsFor: [],
            proposes: { kind: 'start', changeRequestId: CR_ID, workItemId: null },
          },
        },
      ],
      [
        'start, held',
        {
          of: 'next',
          item: {
            kind: 'ready',
            changeRequest: cr,
            waitsFor: [{ permission }],
            proposes: { kind: 'start', changeRequestId: CR_ID, workItemId: 'wi-1' },
          },
        },
      ],
      [
        'release',
        {
          of: 'next',
          item: {
            kind: 'ready_to_build',
            changeRequest: cr,
            proposes: { kind: 'release', changeRequestId: CR_ID },
            redo: {
              kind: 'redo',
              changeRequestId: CR_ID,
              step: 'detailed_design',
              from: 'judgement-1',
              note: null,
            },
          },
        },
      ],
      [
        'pause',
        {
          of: 'overlap',
          item: {
            a: otherCr,
            b: cr,
            proposes: { kind: 'pause', changeRequestId: CR_ID },
            permission,
          },
        },
      ],
      [
        'order',
        {
          of: 'overlap',
          item: {
            a: otherCr,
            b: cr,
            proposes: {
              kind: 'order',
              workItemDisplay: 'WI-7',
              laterChangeRequestId: CR_ID,
              earlierChangeRequestId: other,
            },
            permission: null,
          },
        },
      ],
      [
        'redo',
        {
          of: 'out_of_date',
          item: {
            kind: 'landed',
            changeRequest: cr,
            judgement,
            proposes: {
              kind: 'redo',
              changeRequestId: CR_ID,
              step: 'detailed_design',
              from: 'judgement-1',
              note: null,
            },
          },
        },
      ],
      [
        'redo with the note',
        {
          of: 'out_of_date',
          item: {
            kind: 'plan_moved',
            changeRequest: cr,
            proposes: {
              kind: 'redo',
              changeRequestId: CR_ID,
              step: null,
              from: null,
              note: 'what landed',
            },
          },
        },
      ],
      [
        'rework',
        {
          of: 'out_of_date',
          item: {
            kind: 'landed',
            changeRequest: cr,
            judgement,
            proposes: { kind: 'rework_plan', epicDisplay: 'EP-2', judgementId: 'judgement-1' },
          },
        },
      ],
      [
        'edit the brief',
        {
          of: 'next',
          item: {
            kind: 'ready_out_of_date',
            changeRequest: cr,
            judgement,
            proposes: { kind: 'start', changeRequestId: CR_ID, workItemId: null },
            advice: { kind: 'edit_brief', changeRequestId: CR_ID },
          },
        },
      ],
      [
        'edit functional areas',
        {
          of: 'out_of_date',
          item: {
            kind: 'functional_area_gone',
            changeRequest: cr,
            proposes: { kind: 'edit_functional_areas', changeRequestId: CR_ID },
          },
        },
      ],
      [
        'start intake',
        {
          of: 'next',
          item: {
            kind: 'start_intake',
            proposes: { kind: 'start_intake', workItemDisplay: 'WI-7' },
          },
        },
      ],
    ] as const;
    const registration = findingSubject();
    const offers = findings.map(([name, finding]) => ({
      name,
      offers: buildOffers(registration, 'customer-1:key', {
        state: { customerId: 'customer-1', key: 'key', finding: finding as unknown as Finding },
        version: 'v',
      }).map((offer) => ({
        kind: offer.kind,
        mode: offer.mode,
        label: offer.label,
        ...(offer.mode === 'navigate' && {
          href: offer.href.replaceAll(CR_ID, '<cr>').replaceAll(other, '<other>'),
        }),
      })),
    }));
    await expect(`${JSON.stringify(offers, null, 2)}\n`).toMatchFileSnapshot(
      `${FIXTURES}/dispatch.json`,
    );
  });
});

// ── intakes ─────────────────────────────────────────────────────────────────

function intake(
  status: string,
  over: { verdict?: string | null; live?: boolean; ownerShape?: 'one' | 'epic' | null } = {},
): IntakeExplained {
  return {
    facts: {
      status,
      waiting: status === 'asking' ? ['q1'] : [],
      verdict: over.verdict ?? null,
      submittedVersion: 2,
    },
    kind: 'request',
    run: { live: over.live ?? false, state: over.live === true ? 'running' : 'closed' },
    verdictReason: null,
    proposedChangeRequests: 1,
    ownerShape: over.ownerShape ?? null,
    submittedAt: null,
    writesSinceSubmission: [],
    questionsWaiting: [],
    failureReason: status === 'failed' ? 'boom' : null,
  } as unknown as IntakeExplained;
}

describe('next-actions baseline — intakes', () => {
  it('answers as recorded', async () => {
    const rows: [string, IntakeExplained][] = [
      ['asking', intake('asking')],
      ['reading, live', intake('reading', { live: true })],
      ['reading, not live', intake('reading')],
      ['drafting, not live', intake('drafting')],
      ['submitted, proceed', intake('submitted', { verdict: 'proceed' })],
      ['submitted, needs_epic', intake('submitted', { verdict: 'needs_epic' })],
      [
        'submitted, needs_epic, owner epic',
        intake('submitted', { verdict: 'needs_epic', ownerShape: 'epic' }),
      ],
      ['submitted, reject', intake('submitted', { verdict: 'reject' })],
      ['approving', intake('approving')],
      ['approved', intake('approved')],
      ['closed', intake('closed')],
      ['cancelled', intake('cancelled')],
      ['failed', intake('failed')],
    ];
    const answers = Object.fromEntries(rows.map(([name, row]) => [name, nextOfIntake(row)]));
    await expect(`${JSON.stringify(answers, null, 2)}\n`).toMatchFileSnapshot(
      `${FIXTURES}/intake.json`,
    );
  });
});

// ── work items ──────────────────────────────────────────────────────────────

function workItem(over: Partial<WorkItemFacts>): WorkItemFacts {
  return {
    id: 'wi-1',
    customerId: 'customer-1',
    kind: 'request',
    number: 7,
    displayNumber: 'R-7',
    title: 'The thing',
    status: 'todo',
    cancelReason: null,
    updatedAt: '2026-11-10T09:00:00.000Z',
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

describe('next-actions baseline — work items', () => {
  it('answers as recorded', async () => {
    const line = { id: 'd1', text: 'It works.' };
    const rows: [string, WorkItemFacts][] = [
      ['done', workItem({ status: 'done' })],
      ['canceled', workItem({ status: 'canceled' })],
      ['ready to close, all covered', workItem({ readyToClose: true })],
      ['ready to close, a line uncovered', workItem({ readyToClose: true, uncovered: [line] })],
      ['no change request', workItem({})],
      ['an initiative with none', workItem({ kind: 'initiative', displayNumber: 'I-7' })],
    ];
    const answers = Object.fromEntries(rows.map(([name, row]) => [name, itemNext(row)]));
    await expect(`${JSON.stringify(answers, null, 2)}\n`).toMatchFileSnapshot(
      `${FIXTURES}/work-items.json`,
    );
  });
});
