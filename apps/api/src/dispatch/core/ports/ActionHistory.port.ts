// The history of what `next_to_run` and `unblock_cr` did for a change request
// (_plans/dispatcher-keeps-work-moving.md 2.1, 2.7, 3.9): one store, owned by dispatch, over its
// `dispatch.actions` table. Both services read it before every decision — "already tried this", the
// retry allowance and the acts per stuck spell are counted from it, never from a process's memory —
// so it holds across passes, restarts and callers. `unblock_cr` (change-requests) reaches it
// through the narrow port its own `Unblock.port.ts` declares, wired to this store at the root.
//
// An act is CLAIMED before it is sent: `claim` writes a `pending` entry under its `claimKey`, which
// is unique, so two callers reading the same allowance cannot both send (the second gets
// `ActionClaimedError`). The key names what is claimed — the act, the change request, the run
// generation or the park / stuck spell it answers, and the allowance slot — so a retry of the same
// input finds its own claim (idempotent). The entry is then settled with what came of it; one never
// settled stays `pending` and its key stays taken: an act whose send outcome is unknown is never
// sent twice. A read-mode answer, or an act a row may not take alone, is recorded unclaimed.

export type HistoryService = 'next_to_run' | 'unblock_cr';
export type HistoryMode = 'read' | 'act';
export type HistoryOutcome = 'done' | 'refused' | 'failed' | 'pending' | 'suggested' | 'none';
// What happened next, filled in by a later decision about the same change request: it moved, or
// the same hold / block came back.
export type HistoryNext = 'moved' | 'same';

export interface HistoryEntry {
  readonly id: string;
  readonly customerId: string;
  readonly changeRequestId: string;
  readonly service: HistoryService;
  readonly mode: HistoryMode;
  // The act chosen (`start`, `release`, `resume`, `redo`, `retry_step`, `reconcile`, `recover`,
  // `merge_resolution`, `resume_interrupted`, `wait`, `escalate`, …).
  readonly action: string;
  readonly outcome: HistoryOutcome;
  // Why it chose it, and what came of it, in words.
  readonly reason: string | null;
  // Who called: `system:dispatcher`, a person's actor id, a bot's.
  readonly by: string;
  readonly at: Date;
  // Set on a claimed act; null on an unclaimed entry.
  readonly claimKey: string | null;
  // The step it is about (`<level>:<phaseId|cr>:<stepIndex>`), when one.
  readonly stepKey: string | null;
  // The error's fingerprint (`unblock_cr`'s classification input), when one.
  readonly fingerprint: string | null;
  // The rest of the decision: classification, evidence, the model answers asked, the hold.
  readonly detail: Readonly<Record<string, unknown>>;
  readonly next: HistoryNext | null;
}

export interface HistoryWrite {
  readonly customerId: string;
  readonly changeRequestId: string;
  readonly service: HistoryService;
  readonly mode: HistoryMode;
  readonly action: string;
  readonly reason: string | null;
  readonly by: string;
  readonly stepKey?: string | null;
  readonly fingerprint?: string | null;
  readonly detail?: Readonly<Record<string, unknown>>;
}

export interface ClaimWrite extends HistoryWrite {
  readonly claimKey: string;
}

// A second claim of one key: someone (this caller earlier, or another) holds that slot already.
export class ActionClaimedError extends Error {
  constructor(readonly claimKey: string) {
    super(`the act '${claimKey}' is claimed already`);
    this.name = 'ActionClaimedError';
  }
}

export interface IActionHistory {
  // A `pending` entry under its key, atomically; throws `ActionClaimedError` when the key is taken.
  claim(write: ClaimWrite): Promise<HistoryEntry>;
  // An unclaimed entry (read mode, a suggestion, a wait, an escalation), settled as given.
  record(
    write: HistoryWrite & { readonly outcome: Exclude<HistoryOutcome, 'pending'> },
  ): Promise<HistoryEntry>;
  // A claimed entry's outcome, once. False when it is not `pending` (settled already, or never
  // claimed): a settled entry never changes again.
  settle(
    id: string,
    outcome: Exclude<HistoryOutcome, 'pending'>,
    reason: string | null,
  ): Promise<boolean>;
  // What happened next, on the latest entry of that change request and service that has none yet.
  noteNext(changeRequestId: string, service: HistoryService, next: HistoryNext): Promise<void>;
  // A change request's entries, newest first, at most `limit` (default 50).
  of(changeRequestId: string, options?: { readonly limit?: number }): Promise<HistoryEntry[]>;
  // Per change request of the customer, its latest act-mode `done` entry of that service whose
  // `next` is not filled in yet — newest first, at most 200: what a later decision says the outcome
  // of, a change request no longer held included (it moved).
  unnoted(customerId: string, service: HistoryService): Promise<HistoryEntry[]>;
}

let _impl: IActionHistory | undefined;

export function registerActionHistory(impl: IActionHistory): void {
  _impl = impl;
}

export function getActionHistory(): IActionHistory {
  if (!_impl) throw new Error('IActionHistory not wired. Call wireApiPorts() first.');
  return _impl;
}

export function resetActionHistory(): void {
  _impl = undefined;
}
