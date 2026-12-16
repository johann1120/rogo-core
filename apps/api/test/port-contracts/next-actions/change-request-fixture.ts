// The change request subject's fixture (_plans/next-actions.md 8.1): a draft whose turn has come,
// one after ended work, and every attention the subject answers by a page, over faked operations
// that start a draft once per execution.

import type { CrSubjectState } from '../../../src/change-requests/core/next-actions/change-request.js';
import {
  type ChangeRequestOperations,
  changeRequestSubject,
} from '../../../src/change-requests/features/next-actions/change-request-subject.js';
import type { SubjectFixture } from './subject.contract.js';

const STATES: [string, CrSubjectState][] = [
  [
    'a draft whose turn has come',
    { kind: 'draft', changeRequestId: 'cr-ready', readiness: 'ready' },
  ],
  ['a draft after ended work', { kind: 'draft', changeRequestId: 'cr-ended', readiness: 'ended' }],
  ['a quiet step', { kind: 'quiet', changeRequestId: 'cr-quiet', activityType: 'developer' }],
  ['a run not picked up', { kind: 'not_picked_up', changeRequestId: 'cr-npu', activityType: null }],
  [
    'a workflow that cannot replay',
    { kind: 'cannot_replay', changeRequestId: 'cr-replay', activityType: 'developer' },
  ],
  [
    'a merge conflict',
    { kind: 'base_conflict', changeRequestId: 'cr-conflict', activityType: 'final_review' },
  ],
  ['a step-in', { kind: 'stepped_in', changeRequestId: 'cr-step-in', activityType: 'developer' }],
];

export function changeRequestFixture(): SubjectFixture<CrSubjectState> {
  const states = new Map(STATES.map(([, state]) => [state.changeRequestId, state]));
  const since = new Map<string, number>();
  const effects = new Map<string, number>();
  const ops: ChangeRequestOperations = {
    read: (id) => {
      const state = states.get(id);
      return Promise.resolve(
        state === undefined ? null : { state, since: String(since.get(id) ?? 0) },
      );
    },
    start: (id, { anyway }) => {
      const kind = anyway ? 'start_anyway' : 'start';
      effects.set(`${id}:${kind}`, (effects.get(`${id}:${kind}`) ?? 0) + 1);
      return Promise.resolve();
    },
  };
  return {
    registration: changeRequestSubject(ops),
    rows: STATES.map(([name, state]) => ({ name, id: state.changeRequestId })),
    advance: (id) => since.set(id, (since.get(id) ?? 0) + 1),
    effects: (id, kind) => effects.get(`${id}:${kind}`) ?? 0,
  };
}
