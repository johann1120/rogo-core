// `unblock_cr`'s cause → act table (_plans/dispatcher-keeps-work-moving.md 3.3, 3.5, 3.6, 3.8): one
// row per class, each act an existing one — no second next-action vocabulary. Read top to bottom:
//
//   | row              | act (in order)              | alone | owner      | allowance per step         |
//   |------------------|-----------------------------|-------|------------|----------------------------|
//   | interrupted      | resume the park             | yes   | Dispatcher | maxInterruptResumes        |
//   | transient        | retry_step, with backoff    | yes   | caller     | retryAllowance             |
//   | provider_down    | wait for it, then retry     | yes   | caller     | none used (maxWaitRetries) |
//   | park_resume      | park triage's Resume        | Decide| Decisions  | once per step (its record) |
//   | submit_rejected  | retry with the rejection    | no    | caller     | 1                          |
//   | session_capped   | resume once                 | no    | caller     | 1                          |
//   | base_conflict    | merge_resolution            | no    | caller     | 1                          |
//   | quiet            | reconcile_cr, then re-run   | no    | caller     | 2                          |
//   | not_picked_up    | recover_cr, then re-run     | no    | caller     | 2                          |
//   | cannot_replay    | escalate                    | —     | person     | —                          |
//   | gate_exhausted   | escalate                    | —     | person     | —                          |
//   | unknown          | escalate (a model may name  | no    | caller     | —                          |
//   |                  | a class: its act, approved) |       |            |                            |
//
// "alone": the row may act with no person (3.8: only interrupted park, transient, wait for a
// provider) — and then only once switched on (`config.ts`). park_resume acts alone only under its
// own Decide gate (`ROGO_DECIDE_ACT` and a threshold for the answering model, `park-resume.ts`):
// that IS its switch, so it has one. Every other row is a suggestion a person approves.
//
// The ladder: a row's acts are tried in order. The same act on the same block (step and error
// fingerprint) with nothing changed is not taken again: the next act of the ladder, or escalate. A
// `repeatable` row (interrupted, transient, provider_down) may repeat on later parks of the step
// within its allowance — never twice on one park — and a transient repeat on the same fingerprint
// costs two of it: the same failure again moves to escalate sooner (3.5).

import type { UnblockAction, UnblockRowId } from '../ports/Unblock.port.js';

export interface UnblockRow {
  readonly id: UnblockRowId;
  // Its acts, tried in order.
  readonly ladder: readonly UnblockAction[];
  // May act with no person (3.8), once switched on.
  readonly safe: boolean;
  // Who the act is sent as: the park's owner, or whoever called.
  readonly owner: 'dispatcher' | 'decisions' | 'caller';
  // May repeat the same act on the same block within its allowance.
  readonly repeatable: boolean;
  // Acts per change request and step, counted from the history; null: the row's own bound.
  readonly allowance: number | null;
  // What it does, in words.
  readonly says: string;
}

const ROWS: readonly UnblockRow[] = [
  {
    id: 'interrupted',
    ladder: ['resume_interrupted'],
    safe: true,
    owner: 'dispatcher',
    repeatable: true,
    // `dispatcher.maxInterruptResumes`, read from the workflow's own counter.
    allowance: null,
    says: "its step's run was interrupted (a worker restart): resume the park",
  },
  {
    id: 'transient',
    ladder: ['retry_step'],
    safe: true,
    owner: 'caller',
    repeatable: true,
    // `config.retryAllowance`.
    allowance: null,
    says: 'a provider, the network or a push failed for a moment: retry the step, with backoff',
  },
  {
    id: 'provider_down',
    ladder: ['retry_step'],
    safe: true,
    owner: 'caller',
    repeatable: true,
    // No retry allowance is used; `config.maxWaitRetries` keeps it from looping.
    allowance: null,
    says: 'its provider or subscription is down: wait for it to come back, then retry the step',
  },
  {
    id: 'park_resume',
    ladder: ['park_resume'],
    safe: true,
    owner: 'decisions',
    repeatable: false,
    allowance: 1,
    says: "park triage's answer says Resume gets past it: resume the park",
  },
  {
    id: 'submit_rejected',
    ladder: ['retry_with_feedback'],
    safe: false,
    owner: 'caller',
    repeatable: false,
    allowance: 1,
    says: 'its submits were refused: retry the step once with the refusal fed in',
  },
  {
    id: 'session_capped',
    ladder: ['resume_session'],
    safe: false,
    owner: 'caller',
    repeatable: false,
    allowance: 1,
    says: 'its session ran out of turns or budget: resume it once',
  },
  {
    id: 'base_conflict',
    ladder: ['merge_resolution'],
    safe: false,
    owner: 'caller',
    repeatable: false,
    allowance: 1,
    says: 'it conflicts with the target branch: run the merge resolution',
  },
  {
    id: 'quiet',
    ladder: ['reconcile', 'rerun_step'],
    safe: false,
    owner: 'caller',
    repeatable: false,
    allowance: 2,
    says: 'its step has made no progress for a while: reconcile it, then run the step again',
  },
  {
    id: 'not_picked_up',
    ladder: ['recover', 'rerun_step'],
    safe: false,
    owner: 'caller',
    repeatable: false,
    allowance: 2,
    says: 'no worker picked its step up: recover it, then run the step again',
  },
  {
    id: 'cannot_replay',
    ladder: ['escalate'],
    safe: false,
    owner: 'caller',
    repeatable: false,
    allowance: null,
    says: "its workflow cannot replay its own history: a person's (redo from the step)",
  },
  {
    id: 'gate_exhausted',
    ladder: ['escalate'],
    safe: false,
    owner: 'caller',
    repeatable: false,
    allowance: null,
    says: "a review gate ran out of rounds: a person's (override or redo)",
  },
  {
    id: 'unknown',
    ladder: ['escalate'],
    safe: false,
    owner: 'caller',
    repeatable: false,
    allowance: null,
    says: "the failure is of no known class: a person's",
  },
];

const BY_ID = new Map(ROWS.map((row) => [row.id, row]));

export function rowOf(id: UnblockRowId): UnblockRow {
  const row = BY_ID.get(id);
  if (row === undefined) throw new Error(`no unblock row '${id}'`);
  return row;
}

export function unblockRows(): readonly UnblockRow[] {
  return ROWS;
}

// The acts that resume or re-run a park: re-read right before their signal (3.7).
export const PARK_ACTS: ReadonlySet<UnblockAction> = new Set<UnblockAction>([
  'resume_interrupted',
  'park_resume',
  'retry_step',
  'retry_with_feedback',
  'resume_session',
  'merge_resolution',
]);

// Acts with no signal: nothing to claim, nothing to send.
export const NO_ACT: ReadonlySet<UnblockAction> = new Set<UnblockAction>([
  'wait',
  'escalate',
  'none',
]);
