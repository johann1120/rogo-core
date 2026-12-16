// Phase 9b — the ONE human-step resolver. `awaitVerdict` parks on the
// verdict slot and maps the human outcome onto a step result. Nothing is
// classified up front (Phase 10): the executor's `waiting` result is what
// says a person owes the step, and the wait starts exactly then.
//
// Built ONCE per workflow (architecture-review Phase 7): `phaseId` is a
// getter because it changes per phase, and the block hooks decide for
// themselves whether a phase is in flight.

import * as wf from '@temporalio/workflow';
import { readCompletionPark } from '../../../core/domain/completion-park.js';

import type { HumanStepResolver, VerdictResult } from './shared-steps.js';
import type { AskAnswerMessage, HumanVerdictMessage, SessionCapMessage } from './workflow-state.js';
import { askAnswerKey, RedoRequested, SessionCapped, verdictSlotKey } from './workflow-state.js';

// The marker a history records when a step first waits on a person's answer to its ask
// (_plans/mvp-rework/05-asking-the-person.md). No recorded history returns an ask, so none reaches
// the wait without it; every new one that does records it.
export const STEP_ASKS_PERSON_PATCH = 'step-asks-person';
export const COMPLETION_FINALIZATION_PATCH = 'completion-finalization-handoff';

export interface HumanResolverDeps {
  verdicts: Map<string, HumanVerdictMessage>;
  // A person's answers to a run's ask, by ask (`<stepKey>/<askId>`). Absent: no step may ask.
  answers?: Map<string, AskAnswerMessage>;
  // `wf.patched`, for the ask's marker.
  patched?: (patchId: string) => boolean;
  // The phase in flight, or null at CR level — read at await time.
  phaseId: () => string | null;
  // A redo interrupts the wait by THROWING (Phase 9) — one mechanism, no
  // failed-shaped result. A spent session cap for this slot does the same
  // with `SessionCapped` (Phase 10); `takeSessionCap` hands it over once.
  redoPending: () => boolean;
  takeSessionCap: (activityType: string, phaseId: string | null) => SessionCapMessage | null;
  enterBlocked: () => Promise<void>;
  exitBlocked: () => Promise<void>;
  onResolved: (verdict: HumanVerdictMessage) => Promise<void>;
}

export function mapVerdict(v: HumanVerdictMessage, completionParkEnabled = true): VerdictResult {
  const routing = v.routing ?? {};
  if (completionParkEnabled && routing['completionPark'] !== undefined) {
    const park = readCompletionPark(routing['completionPark']);
    return {
      status: 'blocked',
      outputData: { ...routing, interactive: true },
      errorMessage: park?.reason ?? 'The saved completion handoff is unreadable',
      parkOutcome: park?.parkOutcome ?? { kind: 'failure', reason: 'ownership' },
    };
  }
  switch (v.outcome) {
    case 'approved': {
      return { status: 'success', outputData: { ...routing, decision: 'approved' } };
    }
    case 'rejected': {
      return {
        status: 'success',
        outputData: { ...routing, decision: 'rejected', comments: v.comments ?? '' },
      };
    }
    case 'completed': {
      return {
        status: 'success',
        outputData: { ...routing, interactive: true, summary: v.comments ?? null },
      };
    }
    default: {
      return { status: 'failed', outputData: null, errorMessage: 'human abandoned the task' };
    }
  }
}

export function mapVerdictForHistory(
  v: HumanVerdictMessage,
  patched: (id: string) => boolean,
): VerdictResult {
  const enabled =
    v.routing?.['completionPark'] !== undefined && patched(COMPLETION_FINALIZATION_PATCH);
  return mapVerdict(v, enabled);
}

/** Decode persisted human transport before the shared verdict/park interpretation. */
export function mapSavedVerdict(
  message: Pick<HumanVerdictMessage, 'activityType' | 'phaseId' | 'outcome'>,
  data: Record<string, unknown>,
  patched: (id: string) => boolean,
): VerdictResult {
  const routing =
    typeof data['routing'] === 'object' && data['routing'] !== null
      ? (data['routing'] as Record<string, unknown>)
      : undefined;
  return mapVerdictForHistory(
    {
      ...message,
      ...(typeof data['comments'] === 'string' && { comments: data['comments'] }),
      ...(routing === undefined ? {} : { routing }),
    },
    patched,
  );
}

export function buildHumanResolver(deps: HumanResolverDeps): HumanStepResolver {
  let waiting = 0;
  return {
    // Waits unbounded: a human step ends with a verdict, a redo, a spent
    // session cap or a cancel — never a timer (Phase 9 deleted
    // `verdictTimeout`).
    async awaitVerdict(activityType: string): Promise<VerdictResult> {
      const phaseId = deps.phaseId();
      const key = verdictSlotKey(phaseId, activityType);
      if (waiting === 0) await deps.enterBlocked();
      waiting += 1;
      try {
        await wf.condition(
          () =>
            deps.verdicts.has(key) ||
            deps.redoPending() ||
            deps.takeSessionCap(activityType, phaseId) !== null,
        );
        // CONSUMED on read: a verdict answers one wait. The next wait on the
        // same slot (a gate's second cycle) asks the reviewer again.
        const verdict = deps.verdicts.get(key);
        deps.verdicts.delete(key);
        if (verdict === undefined) {
          if (deps.redoPending()) throw new RedoRequested();
          const cap = deps.takeSessionCap(activityType, phaseId);
          if (cap !== null) throw new SessionCapped(cap, cap.reason);
          throw new wf.ApplicationFailure(
            'verdict wait woke with nothing to consume',
            'NonRetryable',
          );
        }
        await deps.onResolved(verdict);
        return mapVerdictForHistory(verdict, deps.patched ?? wf.patched);
      } finally {
        waiting -= 1;
        if (waiting === 0) await deps.exitBlocked();
      }
    },

    // A run asked the person (05): wait for the answer to THIS ask on its step key, or a redo.
    // Blocked as for a verdict, counted with the verdict waits. The wait consumes its own answer
    // and drops the step key's others — a stale or duplicate signal is gone with it.
    async awaitAnswer(stepKey: string, askId: string): Promise<void> {
      const answers = deps.answers;
      if (answers === undefined || deps.patched?.(STEP_ASKS_PERSON_PATCH) !== true) {
        throw new wf.ApplicationFailure(
          'a step asked the person without its marker',
          'NonRetryable',
        );
      }
      const key = askAnswerKey(stepKey, askId);
      if (waiting === 0) await deps.enterBlocked();
      waiting += 1;
      try {
        await wf.condition(() => answers.has(key) || deps.redoPending());
        const answered = answers.has(key);
        for (const [k, msg] of answers) {
          if (msg.stepKey === stepKey) answers.delete(k);
        }
        if (!answered) throw new RedoRequested();
      } finally {
        waiting -= 1;
        if (waiting === 0) await deps.exitBlocked();
      }
    },

    clearVerdicts(activityTypes: readonly string[]): void {
      for (const t of activityTypes) deps.verdicts.delete(verdictSlotKey(deps.phaseId(), t));
    },
  };
}
