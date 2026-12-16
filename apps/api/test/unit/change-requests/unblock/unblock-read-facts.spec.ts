// `unblock_cr`'s facts, composed from the ports that hold them (`CoreUnblockFacts`): the park and
// its interrupt counter from the state view, the cause from the in-flight rules, the failed
// record's class, chain and refusal, a subscription cooling down, a person's redo and their own
// unblock act, and park triage's action on the park.

import { describe, expect, it } from 'vitest';

import type { ParkFacts } from '../../../../src/change-requests/core/decide/ports/ParkFacts.port.js';
import type { ActivityRecordRow } from '../../../../src/change-requests/core/domain/activity-record.js';
import { CoreUnblockFacts } from '../../../../src/change-requests/core/unblock/read-facts.js';
import { FakeActionHistory } from '../../../../src/dispatch/core/ports/__fakes__/FakeActionHistory.js';
import { CR, INFRA, T0 } from './_helpers.js';

const PARKED_AT = T0;
const LATER = new Date(T0.getTime() + 60_000);

function parkFacts(): ParkFacts {
  return {
    view: {
      status: 'blocked',
      park: {
        eventId: 'cr-wf-1:41',
        at: PARKED_AT,
        blockKind: 'error',
        reason: 'developer failed',
        stepIndex: 4,
        activityType: 'developer',
        phaseId: null,
        gate: null,
        ranOutOfCycles: false,
        cause: 'interrupted',
      },
      state: {
        park: { stepKey: 'cr/developer' },
        counters: { 'cr/developer': { interruptResumes: 1 } },
      },
      currentRecordIds: ['rec-2'],
      currentActivityType: 'developer',
      currentPhaseId: null,
      currentStepIndex: 4,
      steppedIn: null,
    },
    changeRequest: { id: CR, status: 'blocked', title: 't', requirements: null },
    scope: { clientId: null, customerId: 'customer-1', repositoryId: 'repo-1' },
    events: [],
    records: [
      {
        id: 'rec-2',
        phaseId: null,
        activityType: 'developer',
        status: 'failed',
        errorDetail: [
          { name: 'Error', message: 'step failed' },
          { name: 'ProviderUnavailableError', message: 'ECONNRESET', evidence: 'reply: <html>' },
        ],
        createdAt: T0,
      },
    ],
    definition: null,
    phases: [],
  } as unknown as ParkFacts;
}

function record(over: Partial<ActivityRecordRow>): ActivityRecordRow {
  return {
    id: 'rec-1',
    changeRequestId: CR,
    phaseId: null,
    activityType: 'developer',
    agentId: null,
    status: 'failed',
    attemptNumber: 1,
    maxAttempts: 3,
    inputData: null,
    outputData: null,
    errorMessage: 'step failed',
    correlationId: null,
    startedAt: T0,
    completedAt: T0,
    createdAt: T0,
    updatedAt: T0,
    ...over,
  };
}

describe('CoreUnblockFacts', () => {
  it('composes the park, the cause, the failure, the provider and what a person did', async () => {
    const history = new FakeActionHistory(() => LATER);
    await history.record({
      customerId: 'customer-1',
      changeRequestId: CR,
      service: 'unblock_cr',
      mode: 'act',
      action: 'retry_step',
      reason: null,
      by: 'person-2',
      outcome: 'done',
    });
    const reader = new CoreUnblockFacts({
      parks: { of: () => Promise.resolve(parkFacts()) },
      pipeline: {
        states: () =>
          Promise.resolve(
            new Map([
              [
                CR,
                {
                  state: 'stuck' as const,
                  attention: {
                    kind: 'step_failed' as const,
                    reason: 'developer failed',
                    failedRecord: { id: 'rec-2', attemptNumber: 2, failureClass: INFRA },
                    actions: [],
                  },
                  since: PARKED_AT.toISOString(),
                },
              ],
            ]),
          ),
      },
      records: {
        listForChangeRequest: () =>
          Promise.resolve([
            record({ id: 'rec-1', createdAt: new Date(0) }),
            record({
              id: 'rec-2',
              attemptNumber: 2,
              failureClass: INFRA,
              lastRejection: 'no such step',
            }),
          ]),
      },
      subscriptions: {
        list: () =>
          Promise.resolve([
            {
              harness: 'claude_code',
              cooldown: {
                until: new Date(T0.getTime() + 3_600_000),
                reason: 'rate_limited',
                model: null,
              },
            },
          ] as never),
      },
      redos: {
        list: () =>
          Promise.resolve([
            { number: 2, requestedBy: 'person-1', requestedAt: T0 },
            { number: 3, requestedBy: 'system:dispatcher', requestedAt: LATER },
          ] as never),
      },
      decisionActions: {
        forChangeRequest: () =>
          Promise.resolve([{ parkEventId: 'cr-wf-1:41', by: 'system:decisions' }] as never),
      },
      history,
      degraded: () => Promise.resolve(null),
      now: () => T0,
    });
    const facts = await reader.of(CR);
    expect(facts).toMatchObject({
      changeRequestId: CR,
      customerId: 'customer-1',
      status: 'blocked',
      attention: { kind: 'step_failed', since: PARKED_AT },
      step: { activityType: 'developer', phaseId: null, stepIndex: 4 },
      park: { eventId: 'cr-wf-1:41', cause: 'interrupted', gate: false, interruptResumes: 1 },
      failure: {
        recordId: 'rec-2',
        attemptNumber: 2,
        failureClass: INFRA,
        causeChain: ['step failed', 'ECONNRESET'],
        evidence: 'reply: <html>',
        lastRejection: 'no such step',
      },
      provider: { degraded: null },
      personTouch: { by: 'person-2', at: LATER, what: 'unblock_cr retry_step' },
      parkActedBy: 'system:decisions',
      steppedIn: false,
    });
    expect(facts?.provider.cooling).toContain('claude_code: rate_limited');
  });

  it('a change request that does not exist: null', async () => {
    const reader = new CoreUnblockFacts({
      parks: { of: () => Promise.resolve(null) },
    } as never);
    expect(await reader.of(CR)).toBeNull();
  });
});
