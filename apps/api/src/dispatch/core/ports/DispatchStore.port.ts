// What the Dispatcher keeps, schema `dispatch` (_plans/initiatives-and-epics/detailed-design-stage4.md,
// 7c, decision 5): the switch (a registry setting since settings-registry 6.1), what costs money
// (a judgement), what a person said (a dismissal) and what it did (its log). Findings are never
// stored: they are derived on every read.
//
// Overlapping work waits (_plans/functional-areas/functional-area-hierarchy.md, Phase 5): it also
// keeps what a person allowed (a permission for one pair to run together), the merges it has seen
// (what releases a hold) and the change requests it paused itself (so it resumes only those).

import type { JudgementStatus, RedoTarget } from '@rogo/api-schemas';

import type { SettingChange } from '../../../platform/core/domain/settings/setting.js';

// A verdict a judgement row can hold: the model's three answers, or why there is none.
export type StoredVerdict = Extract<
  JudgementStatus,
  'affects' | 'unaffected' | 'unsure' | 'failed' | 'no_model'
>;

export interface StoredJudgement {
  id: string;
  customerId: string;
  changeRequestId: string;
  // The basis it judged from: a sha, or `at:<iso>` for a time basis.
  sinceKey: string;
  // The newest landed commit it judged.
  headSha: string;
  sourceVersion?: string;
  verdict: StoredVerdict;
  reason: string | null;
  redo: RedoTarget | null;
  note: string | null;
  askId: string | null;
  attempts: number;
  createdAt: Date;
}

export type JudgementWrite = Omit<StoredJudgement, 'id' | 'attempts' | 'createdAt'>;
export interface JudgementSaveOptions {
  transaction?: unknown;
  attempts?: number;
  now?: Date;
}
export interface JudgementCountOptions {
  transaction?: unknown;
  legacyOnly?: boolean;
}

// `resume_interrupted`: history only. It was the Dispatcher's former rule 3, its resume of a change
// request parked because its step was interrupted (_plans/mvp-rework/01-session-resume.md, Decision
// 8), recorded `pending` before it sent, then settled. That is `unblock_cr`'s `interrupted` row now
// (_plans/dispatcher-keeps-work-moving.md 3.6, 6.7) and nothing writes the kind any more; it stays
// in the union because old rows in `dispatch.actions` carry it (the table's CHECK allows it).
// `release`, `redo`: a change request waiting at its stop point released into implementation, or
// its design redone (_plans/mvp-rework/10-cr-orchestration.md); a redo's reason starts
// `redo:<step>:<landed head>`, the once-per-head key.
export type DispatchActionKind =
  | 'shadow_release'
  | 'shadow_comparison'
  | 'start'
  | 'switched_on'
  | 'switched_off'
  | 'pause'
  | 'resume'
  | 'resume_interrupted'
  | 'release'
  | 'redo';
// `pending`: history only, an old `resume_interrupted` never settled.
export type DispatchActionOutcome = 'done' | 'refused' | 'failed' | 'pending';

export interface StoredAction {
  id: string;
  customerId: string;
  kind: DispatchActionKind;
  changeRequestId: string | null;
  workItemId: string | null;
  outcome: DispatchActionOutcome;
  reason: string | null;
  by: string | null;
  at: Date;
  // An old `resume_interrupted` action's park (`LastPark.eventId`) and step
  // (`<level>:<phaseId|cr>:<stepIndex>`), history only; null on every other kind.
  parkEventId: string | null;
  stepKey: string | null;
}

// What the Dispatcher writes now: never a `resume_interrupted`, never a park, never `pending`.
export type ActionWrite = Omit<
  StoredAction,
  'id' | 'at' | 'parkEventId' | 'stepKey' | 'kind' | 'outcome'
> & {
  kind: Exclude<DispatchActionKind, 'resume_interrupted'>;
  outcome: Exclude<DispatchActionOutcome, 'pending'>;
  // A refusal's own detail (`ControlSent.detail`), kept whole in `dispatch.actions.detail`.
  detail?: Readonly<Record<string, unknown>>;
};

// "These may run together": the later change request may start, or keep running, beside the
// earlier one although their functional areas meet. Keyed on the pair plus what the person saw
// — both change requests' declared functional areas and where the two met — so it lapses when
// either scope changes or new pairs come to meet (`hold.ts` `permitted`).
// Never a dismissal: a dismissal hides a finding, a permission lets work start.
export interface StoredPermission {
  id: string;
  customerId: string;
  repositoryId: string;
  earlierChangeRequestId: string;
  laterChangeRequestId: string;
  // The later change request's declared functional area ids when it was granted, sorted.
  declaredAtGrant: string[];
  // The earlier change request's, the same way.
  earlierDeclaredAtGrant: string[];
  // The later one's functional areas where the two met when it was granted (`areasMetOf`).
  metAtGrant: string[];
  grantedBy: string;
  grantedAt: Date;
  revokedBy: string | null;
  revokedAt: Date | null;
}

export type PermissionWrite = Pick<
  StoredPermission,
  | 'customerId'
  | 'repositoryId'
  | 'earlierChangeRequestId'
  | 'laterChangeRequestId'
  | 'declaredAtGrant'
  | 'earlierDeclaredAtGrant'
  | 'metAtGrant'
  | 'grantedBy'
>;

// A change request's merge the Dispatcher has seen land on its repository's default branch:
// what releases the work that waits for it.
export interface StoredMergeSeen {
  changeRequestId: string;
  customerId: string;
  sha: string;
  seenAt: Date;
}

// A change request the Dispatcher paused because it came to overlap earlier work: it resumes
// only the ones it paused, never one a person paused.
export interface StoredDispatcherPause {
  changeRequestId: string;
  customerId: string;
  // The change requests it waits for.
  waitsFor: string[];
  pausedAt: Date;
  resumedAt: Date | null;
}

export interface IDispatchStore {
  // The customer's `dispatcher.acts` (settings-registry 6.1), read uncached: off
  // unless an override says on.
  acts(customerId: string): Promise<boolean>;
  // Writes the switch — its customer-scope override with its history, and its action row — in
  // one transaction. `null` resets it (off, the default). Returns the override's change, or null
  // when the stored value did not change: a repeat still writes its action; a reset of nothing
  // writes nothing.
  setActs(customerId: string, acts: boolean | null, by: string): Promise<SettingChange | null>;
  judgementsOf(changeRequestIds: readonly string[]): Promise<StoredJudgement[]>;
  // One row per change request, basis and head: a second write for the same key rewrites it and
  // counts an attempt.
  saveJudgement(write: JudgementWrite, options?: JudgementSaveOptions): Promise<StoredJudgement>;
  // Judgements that cost a question since then (every verdict but `no_model`).
  judgedSince(customerId: string, since: Date, options?: JudgementCountOptions): Promise<number>;
  dismissals(customerId: string): Promise<Set<string>>;
  dismiss(customerId: string, findingKey: string, by: string): Promise<void>;
  recordAction(write: ActionWrite): Promise<StoredAction>;
  // Newest first.
  actionsSince(customerId: string, since: Date): Promise<StoredAction[]>;

  // Live permissions (not revoked), oldest first.
  permissionsOf(customerId: string): Promise<StoredPermission[]>;
  // A second grant for the same pair replaces the live one.
  grantPermission(write: PermissionWrite): Promise<StoredPermission>;
  // Returns false when no live permission has that id in that customer.
  revokePermission(customerId: string, id: string, by: string): Promise<boolean>;

  mergesSeen(customerId: string): Promise<StoredMergeSeen[]>;
  // Idempotent per change request: the first sighting stands.
  recordMergeSeen(write: Omit<StoredMergeSeen, 'seenAt'>): Promise<void>;

  // Pauses not yet resumed.
  dispatcherPauses(customerId: string): Promise<StoredDispatcherPause[]>;
  recordDispatcherPause(
    write: Omit<StoredDispatcherPause, 'pausedAt' | 'resumedAt'>,
  ): Promise<void>;
  recordDispatcherResume(changeRequestId: string): Promise<void>;
}

let _impl: IDispatchStore | undefined;

export function registerDispatchStore(impl: IDispatchStore): void {
  _impl = impl;
}

export function getDispatchStore(): IDispatchStore {
  if (!_impl) throw new Error('IDispatchStore not wired. Call wireApiPorts() first.');
  return _impl;
}

export function resetDispatchStore(): void {
  _impl = undefined;
}
