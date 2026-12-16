// What every `unblock_cr` spec builds on: a stuck change request's facts, the fakes of its ports and
// a clock. The history is dispatch's own fake (`FakeActionHistory`), passed through the narrow port
// `Unblock.port.ts` declares — the same structural fit the root relies on.

import type { FailureClass } from '@rogo/api-schemas';
import { type Logger, pino } from 'pino';

import { FakeParkResumer } from '../../../../src/change-requests/core/decide/act/ports/__fakes__/FakeParkResumer.js';
import type { IParkFacts } from '../../../../src/change-requests/core/decide/ports/ParkFacts.port.js';
import type { RedoRequest } from '../../../../src/change-requests/core/ports/RedoRequests.port.js';
import type {
  IUnblockActs,
  IUnblockHistory,
  UnblockActSent,
  UnblockFacts,
  UnblockFailure,
  UnblockPark,
} from '../../../../src/change-requests/core/ports/Unblock.port.js';
import {
  DEFAULT_UNBLOCK_CONFIG,
  type UnblockConfig,
} from '../../../../src/change-requests/core/unblock/config.js';
import { UnblockService } from '../../../../src/change-requests/core/unblock/UnblockService.js';
import { FakeActionHistory } from '../../../../src/dispatch/core/ports/__fakes__/FakeActionHistory.js';

export const CR = 'cr-1';
export const CUSTOMER = 'customer-1';
export const T0 = new Date('2026-11-05T10:00:00.000Z');
export const MIN = 60_000;

export const INFRA: FailureClass = {
  kind: 'infrastructure',
  source: 'provider_unavailable',
  detail: 'unreachable',
};

export function park(over: Partial<UnblockPark> = {}): UnblockPark {
  return {
    eventId: 'cr-wf-1:41',
    at: T0,
    cause: null,
    blockKind: 'error',
    reason: 'developer failed: connect ECONNREFUSED 10.0.0.4:443',
    stepIndex: 4,
    phaseId: null,
    activityType: 'developer',
    gate: false,
    ranOutOfCycles: false,
    interruptResumes: 0,
    ...over,
  };
}

export function failure(
  failureClass: FailureClass | null = INFRA,
  over: Partial<UnblockFailure> = {},
): UnblockFailure {
  return {
    recordId: 'rec-1',
    attemptNumber: 1,
    failureClass,
    message: 'developer failed: connect ECONNREFUSED 10.0.0.4:443',
    causeChain: ['connect ECONNREFUSED 10.0.0.4:443'],
    evidence: null,
    lastRejection: null,
    at: T0,
    ...over,
  };
}

export function stuck(over: Partial<UnblockFacts> = {}): UnblockFacts {
  return {
    changeRequestId: CR,
    customerId: CUSTOMER,
    repositoryId: 'repo-1',
    status: 'blocked',
    attention: { kind: 'step_failed', since: T0 },
    step: { activityType: 'developer', phaseId: null, stepIndex: 4 },
    park: park(),
    failure: failure(),
    steppedIn: false,
    personTouch: null,
    provider: { cooling: null, degraded: null },
    parkActedBy: null,
    ...over,
  };
}

// The existing acts, in memory: every call, by whom; `refuse` makes the act's own checks refuse.
export class FakeUnblockActs implements IUnblockActs {
  readonly calls: { act: string; changeRequestId: string; by: string; request?: unknown }[] = [];
  refuse: string | null = null;

  private done(act: string, changeRequestId: string, by: string, request?: unknown) {
    if (this.refuse !== null) {
      return Promise.resolve<UnblockActSent>({ sent: false, refused: this.refuse });
    }
    this.calls.push({ act, changeRequestId, by, ...(request !== undefined && { request }) });
    return Promise.resolve<UnblockActSent>({ sent: true });
  }

  retryStep(id: string, request: { failedRecordId: string; feedback: string | null }, by: string) {
    return this.done('retry_step', id, by, request);
  }
  rerunStep(id: string, request: { activityType: string; phaseId: string | null }, by: string) {
    return this.done('rerun_step', id, by, request);
  }
  reconcile(id: string, by: string) {
    return this.done('reconcile', id, by);
  }
  recover(id: string, request: { cause: 'cannot_replay' | 'not_picked_up' }, by: string) {
    return this.done('recover', id, by, request);
  }
  mergeResolution(id: string, by: string) {
    return this.done('merge_resolution', id, by);
  }
}

export interface Harness {
  service: UnblockService;
  history: FakeActionHistory;
  acts: FakeUnblockActs;
  resumer: FakeParkResumer;
  clock: { now: Date };
  // What the facts read answers now; a spec moves it.
  state: { facts: UnblockFacts | null; reads: number };
  // The facts read and the park re-read, as the service holds them: a spec may wrap their `of`.
  reader: { of: (id: string) => Promise<UnblockFacts | null> };
  parks: { of: Pick<IParkFacts, 'of'>['of'] };
  // The redos asked of it, as the park re-read lists them: one asked since the park makes it stale.
  redos: RedoRequest[];
  // The service's logger (silent): a spec may spy on it.
  logger: Logger;
}

// The service over the fakes. The park re-read (`parkStaleness`) reads the same facts: blocked on
// the same park while `state.facts` says so.
export function harness(
  config: Partial<UnblockConfig> = {},
  facts: UnblockFacts | null = stuck(),
  now: Date = new Date(T0.getTime() + 10 * MIN),
): Harness {
  const clock = { now };
  const history = new FakeActionHistory(() => clock.now);
  const acts = new FakeUnblockActs();
  const resumer = new FakeParkResumer();
  const state = { facts, reads: 0 };
  const parks: { of: Pick<IParkFacts, 'of'>['of'] } = {
    of: (_id: string) => {
      const f = state.facts;
      if (f === null) return Promise.resolve(null);
      return Promise.resolve({
        view: {
          status: f.status,
          park: f.park === null ? null : { eventId: f.park.eventId, at: f.park.at },
        },
      } as unknown as Awaited<ReturnType<IParkFacts['of']>>);
    },
  };
  const reader = {
    of: (_id: string): Promise<UnblockFacts | null> => {
      state.reads += 1;
      return Promise.resolve(state.facts);
    },
  };
  const narrow: IUnblockHistory = history;
  const redos: RedoRequest[] = [];
  const logger = pino({ level: 'silent' });
  const service = new UnblockService({
    facts: { of: (id) => reader.of(id) },
    history: narrow,
    acts,
    resumer,
    parks: { of: (id) => parks.of(id) },
    redos: { list: () => Promise.resolve([...redos]) },
    decisionLog: { bySubject: () => Promise.resolve(null) },
    logger,
    config: { ...DEFAULT_UNBLOCK_CONFIG, graceMs: 0, ...config },
    now: () => clock.now,
  });
  return { service, history, acts, resumer, clock, state, reader, parks, redos, logger };
}
