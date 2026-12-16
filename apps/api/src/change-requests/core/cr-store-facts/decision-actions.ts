// What a decision's answer did on its own, through the CR store (one-cr-store 6.4):
// `IDecisionActions`, the port the park's auto-resume records and settles through, kept as it was,
// over `doc.decisionActions`. The action is the change request's fact — at most one per decision
// and per (purpose, action key), the rule's — while the decision itself stays in the decision
// log (`change_requests.model_decisions`), which spans change requests and outlives them. The
// decision an action names is read from the log before the action is applied: one of this change
// request and purpose, or `no_decision`.

import type { CrViewDecisionAction } from '@rogo/api-schemas';

import {
  actionKeyOf,
  type DecisionAction,
  type DecisionActionOutcome,
  type DecisionActionRow,
  type IDecisionActions,
  type RecordActionResult,
} from '../decide/act/ports/DecisionActions.port.js';
import type { IDecisionLog } from '../decide/ports/DecisionLog.port.js';
import { decisionActionRefusal } from '../domain/cr-store/apply-records.js';
import type { ICrStore } from '../ports/CrStore.port.js';
import { dateOf, readOwner, writeThroughStore } from './write.js';

const DETAIL_CHARS = 500;

export function decisionActionRowOf(crId: string, action: CrViewDecisionAction): DecisionActionRow {
  return {
    decisionId: action.decisionId,
    purpose: action.purpose,
    changeRequestId: crId,
    kind: action.kind,
    parkEventId: action.parkEventId,
    level: action.level,
    phaseId: action.phaseId,
    stepIndex: action.stepIndex,
    by: action.by,
    recordedAt: new Date(action.recordedAt),
    outcome: action.outcome,
    detail: action.detail,
    settledAt: dateOf(action.settledAt),
  };
}

export class CrStoreDecisionActions implements IDecisionActions {
  constructor(
    private readonly store: () => ICrStore,
    private readonly log: () => Pick<IDecisionLog, 'get'>,
  ) {}

  async record(action: DecisionAction): Promise<RecordActionResult> {
    const decision = await this.log().get(action.decisionId);
    if (
      decision?.changeRequestId !== action.changeRequestId ||
      decision.purpose !== action.purpose
    ) {
      return { recorded: false, why: 'no_decision' };
    }
    const stored = {
      decisionId: action.decisionId,
      purpose: action.purpose,
      kind: action.kind,
      parkEventId: action.parkEventId,
      level: action.level,
      phaseId: action.phaseId,
      stepIndex: action.stepIndex,
      by: action.by,
      actionKey: actionKeyOf(action),
      recordedAt: action.recordedAt.toISOString(),
      outcome: null,
      detail: null,
      settledAt: null,
    };
    const seen: { why: 'decision_acted' | 'step_acted' | null } = { why: null };
    const written = await writeThroughStore(this.store(), action.changeRequestId, (read) => {
      seen.why = decisionActionRefusal(read.view.decisionActions ?? [], stored);
      if (seen.why !== null) return null;
      return {
        change: { kind: 'decisionActionRecorded', action: stored },
        opId: `decision:${action.decisionId}:action`,
      };
    });
    if (written.applied) return { recorded: true };
    return { recorded: false, why: seen.why ?? 'no_decision' };
  }

  async settle(
    decisionId: string,
    outcome: DecisionActionOutcome,
    detail: string | null,
    at: Date,
  ): Promise<void> {
    const store = this.store();
    const owned = await readOwner(
      store,
      await store.index.holding('decisionActions', { decisionId }, { limit: 1 }),
    );
    if (owned === null) return;
    await writeThroughStore(store, owned.crId, (read) => {
      const action = read.view.decisionActions?.find((one) => one.decisionId === decisionId);
      if (action?.outcome !== null) return null;
      return {
        change: {
          kind: 'decisionActionSettled',
          decisionId,
          outcome,
          detail: detail === null ? null : detail.slice(0, DETAIL_CHARS),
          at: at.toISOString(),
        },
        opId: `decision:${decisionId}:settled`,
      };
    });
  }

  async forChangeRequest(changeRequestId: string): Promise<DecisionActionRow[]> {
    const read = await this.store().read(changeRequestId);
    return (read?.view.decisionActions ?? [])
      .toSorted((a, b) => Date.parse(a.recordedAt) - Date.parse(b.recordedAt))
      .map((action) => decisionActionRowOf(changeRequestId, action));
  }
}
