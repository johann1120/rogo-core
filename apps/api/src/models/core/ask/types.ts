// Ask: one question put to a model, answered in the shape the caller
// describes (_plans/initiatives-and-epics/detailed-design-stage1.md, chunk 3b).

import type { z } from 'zod';

// A read-only tool a question serves beside its evidence (model-step-tools 10.4): a fact the model
// reads on demand — what landed in common, one diff, one section — instead of required evidence
// handed in whole. Metered with the evidence tools (one call and its bytes against the same
// session budget); refused during a shape-only repair.
export interface AskQuestionTool {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: z.ZodObject;
  // Throws `AskToolRefusedError` for a call the model can repair.
  read(input: Record<string, unknown>, signal?: AbortSignal): Promise<unknown>;
}

// A question tool's refusal the model repairs in the same session (a path not there, a commit not
// landed); the evidence server answers it as a refused call, not a failure of the tool.
export { SessionToolImage as AskToolImage } from '../../../agent-execution/core/ports/session-tools.js';

export class AskToolRefusedError extends Error {
  override readonly name = 'AskToolRefusedError';
}

export type AskOutcome = 'ok' | 'invalid' | 'timeout' | 'failed' | 'no_model';

export interface AskScope {
  clientId?: string | null;
  customerId?: string | null;
  repositoryId?: string | null;
  // The change request the question is about, when it is about one: stored on the record and
  // entered as the run's frame for the ask's lines (run-logging 2.6). Absent: the current frame's.
  changeRequestId?: string | null;
}

export interface AskEvidencePart {
  name: string;
  content: string;
  // Required parts must be read in full before an answer is accepted (default true).
  required?: boolean;
  provenance?: { snapshotIds: readonly string[]; sourceIds: readonly string[] };
}

export interface AskQuestion<T> {
  // Served through question-local read-only tools; never embedded in the prompt.
  evidence?: readonly AskEvidencePart[];
  // Opt in to coverage-checked summaries when the whole evidence exceeds one execution.
  reduceEvidence?: true;
  // Read-only tools served beside the evidence (10.4), on the same server and budget.
  tools?: readonly AskQuestionTool[];
  // A stable name, such as `similar_work`: it keys the model choice, the
  // record and a repository's instructions.
  purpose: string;
  // The task and its inputs, as text.
  prompt: string;
  output: {
    // What the answer is, in words.
    description: string;
    schema: z.ZodType<T>;
    example?: T;
  };
  scope: AskScope;
  // `<route>/<model>`; the purpose's own model, then ROGO_ASK_MODEL, when absent.
  model?: string;
  // Absent: ASK_TIMEOUT_MS. null: no time limit of its own — the question runs until it answers
  // or `signal` aborts it (a long answer, such as the plan fit judge's). An evidence question
  // keeps its purpose's deadline either way.
  timeoutMs?: number | null;
  signal?: AbortSignal;
  correlationId?: string;
  // The caller's own check of a value that fits the schema: null accepts it, a string is why it
  // is refused. A refused value is `invalid` (`refused: <why>` on the record), with no repair
  // turn; a check that throws makes the question `failed`.
  accept?: (value: T) => string | null;
}

// `askId`: the `model_asks` row the question is recorded under (stage 4, 7c).
export type AskAnswer<T> =
  | { ok: true; value: T; askId: string }
  | {
      ok: false;
      reason: Exclude<AskOutcome, 'ok'>;
      askId: string;
      failure?: 'evidence_unsupported' | 'evidence_budget';
    };
