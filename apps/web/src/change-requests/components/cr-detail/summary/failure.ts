// What went wrong with a step, in plain words, for the top of its Summary
// (_plans/activity-view-rework/implementation-plan.md 4.4). Read from the record's own outcome
// (`lib/recordOutcome.ts` through `deriveStepState`: `deliveryError`, an invalid deliverable's
// reasons, `errorMessage`) and mapped by the causes the api is known to write; the raw message
// stays in Detail (its `StateNotice` and Technical details).
//
// A record a restart closed is no failure: the closer fails every record still open when the run
// ends (`PrismaRestartCloser`), and the web has no `failure_class` to tell it by — so it is told
// from the run tree: a `failed` record of a run that ended `restarted` or `stranded_reset`,
// completed at or after the run's end. Without runs (the fallback) a failure reads as one.

import { runTreeReader } from '@/change-requests/lib/runTree';
import type {
  ActivityRecordRow,
  CrSnapshot,
  RunNode,
  RunStepNode,
} from '@/change-requests/lib/snapshotTypes';
import type { StepState } from '@/change-requests/lib/stepState';

import type { Tone } from './blocks';

export interface SummaryFailure {
  readonly kind: 'restart' | 'failed' | 'blocked' | 'invalid' | 'ended';
  // The one sentence: what happened.
  readonly headline: string;
  // Why, in plain words; null when no known cause says it.
  readonly why: string | null;
  readonly tone: Tone;
}

// The causes the api writes into `errorMessage` / `deliveryError`, first match wins — the
// structured-contract engine's no-submit causes (`noSubmitCause`), the executor's caps and
// post-run delivery, the workflow's timeouts and the provider's errors.
const CAUSES: readonly (readonly [RegExp, string])[] = [
  [/a person stepped in/i, 'A person stepped in and stopped it.'],
  [/asked the person/i, 'It asked you a question and waits for the answer.'],
  [
    /no progress|same finding/i,
    'It kept handing in the same result with the same problem, so it was stopped.',
  ],
  [/refused|rejected_submits/i, 'Its result kept being turned down by the step’s checks.'],
  [/maxTurns|max_turns/, 'It ran out of turns before handing in its result.'],
  [/budget/i, 'It reached its spending limit before handing in its result.'],
  [/without calling/i, 'It finished without handing in its result.'],
  [/session capped/i, 'It used up the sessions it is allowed.'],
  [/preview lease/i, 'No preview slot came free.'],
  [/abandoned/i, 'The person gave up the task.'],
  [/no fileChanges/i, 'It handed in no list of the files it changed.'],
  [/gate check rejected/i, 'A check turned its result down.'],
  [/cancel/i, 'It was cancelled.'],
  [/timed? ?out|timeout|heartbeat/i, 'It took too long and was stopped.'],
  [
    /rate.?limit|\b429\b|overloaded|unavailable|ECONNRESET|\b5\d\d\b/i,
    'The model service was not available.',
  ],
  [/push|gnutls|\bgit\b|origin/i, 'Its work could not be saved to the repository.'],
];

/** A known cause of a failure, in plain words; null when the message names none we know. */
export function plainCause(message: string | null | undefined): string | null {
  if (message == null || message.trim() === '') return null;
  return CAUSES.find(([re]) => re.test(message))?.[1] ?? null;
}

function holds(steps: readonly RunStepNode[], recordId: string): boolean {
  return steps.some((s) =>
    s.rounds.some(
      (r) => r.records.some((ref) => ref.id === recordId) || holds(r.childSteps, recordId),
    ),
  );
}

/** The run whose tree holds a record; null without a tree or when none does. */
export function runOfRecord(runs: readonly RunNode[], recordId: string): RunNode | null {
  return runs.find((run) => holds(run.steps, recordId)) ?? null;
}

const RESTART_ENDS: ReadonlySet<string> = new Set(['restarted', 'stranded_reset']);

/** A `failed` record its run's restart closed: still open when the run ended. */
export function closedByRestart(snapshot: CrSnapshot, record: ActivityRecordRow | null): boolean {
  if (record?.status !== 'failed') return false;
  const run = runOfRecord(runTreeReader(snapshot).runs(), record.id);
  if (run?.endedAt == null || run.endReason === null) return false;
  if (!RESTART_ENDS.has(run.endReason)) return false;
  // A record with no end was never closed by anything but the run's end.
  if (record.completedAt === null) return true;
  return Date.parse(record.completedAt) >= Date.parse(run.endedAt);
}

/** What went wrong with the step's latest record, plainly; null when nothing did. */
export function failureOf(
  snapshot: CrSnapshot,
  record: ActivityRecordRow | null,
  state: StepState,
): SummaryFailure | null {
  switch (state.kind) {
    case 'failed': {
      if (closedByRestart(snapshot, record)) {
        return {
          kind: 'restart',
          headline: 'Stopped by a restart',
          why: 'The change request started over before this step finished.',
          tone: 'neutral',
        };
      }
      return {
        kind: 'failed',
        headline: 'This step failed',
        why: plainCause(record?.errorMessage),
        tone: 'bad',
      };
    }
    case 'blocked': {
      // A result kept, then its delivery failed (`post-run: …`): the work exists.
      const delivery = record?.deliveryError ?? null;
      if (delivery !== null) {
        return {
          kind: 'blocked',
          headline: 'Its result was kept, but saving it failed',
          why: plainCause(delivery.replace(/^post-run:\s*/, '')),
          tone: 'warn',
        };
      }
      return {
        kind: 'blocked',
        headline: 'This step is blocked',
        why: plainCause(record?.errorMessage),
        tone: 'warn',
      };
    }
    case 'delivered-invalid': {
      const n = state.reasons.length;
      const problems = n === 1 ? '1 problem' : `${String(n)} problems`;
      return {
        kind: 'invalid',
        headline: 'Its result does not pass this step’s check',
        why: n === 0 ? null : `${problems} to fix; Detail lists them.`,
        tone: 'warn',
      };
    }
    case 'ended': {
      return {
        kind: 'ended',
        headline: state.label === 'ended' ? 'This step ended' : `This step ended: ${state.label}`,
        why: null,
        tone: 'neutral',
      };
    }
    default: {
      return null;
    }
  }
}
