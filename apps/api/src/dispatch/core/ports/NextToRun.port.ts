// `next_to_run` (_plans/dispatcher-keeps-work-moving.md, Phase 2): get one held change request of a
// customer moving, or say exactly what a person must do. The Dispatcher's pass, a person in an
// editor, a bot and the UI call the same code through this port. Read mode answers what it would
// do; act mode does it — the act re-runs the read — and every answer is recorded in the change
// request's history (`ActionHistory.port.ts`).
//
// Its implementation is `next-to-run.ts` (the decision, pure, on `design-currency`) and
// `NextToRunService.ts` (the reads, the lock, the history, the acts).

import type { Viewer } from '../../../shared/core/domain/access-scope.js';
import type { ActionAuditContext } from '../../../shared/core/domain/action-audit.js';
import type { DesignStep } from '../design-currency/currency.js';
import type { RedoStage } from '../design-currency/stage.js';
import type { HistoryEntry } from './ActionHistory.port.js';

// Where a held change request stands.
export type HeldState = 'held_draft' | 'stop_point' | 'paused';

// One thing it waits on, classified in code (2.3).
export type NextBlocker =
  // Ended or merged: no longer holds it.
  | { readonly kind: 'cleared'; readonly changeRequestId: string }
  // Work the Dispatcher paused: not running, so it is followed to its root.
  | { readonly kind: 'only_paused'; readonly changeRequestId: string }
  // Work running now: the candidate waits for it.
  | { readonly kind: 'running'; readonly changeRequestId: string }
  // A person's pause or a park on a person: skipped, not a stop.
  | { readonly kind: 'person_owned'; readonly changeRequestId: string }
  // Work that is stuck: `unblock_cr` acts on it, or a person does (no run moves it by itself).
  | { readonly kind: 'stuck'; readonly changeRequestId: string }
  | { readonly kind: 'code_map_invalid' }
  | { readonly kind: 'out_of_date'; readonly why: string }
  | { readonly kind: 'implementation_cap' }
  | { readonly kind: 'no_score' | 'overlap_degree' | 'predecessor_wait' | 'predecessor_ended' };

export type NextAction =
  | { readonly kind: 'start' }
  | { readonly kind: 'release' }
  | { readonly kind: 'resume' }
  | {
      readonly kind: 'redo';
      readonly step: DesignStep;
      readonly why: string;
      readonly note: string | null;
      // The once-per-landed-head key (`redoKeyOf`).
      readonly key: string;
      readonly stage: RedoStage;
    }
  // Its root is another held change request: that one is what moves.
  | { readonly kind: 'follow'; readonly rootId: string }
  // Nothing to do now, and nothing is wrong: the judge runs next pass, running work merges.
  | { readonly kind: 'wait'; readonly why: string }
  // A person must act; `personAction` names what.
  | { readonly kind: 'escalate'; readonly why: string; readonly personAction: string };

export interface NextCandidate {
  readonly changeRequestId: string;
  readonly display: string;
  readonly state: HeldState;
  readonly blockers: readonly NextBlocker[];
  readonly action: NextAction;
  // The act may not be sent alone: a redo once code is committed (2.5) needs a person's approval.
  readonly approvalNeeded: boolean;
  readonly why: string;
  // This change request's history, newest first (2.7).
  readonly history: readonly HistoryEntry[];
}

export type NextToRunMode = 'read' | 'act';

export interface NextToRunResult {
  readonly customerId: string;
  readonly mode: NextToRunMode;
  // Every held change request, roots first.
  readonly candidates: readonly NextCandidate[];
  // The one chosen to move: the first root whose action can be sent; null when none can.
  readonly chosen: string | null;
  // The first root whose act needs a person's approval (a redo once code is committed, 2.5): what
  // an approved act sends; null when none waits on one.
  readonly awaitingApproval: string | null;
  // What it did (act mode), or would do (read mode), in words.
  readonly summary: string;
  // Act mode: what came of the act; null when nothing was sent.
  readonly acted: {
    readonly changeRequestId: string;
    readonly action: NextAction['kind'];
    readonly outcome: 'done' | 'refused' | 'failed';
    readonly reason: string | null;
  } | null;
  // Act mode: nothing was sent because the switch is off, no new work may start, or another
  // evaluation holds the customer's acting lock.
  readonly heldBy: 'switched_off' | 'no_new_work' | 'lock_busy' | null;
}

export interface NextToRunOptions {
  readonly mode: NextToRunMode;
  // Who called: `system:dispatcher`, a person's actor id, a bot's.
  readonly by: string;
  // An act tool's context, carried onto the control fact.
  readonly audit?: ActionAuditContext;
  // The person whose approval this act carries (the tool's approval executor sets it): with it, a
  // root's act that needs approval (2.5) is sent when nothing can be sent alone.
  readonly approvedBy?: string | null;
}

export interface INextToRun {
  // The public entry point: takes the customer's acting lock for an act.
  run(customerId: string, options: NextToRunOptions, viewer: Viewer): Promise<NextToRunResult>;
  // The change request's customer, for a caller that holds only the change request.
  customerOf(changeRequestId: string, viewer: Viewer): Promise<string>;
}

let _impl: INextToRun | undefined;

export function registerNextToRun(impl: INextToRun): void {
  _impl = impl;
}

export function getNextToRun(): INextToRun {
  if (!_impl) throw new Error('INextToRun not wired. Call wireInfrastructurePorts() first.');
  return _impl;
}

export function resetNextToRun(): void {
  _impl = undefined;
}
