// The shared core's re-run (_plans/mvp-rework/04-join-any-session.md, "The shared core"): a step's
// slot runs as a new attempt that carries on a session — a person's step-in carried on (04), or a
// model's question answered (05). It hands 01's `HeadlessSessionDriver` what it needs and rebuilds
// none of 01's rules: the anchor's seat (whose key the drive leases, logs and resumes under — in a
// gate it may not be this run's own seat), the continuation (the drive's first prompt when it
// resumes) and the fresh section (added to the run's own prompt when 01's match refuses the resume
// and the drive starts fresh). Every limit is a full one and the deadline is the attempt's own
// (01: every resumed drive). The caller records the trigger.

import { truncate } from '@rogo/api-schemas/primitives';
import type { AgentContext } from '../../../../agent-execution/core/domain/agent.js';
import type { SessionSeat } from '../../../../agent-execution/core/domain/session-seat.js';

export type ContinueTrigger = 'carry_on' | 'answer';

export interface ContinueRunInput {
  // The seat that started the session being carried on (the anchor's).
  readonly anchorSeat: SessionSeat;
  // The drive's first prompt when it resumes.
  readonly message: string;
  // What a fresh start is told instead, after its own prompt.
  readonly freshSection: string;
  readonly trigger: ContinueTrigger;
  // Told whether 01's driver resumed the session or started fresh.
  readonly onResumeDecided?: (resumed: boolean) => void;
}

// The run's context, set to carry the session on. Returns the same context.
export function continueRun(context: AgentContext, input: ContinueRunInput): AgentContext {
  context.seat = input.anchorSeat;
  context.continuation = {
    message: input.message,
    freshSection: input.freshSection,
    ...(input.onResumeDecided !== undefined && { onResumeDecided: input.onResumeDecided }),
  };
  return context;
}

// The bound on a person's words carried into a prompt (`PERSON_TEXT_MAX`, as the plan names it).
export const PERSON_TEXT_MAX = 8000;

// A person's carry-on, worded for the model (04, "The executor"): resumed, the session holds the
// chat; fresh, it does not, and is told what the person said.
export function carryOnContinuation(
  name: string,
  words: string | null,
): { message: string; freshSection: string } {
  const said = words === null || words.trim() === '' ? '' : truncate(words.trim(), PERSON_TEXT_MAX);
  const added = said === '' ? '' : `\n\n${name} added: ${said}`;
  const message =
    `${name} stepped in and talked with you above. Carry on with your task from where you are, ` +
    `taking it into account.${added}`;
  const freshSection =
    `## A person stepped in\n\n${name} stepped into an earlier run of this step and talked with ` +
    `it; that conversation could not be carried over to this run.` +
    (said === '' ? '' : ` When they carried on they said: ${said}`);
  return { message, freshSection };
}
