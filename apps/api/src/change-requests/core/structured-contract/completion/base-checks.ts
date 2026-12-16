// The completion checks every structured activity gets, before its own.

import {
  type CompletionCheck,
  type CompletionContext,
  type CompletionFinding,
  fixUpFollowUpBound,
} from './completion-check.js';

// The refusal text a follow-up repeats back. The same bound the captured tool
// result already has (`resultSummary`), so a long zod issue list or a
// model-authored string cannot balloon the next prompt.
const REJECTION_TEXT_MAX = 2000;

// The run ended its turn without ever calling the submit tool — the prod
// 2026-09-23 case: the verdict was reached and written as prose.
//
// An accepted submission answers it whatever the captured calls say: the
// session holds the payload, so the tool WAS called, and a harness whose wire
// name the evidence failed to read (CR-5's Codex reviewers, three nudges each
// after an accepted submit) must not be told otherwise. Only this nudge stops —
// the contract's own completion checks still follow up after an accepted
// submit (`verifier.ts`).
export class SubmitCalledCheck implements CompletionCheck {
  readonly followUpBound = fixUpFollowUpBound;
  readonly id = 'submit-called';

  check(ctx: CompletionContext): CompletionFinding | null {
    if (ctx.submitted !== undefined || ctx.submits.attempts > 0) return null;
    return {
      checkId: this.id,
      message:
        `You ended your turn without calling \`${ctx.submitTool}\`. The tool call is the ` +
        `deliverable; prose is not. Call \`${ctx.submitTool}\` now with the result you ` +
        `reached. Do not re-read files.`,
    };
  }
}

// The run called the submit tool, was refused, and stopped instead of fixing it.
export class LastSubmitAcceptedCheck implements CompletionCheck {
  readonly followUpBound = fixUpFollowUpBound;
  readonly id = 'last-submit-accepted';

  check(ctx: CompletionContext): CompletionFinding | null {
    if (ctx.submitted !== undefined || ctx.submits.attempts === 0) return null;
    const last = ctx.submits.lastRejection?.slice(0, REJECTION_TEXT_MAX);
    const said = last === undefined ? '' : `: ${last}`;
    return {
      checkId: this.id,
      message:
        `Your last \`${ctx.submitTool}\` was rejected${said}\n\n` +
        `Fix exactly that and call \`${ctx.submitTool}\` again.`,
    };
  }
}

// The attempt is minutes from its timeout and nothing has been accepted yet.
// Asked only at the deadline: the model is still working, so its turn is
// stopped and this is the next prompt. Only helps a model that has work to
// hand in — one still reading its prompt has nothing to submit, and says so by
// submitting nothing.
export class SubmitBeforeDeadlineCheck implements CompletionCheck {
  readonly followUpBound = fixUpFollowUpBound;
  readonly id = 'submit-before-deadline';
  readonly triggers = ['deadline'] as const;

  check(ctx: CompletionContext): CompletionFinding | null {
    if (ctx.submitted !== undefined) return null;
    return {
      checkId: this.id,
      message:
        `Time is almost up: this run is stopped in a few minutes, and anything not ` +
        `submitted by then is lost. Stop exploring. Call \`${ctx.submitTool}\` now with the ` +
        `best result you have reached so far.`,
    };
  }
}

// Most of the run's tool calls are spent and nothing has been accepted yet.
// Asked only at the turn budget: the next few calls are the last, and a run
// stopped at `maxTurns` delivers nothing however much it read.
export class SubmitBeforeTurnCapCheck implements CompletionCheck {
  readonly followUpBound = fixUpFollowUpBound;
  readonly id = 'submit-before-turn-cap';
  readonly triggers = ['turn_budget'] as const;

  check(ctx: CompletionContext): CompletionFinding | null {
    if (ctx.submitted !== undefined) return null;
    return {
      checkId: this.id,
      message:
        `You have used almost all of this run's tool calls; the run is stopped after a few ` +
        `more, and anything not submitted by then is lost. Stop exploring. Call ` +
        `\`${ctx.submitTool}\` now with the best result you have reached so far.`,
    };
  }
}

export const BASE_COMPLETION_CHECKS: readonly CompletionCheck[] = [
  new SubmitCalledCheck(),
  new LastSubmitAcceptedCheck(),
  new SubmitBeforeDeadlineCheck(),
  new SubmitBeforeTurnCapCheck(),
];
