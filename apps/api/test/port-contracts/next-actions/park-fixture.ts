// The park subject's fixture (_plans/next-actions.md 4.1, 4.8): a table of parks — every kind the
// workflow makes, CR-21's not-converging gate among them — read by a fake reader, and a faked
// `ParkControl` that carries the version to the mutation boundary.

import type { CrStatePark } from '@rogo/api-schemas';

import {
  type ParkState,
  parkVersionOf,
} from '../../../src/change-requests/core/next-actions/park.js';
import type { ParkControl } from '../../../src/change-requests/core/next-actions/park-control.js';
import { parkSubject } from '../../../src/change-requests/features/next-actions/park-subject.js';
import type { SubjectFixture } from './subject.contract.js';

const work = (code: string) => ({ kind: 'work' as const, code });

// A park as the workflow makes it (`v9-workflow.ts`).
function park(
  kind: CrStatePark['kind'],
  allowedInputs: CrStatePark['allowedInputs'],
  cause: CrStatePark['cause'] = work(kind),
  extra: Partial<CrStatePark> = {},
): CrStatePark {
  return {
    id: `park-${kind}`,
    kind,
    cause,
    reasonRef: null,
    stepKey: 'default-cr-3--design_review_l2/cycle-3',
    cycle: 3,
    recordIds: [],
    since: '2026-11-10T09:00:00.000Z',
    allowedInputs,
    sourceRef: null,
    ...extra,
  };
}

const GATE = { producer: 'developer', phaseId: null, stepIndex: 8, closer: false };
const REDO = {
  activityType: 'developer',
  phaseId: null,
  label: 'Developer',
  drops: 'It redoes from Developer and drops 45 commits.',
};

export const PARK_ROWS: Record<string, Omit<ParkState, 'changeRequestId' | 'generation'>> = {
  disputed: {
    park: park(
      'gate_blocked',
      ['decide_finding', 'override', 'redo'],
      { kind: 'person', code: 'finding_decision' },
      {
        finding: {
          findingId: 'finding:review:A',
          deliveryRecordId: 'delivery',
          obligationId: 'rule#1',
          problem: 'Missing host coverage',
          toHold: 'Exercise a host-only key',
          status: 'disputed',
          response: 'Already covered by the fixture',
          reviewerReason: 'That fixture tests an item',
        },
      },
    ),
    gate: GATE,
    redo: REDO,
    stepInId: null,
  },
  'error · work': {
    park: park('error', ['resume', 'redo']),
    gate: null,
    redo: REDO,
    stepInId: null,
  },
  'error · base conflict': {
    park: park('error', ['resume', 'redo'], { kind: 'validation', code: 'base_conflict' }),
    gate: null,
    redo: REDO,
    stepInId: null,
  },
  'error · ownership stop (redo only)': {
    park: park('error', ['redo']),
    gate: null,
    redo: { ...REDO, drops: null },
    stepInId: null,
  },
  'gate_blocked · not converging (CR-21)': {
    park: park('gate_blocked', ['resume', 'override', 'redo'], {
      kind: 'person',
      code: 'not_converging',
    }),
    gate: GATE,
    redo: REDO,
    stepInId: null,
  },
  'exhausted · review': {
    park: park('exhausted', ['grant_rounds', 'override', 'redo'], work('exhausted'), {
      exhaustedBudget: 'review',
    }),
    gate: GATE,
    redo: REDO,
    stepInId: null,
  },
  'closer · readable': {
    park: park('closer', ['resume', 'override', 'redo']),
    gate: { ...GATE, closer: true },
    redo: REDO,
    stepInId: null,
  },
  'stepped_in · person': {
    park: park(
      'stepped_in',
      ['carry_on', 'redo'],
      { kind: 'person', code: 'stepped_in' },
      { sourceRef: { kind: 'step_in', id: 'si-1' } },
    ),
    gate: null,
    redo: REDO,
    stepInId: 'si-1',
  },
  'stop_point · person': {
    park: park('stop_point', ['stop_release', 'redo'], { kind: 'person', code: 'detailed_design' }),
    gate: null,
    redo: REDO,
    stepInId: null,
  },
  'verdict_wait · person': {
    park: park('verdict_wait', ['verdict', 'redo'], { kind: 'person', code: 'verdict_wait' }),
    gate: null,
    redo: REDO,
    stepInId: null,
  },
};

export function parkFixture(): SubjectFixture<ParkState> & { sent: string[] } {
  const parks = new Map<string, ParkState>();
  for (const [name, row] of Object.entries(PARK_ROWS))
    parks.set(name, { changeRequestId: name, generation: 1, ...row });
  const version = (s: ParkState) =>
    parkVersionOf({
      crId: s.changeRequestId,
      generation: s.generation,
      lifecycle: 'active',
      position: null,
      park: s.park,
      paused: false,
    });
  const effects = new Map<string, number>();
  const sent: string[] = [];
  const did = (id: string, kind: string) => {
    sent.push(`${kind} ${id}`);
    effects.set(`${id}:${kind}`, (effects.get(`${id}:${kind}`) ?? 0) + 1);
    return Promise.resolve({ status: 'done' as const, says: `${kind} sent.` });
  };
  const control: ParkControl = {
    currentVersion: (id) => {
      const state = parks.get(id);
      return Promise.resolve(state === undefined ? null : version(state));
    },
    resume: (id) => did(id, 'resume'),
    resumeEffect: () => Promise.resolve('not_done' as const),
    override: (id) => did(id, 'override'),
    grantRounds: (id) => did(id, 'grant_rounds'),
    decideFinding: (id) => did(id, 'decide_finding'),
    findingEffect: () => Promise.resolve('not_done'),
    carryOn: (stepInId) => {
      const owner = [...parks.values()].find((s) => s.stepInId === stepInId);
      return did(owner?.changeRequestId ?? stepInId, 'carry_on');
    },
    redo: (id) => did(id, 'redo'),
    release: (id) => did(id, 'stop_release'),
  };
  const reader = {
    read: (id: string) => {
      const state = parks.get(id);
      return Promise.resolve(state === undefined ? null : { state, version: version(state) });
    },
  };
  return {
    sent,
    registration: parkSubject(reader, control),
    rows: Object.keys(PARK_ROWS).map((name) => ({ name, id: name })),
    advance: (id) => {
      const state = parks.get(id);
      if (state !== undefined) parks.set(id, { ...state, generation: state.generation + 1 });
    },
    effects: (id, kind) => effects.get(`${id}:${kind}`) ?? 0,
    argsOf: (kind) => {
      if (kind === 'decide_finding')
        return {
          origin: 'finding:review:A',
          deliveryRecordId: 'delivery',
          decision: 'require_fix',
          reason: 'Only the item was covered.',
        };
      return kind === 'override' ? { reason: 'The review is wrong on this.' } : undefined;
    },
  };
}
