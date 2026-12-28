// What a run's captured tool calls say about its submits
// (agent-submit-reliability-and-diagnosis 1b/1d).
//
// The pipeline used to report a STOP REASON and throw the CAUSE away. On
// 2026-09-21 two `solution_architect` runs failed with
// `… before calling submit_design`, which says the model never called it. It
// called it 17 times in one run and 4 in the other, and every call was refused
// on the payload's shape. Working that out took about an hour, because the
// only record of it was a 1.8 MB session file nothing linked to.
//
// The evidence was in the database the whole time: `agent_turns.tool_calls`
// records every call, its name and its `isError` flag. This is the one place
// that reads it, so the engine's failure message, the activity record's
// columns and `cr:timing` can never disagree about the count.
//
// Pure: captured turns in, counts out. No ports, no I/O.

import { type SubmitRejection, submitRejectionSchema } from '@rogo/api-schemas';
import { oneLine } from '@rogo/api-schemas/primitives';

import type { CapturedTurn } from '../../../agent-execution/core/domain/agent.js';

export interface SubmitEvidence {
  // Submit tool calls the run made, refused or not.
  attempts: number;
  // How many of those were refused — by the contract's own gate, or by the
  // host SDK before the gate could see them.
  rejected: number;
  // The last refusal text the model was shown. Present only when something
  // was refused AND the result text survived capture; under metadata-only
  // capture an error result is kept precisely so this is never empty
  // (`agent-trace-redaction.ts`).
  lastRejection?: string;
}

export const NO_SUBMITS: SubmitEvidence = { attempts: 0, rejected: 0 };

// A submit call, whatever the harness called it. The contract names the bare
// tool (`submit_design`); a host presents it wire-prefixed, and the prefix's
// separator is the harness's: claude-code and dsh record
// `mcp__solution_design__submit_design`, Codex records
// `mcp.rogo_design_review.submit_design_review`, and a harness may prefix it
// again. So: the bare name, or a `__` or `.` separator followed by the EXACT
// tool name at the end — `resubmit_design` is not `submit_design`. Matching on
// the tail rather than an exact wire name keeps this true for every harness
// without anything here branching on a harness id.
//
// The ONE definition of "a submit call": the executor's evidence
// (`submitEvidenceOf`), the ACP runner's rejected-submit cap and its
// `submitAccepted` (no upstream retry, no failover after an accepted submit),
// the subscription gate's failover, and `cr:timing`'s `submits` column
// (`timing-report.ts`, `isAnySubmitCall`) all go through it. Widening it to `.`
// (design-review-convergence 1.4) made Codex runs count: before it, a Codex
// submit read as no submit at all, so its runs were never capped on refused
// submits and failed over even after an accepted one.
export function isSubmitCall(toolName: string, submitTool: string): boolean {
  return (
    toolName === submitTool ||
    toolName.endsWith(`__${submitTool}`) ||
    toolName.endsWith(`: ${submitTool}`) ||
    toolName.endsWith(`.${submitTool}`)
  );
}

export function submitEvidenceOf(
  turns: readonly CapturedTurn[],
  submitTool: string | null,
): SubmitEvidence {
  if (submitTool === null || submitTool === '') return NO_SUBMITS;
  let attempts = 0;
  let rejected = 0;
  let lastRejection: string | undefined;
  for (const turn of turns) {
    for (const call of turn.toolCalls) {
      if (!isSubmitCall(call.name, submitTool)) continue;
      attempts += 1;
      if (call.isError !== true) continue;
      rejected += 1;
      if (call.resultSummary !== undefined && call.resultSummary !== '') {
        lastRejection = call.resultSummary;
      }
    }
  }
  return { attempts, rejected, ...(lastRejection !== undefined && { lastRejection }) };
}

// The refusals a run's draft recorded (`output_data.rejections`, written by
// the submit gate on every refused call), read before the result replaces
// `output_data` — which is what used to wipe them, leaving only the last one's
// text in `last_rejection` (pipeline-efficiency #6). `null` when the draft
// carries no `rejections` at all, which is "not recorded", not "none refused".
// An entry that is not a rejection is dropped rather than failing the close.
export function draftRejectionsOf(outputData: unknown): SubmitRejection[] | null {
  if (outputData === null || typeof outputData !== 'object') return null;
  const raw = (outputData as Record<string, unknown>)['rejections'];
  if (!Array.isArray(raw)) return null;
  return raw.flatMap((entry) => {
    const parsed = submitRejectionSchema.safeParse(entry);
    return parsed.success ? [parsed.data] : [];
  });
}

// The one-line form the failure message and the activity record share.
// "4 submits, all rejected — last: …" beats "before calling submit_design",
// which was false every time the tool HAD been called.
export function describeSubmits(evidence: SubmitEvidence): string | null {
  if (evidence.rejected === 0) return null;
  const all = evidence.rejected === evidence.attempts;
  const count = `${String(evidence.attempts)} submit${evidence.attempts === 1 ? '' : 's'}`;
  const how = all ? 'all rejected' : `${String(evidence.rejected)} rejected`;
  const last =
    evidence.lastRejection === undefined ? '' : ` — last: ${rejectionLine(evidence.lastRejection)}`;
  return `${count}, ${how}${last}`;
}

// A rejection is a multi-line message; a record column and a log line want one
// line. Bounded so the column cannot become the thing nobody reads either.
const REJECTION_LINE_MAX = 400;

export function rejectionLine(text: string): string {
  return oneLine(text, REJECTION_LINE_MAX);
}
