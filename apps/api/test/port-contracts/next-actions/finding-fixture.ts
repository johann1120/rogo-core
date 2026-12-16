// The Dispatcher subjects' fixture (_plans/next-actions.md 6.2, 8.1): a report with a ready draft,
// an out-of-date one and an overlap — every command a finding proposes among them — Next to run
// with a choice, and a paused change request, over faked Dispatcher operations.

import type { DispatchReport } from '@rogo/api-schemas';

import type {
  FindingState,
  NextToRunState,
  PauseState,
} from '../../../src/dispatch/core/next-actions/finding.js';
import {
  type DispatchOperations,
  findingIdOf,
  findingSubject,
  nextToRunSubject,
  pauseSubject,
} from '../../../src/dispatch/features/next-actions/finding-subject.js';
import type { SubjectFixture } from './subject.contract.js';

const CUSTOMER = '00000000-0000-4000-8000-0000000000c1';
const CR_A = '00000000-0000-4000-8000-0000000000a1';
const CR_B = '00000000-0000-4000-8000-0000000000b1';
const ref = (id: string) => ({ id, displayNumber: id === CR_A ? 'CR-1' : 'CR-2' });

function fakeDispatch() {
  let round = 1;
  const effects = new Map<string, number>();
  const effect = (key: string) => effects.set(key, (effects.get(key) ?? 0) + 1);
  const report = (): DispatchReport =>
    ({
      customerId: CUSTOMER,
      acts: false,
      evaluatedAt: `r${String(round)}`,
      // Started (or held) once it moves on: it leaves `next`.
      next:
        round > 1
          ? []
          : [
              {
                kind: 'ready',
                changeRequest: ref(CR_A),
                since: 'x',
                held: null,
                waitsFor: [],
                proposes: { kind: 'start', changeRequestId: CR_A, workItemId: null },
              },
            ],
      outOfDate: [
        {
          kind: 'plan_moved',
          key: `stale:${String(round)}`,
          changeRequest: ref(CR_B),
          version: 2,
          what: 'w',
          proposes: { kind: 'redo', changeRequestId: CR_B, step: null, from: null, note: 'w' },
        },
      ],
      overlaps: [
        {
          key: `overlap:${String(round)}`,
          a: ref(CR_A),
          b: ref(CR_B),
          proposes: { kind: 'pause', changeRequestId: CR_B },
          permission: { earlierChangeRequestId: CR_A, laterChangeRequestId: CR_B, declared: [] },
        },
      ],
      dismissed: 0,
      acted: [],
      judged: { today: 0, max: 0 },
    }) as unknown as DispatchReport;
  let paused = true;
  const ops: DispatchOperations = {
    report: () => Promise.resolve(report()),
    start: (id) => {
      effect(`start:${id}`);
      return Promise.resolve({ done: true, reason: null });
    },
    release: (id) => {
      effect(`release:${id}`);
      return Promise.resolve({ sent: true });
    },
    pause: (id) => {
      effect(`pause:${id}`);
      return Promise.resolve({ sent: true });
    },
    paused: () => Promise.resolve(paused),
    resume: (id) => {
      effect(`resume:${id}`);
      return Promise.resolve({ sent: true });
    },
    dismiss: (_customer, key) => {
      effect(`dismiss:${key}`);
      return Promise.resolve();
    },
    grant: (body) => {
      effect(`allow_together:${body.laterChangeRequestId}`);
      return Promise.resolve();
    },
    nextToRun: (_customer, mode) => {
      if (mode === 'act') effect('run_next');
      return Promise.resolve({
        chosen: round === 1 ? CR_A : CR_B,
        summary: `start ${String(round)}`,
      });
    },
  };
  return {
    ops,
    effects,
    advance: () => {
      round += 1;
      paused = false;
    },
  };
}

// A finding's effect key: what its kind sends, on what.
function findingEffect(id: string, kind: string): string {
  if (kind === 'dismiss') return `dismiss:${id.slice(id.indexOf(':') + 1)}`;
  if (kind === 'start') return `start:${CR_A}`;
  return `${kind}:${CR_B}`;
}

export function findingFixture(): SubjectFixture<FindingState> {
  const { ops, effects, advance } = fakeDispatch();
  return {
    registration: findingSubject(ops),
    rows: [
      { name: 'a ready draft', id: findingIdOf(CUSTOMER, `next:${CR_A}`) },
      { name: 'out of date', id: findingIdOf(CUSTOMER, 'stale:1') },
      { name: 'an overlap', id: findingIdOf(CUSTOMER, 'overlap:1') },
    ],
    advance: () => {
      advance();
    },
    effects: (id, kind) => effects.get(findingEffect(id, kind)) ?? 0,
  };
}

export function nextToRunFixture(): SubjectFixture<NextToRunState> {
  const { ops, effects, advance } = fakeDispatch();
  return {
    registration: nextToRunSubject(ops),
    rows: [{ name: 'a choice', id: CUSTOMER }],
    advance,
    effects: () => effects.get('run_next') ?? 0,
  };
}

export function pauseFixture(): SubjectFixture<PauseState> {
  const { ops, effects, advance } = fakeDispatch();
  return {
    registration: pauseSubject(ops),
    rows: [{ name: 'paused', id: CR_B }],
    advance,
    effects: (id) => effects.get(`resume:${id}`) ?? 0,
  };
}
