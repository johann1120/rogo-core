// `unblock_cr`'s facts, composed from the ports that already hold them
// (_plans/dispatcher-keeps-work-moving.md 3.2): no read of its own. The root wires it with the
// running ports (`portUnblockFactsDeps`) and the system status' degraded routes.
//
//   - the change request's state view, its park and the step's interrupt counter, its scope and
//     the cause chains of its records — park triage's `IParkFacts`, which the page's problem reads;
//   - the in-flight attention rules' cause and since when — `PipelineView.states`, the one
//     derivation the Dashboard and the CR page read;
//   - the failed record's typed class, attempt and last refused submit — the activity records;
//   - a subscription cooling down — the subscription store, every one, as park triage's automatic
//     Resume reads it (which provider a step runs on is not known here, so any cooldown holds);
//   - what a person did since: a redo they asked, an `unblock_cr` act of theirs;
//   - whether park triage's automatic Resume acted on this park already — its action records.

import type { Attention } from '@rogo/api-schemas';
import type { ISubscriptionStore } from '../../../models/core/ports/SubscriptionStore.port.js';
import { getSubscriptionStore } from '../../../models/core/ports/SubscriptionStore.port.js';
import { causeChainOf, innermostEvidenceOf } from '../agent-interface/attempt.js';
import type { IDecisionActions } from '../decide/act/ports/DecisionActions.port.js';
import { getDecisionActions } from '../decide/act/ports/DecisionActions.port.js';
import type { IParkFacts } from '../decide/ports/ParkFacts.port.js';
import { getParkFacts } from '../decide/ports/ParkFacts.port.js';
import type { ActivityRecordRow } from '../domain/activity-record.js';
import type { IActivityRecordRepository } from '../ports/ActivityRecordRepository.port.js';
import { getActivityRecordRepository } from '../ports/ActivityRecordRepository.port.js';
import type { PipelineView } from '../ports/PipelineView.port.js';
import { getPipelineView } from '../ports/PipelineView.port.js';
import type { IRedoRequests } from '../ports/RedoRequests.port.js';
import { getRedoRequests } from '../ports/RedoRequests.port.js';
import type {
  IUnblockFacts,
  IUnblockHistory,
  UnblockFacts,
  UnblockFailure,
  UnblockPark,
} from '../ports/Unblock.port.js';

export interface UnblockFactsDeps {
  readonly parks: Pick<IParkFacts, 'of'>;
  readonly pipeline: Pick<PipelineView, 'states'>;
  readonly records: Pick<IActivityRecordRepository, 'listForChangeRequest'>;
  readonly subscriptions: Pick<ISubscriptionStore, 'list'>;
  readonly redos: Pick<IRedoRequests, 'list'>;
  readonly decisionActions: Pick<IDecisionActions, 'forChangeRequest'>;
  readonly history: Pick<IUnblockHistory, 'of'>;
  // A model route the system status reports degraded, in words; null when none is.
  readonly degraded: () => Promise<string | null>;
  readonly now?: () => Date;
}

// The running ports; the history and the degraded routes are the root's.
export function portUnblockFactsDeps(
  history: Pick<IUnblockHistory, 'of'>,
  degraded: () => Promise<string | null>,
): UnblockFactsDeps {
  return {
    parks: getParkFacts(),
    pipeline: getPipelineView(),
    records: getActivityRecordRepository(),
    subscriptions: getSubscriptionStore(),
    redos: getRedoRequests(),
    decisionActions: getDecisionActions(),
    history,
    degraded,
  };
}

const isPerson = (by: string): boolean => !by.startsWith('system:');

function failedOf(record: ActivityRecordRow): boolean {
  return (
    record.errorMessage !== null ||
    (record.failureClass ?? null) !== null ||
    (record.deliveryError ?? null) !== null
  );
}

export class CoreUnblockFacts implements IUnblockFacts {
  constructor(private readonly deps: UnblockFactsDeps) {}

  async of(changeRequestId: string): Promise<UnblockFacts | null> {
    const facts = await this.deps.parks.of(changeRequestId);
    if (facts === null) return null;
    const { view } = facts;
    const [states, records, subscriptions, redos, actions, entries, degraded] = await Promise.all([
      this.deps.pipeline.states([changeRequestId]),
      this.deps.records.listForChangeRequest(changeRequestId),
      this.deps.subscriptions.list(),
      this.deps.redos.list(changeRequestId),
      this.deps.decisionActions.forChangeRequest(changeRequestId),
      this.deps.history.of(changeRequestId, { limit: 50 }),
      this.deps.degraded(),
    ]);
    const state = states.get(changeRequestId);
    const attention: Attention | null = state?.attention ?? null;
    const now = (this.deps.now ?? (() => new Date()))();

    const lastPark = view.park;
    const stateKey = view.state.park?.stepKey ?? null;
    const counters =
      stateKey === null ? undefined : new Map(Object.entries(view.state.counters)).get(stateKey);
    const park: UnblockPark | null =
      lastPark === null
        ? null
        : {
            eventId: lastPark.eventId,
            at: lastPark.at,
            cause: lastPark.cause ?? null,
            blockKind: lastPark.blockKind,
            reason: lastPark.reason,
            stepIndex: lastPark.stepIndex,
            phaseId: lastPark.phaseId,
            activityType: lastPark.activityType,
            gate: lastPark.gate !== null,
            ranOutOfCycles: lastPark.ranOutOfCycles,
            interruptResumes: counters?.interruptResumes ?? 0,
            ownCause: view.state.park?.cause ?? null,
          };

    const named = attention?.kind === 'step_failed' ? (attention.failedRecord?.id ?? null) : null;
    const current = new Set(view.currentRecordIds);
    const failed =
      (named === null ? undefined : records.find((r) => r.id === named)) ??
      records
        .filter((r) => failedOf(r) && (current.size === 0 || current.has(r.id)))
        .toSorted((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
        .at(0);
    const problem =
      failed === undefined ? undefined : facts.records.find((r) => r.id === failed.id);
    const chain = causeChainOf(problem?.errorDetail);
    const failure: UnblockFailure | null =
      failed === undefined
        ? null
        : {
            recordId: failed.id,
            attemptNumber: failed.attemptNumber,
            failureClass: failed.failureClass ?? null,
            message: failed.errorMessage ?? failed.deliveryError ?? null,
            causeChain: chain?.map((entry) => entry.message) ?? [],
            evidence: innermostEvidenceOf(chain),
            lastRejection: failed.lastRejection ?? null,
            at: failed.completedAt,
          };

    const cooling = subscriptions
      .filter((s) => s.cooldown !== null && s.cooldown.until.getTime() > now.getTime())
      .map(
        (s) =>
          `${s.harness}: ${s.cooldown?.reason ?? ''} until ${s.cooldown?.until.toISOString() ?? ''}`,
      )
      .at(0);

    const touches = [
      ...redos
        .filter((r) => isPerson(r.requestedBy))
        .map((r) => ({ by: r.requestedBy, at: r.requestedAt, what: `redo ${String(r.number)}` })),
      ...entries
        .filter((e) => e.mode === 'act' && isPerson(e.by))
        .map((e) => ({ by: e.by, at: e.at, what: `unblock_cr ${e.action}` })),
    ].toSorted((a, b) => b.at.getTime() - a.at.getTime());

    const acted =
      lastPark?.eventId === null || lastPark === null
        ? undefined
        : actions.find((a) => a.parkEventId === lastPark.eventId);

    return {
      changeRequestId,
      customerId: facts.scope.customerId,
      repositoryId: facts.scope.repositoryId,
      status: view.status,
      attention:
        attention === null
          ? null
          : { kind: attention.kind, since: new Date(state?.since ?? now.toISOString()) },
      step: {
        activityType: view.currentActivityType,
        phaseId: view.currentPhaseId,
        stepIndex: view.currentStepIndex,
      },
      park,
      failure,
      steppedIn: view.steppedIn !== null,
      personTouch: touches.at(0) ?? null,
      provider: { cooling: cooling ?? null, degraded },
      parkActedBy: acted?.by ?? null,
    };
  }
}
