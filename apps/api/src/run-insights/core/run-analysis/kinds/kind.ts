// An analysis kind (_plans/cr-retro/run-analysis-service.md, 6.4): one kind of question a model
// answers about runs — its instructions, the record tools it may use, the code it reads, its
// answer's shape and the findings that answer holds. A new kind is a module and a registration
// line (std.solid-in-run-services); retrospective types register their own.

import { z } from 'zod';

import type { GateFinding } from '../../../../change-requests/core/structured-contract/index.js';
import type { FindingDraft } from '../domain/finding.js';
import type { RecordToolId } from '../model/record-tools.js';
import { AnalysisContextTools } from './context-tools.js';

// Where an answer's claim is, in the record or in the code. A citation that does not resolve is
// refused, and the model tries again: an answer never cites something that is not there.
export const citationSchema = z
  .object({
    // `record`: a part of the record, an attempt, a session and a line in its transcript.
    // `code`: a path at a commit the record names.
    kind: z.enum(['record', 'code']),
    recordId: z.string().optional(),
    role: z.string().optional(),
    attempt: z.string().optional(),
    session: z.string().optional(),
    line: z.number().int().min(0).optional(),
    commit: z.string().optional(),
    path: z.string().optional(),
    note: z.string().max(500).optional(),
  })
  .strict();
export type Citation = z.infer<typeof citationSchema>;

// The code an analysis reads, as two switches each place that reads code checks on its own: the
// target repository at the run's last head (a checkout), and Rogo's own source (the running build,
// read-only). A new combination needs no new branch (std.solid-in-run-services).
export interface AnalysisCode {
  readonly target: boolean;
  readonly rogo: boolean;
}

export const NO_CODE: AnalysisCode = { target: false, rogo: false };
export const TARGET_CODE: AnalysisCode = { target: true, rogo: false };
export const TARGET_AND_ROGO_CODE: AnalysisCode = { target: true, rogo: true };
export const ROGO_CODE: AnalysisCode = { target: false, rogo: true };

// Whether the analysis reads any code at all: Read, Grep and Glob are its tools then.
export function readsCode(code: AnalysisCode): boolean {
  return code.target || code.rogo;
}

// What a kind's own gate check is told of the run: which analysis, its question and its records.
export interface AnalysisCheckInput {
  analysisId: string;
  question: string;
  recordIds: readonly string[];
}

// What a hermetic answer may cite: the first record the question reads, its first attempt and a
// part it holds, so a kind whose gate needs a citation can give one that resolves.
export interface NullRecord {
  recordId: string | null;
  attempt: string | null;
  role: string | null;
}

export interface AnalysisAnswer {
  text: string;
  answer: Record<string, unknown>;
  citations: Citation[];
}

export interface AnalysisKind<TPayload = unknown, TFacts = unknown> {
  readonly id: string;
  readonly title: string;
  readonly instructions: string;
  readonly schema: z.ZodType<TPayload>;
  // The submit tool's input shape, as the model is shown it.
  readonly shape: z.ZodRawShape;
  readonly tools: readonly RecordToolId[];
  readonly code: AnalysisCode;
  // Read-only tool sets mounted beside the record tools, by their id in `AnalysisContextTools`
  // (arch.run-record-and-analysis #8). A set that is not registered refuses the kind's
  // registration.
  readonly contextTools?: readonly string[];
  // What the kind's own check needs to judge THIS payload, read once per payload — before the
  // submit's gate (the contract's `prepareGate`) and before the dry run (`check_answer`), so both
  // judge on the same facts. Reads, never judges: what it cannot read it leaves out, for `check`
  // to skip as "not checked".
  prepareCheck?(payload: TPayload, input: AnalysisCheckInput): Promise<TFacts>;
  // The kind's own judgement of a payload, beside the citation findings: pure and synchronous,
  // on the facts `prepareCheck` read (undefined where it was not run or threw).
  check?(payload: TPayload, facts: TFacts | undefined): GateFinding[];
  answerOf(payload: TPayload): AnalysisAnswer;
  findingsOf?(payload: TPayload): FindingDraft[];
  // The hermetic answer the Null agent gives.
  nullPayload(question: string, record: NullRecord): TPayload;
}

export class AnalysisKindRegistry {
  private readonly kinds = new Map<string, AnalysisKind>();

  // The context tool sets a kind may mount (filled by the composition root).
  constructor(readonly contextTools: AnalysisContextTools = new AnalysisContextTools()) {}

  register<TPayload, TFacts>(kind: AnalysisKind<TPayload, TFacts>): this {
    if (this.kinds.has(kind.id))
      throw new Error(`analysis kind "${kind.id}" is already registered`);
    const unknown = (kind.contextTools ?? []).filter((id) => !this.contextTools.has(id));
    if (unknown.length > 0) {
      throw new Error(
        `analysis kind "${kind.id}" mounts context tools that are not registered: ${unknown.join(', ')}`,
      );
    }
    this.kinds.set(kind.id, kind);
    return this;
  }

  get(id: string): AnalysisKind {
    const kind = this.kinds.get(id);
    if (kind === undefined) {
      throw new Error(`no analysis kind "${id}"; known: ${[...this.kinds.keys()].join(', ')}`);
    }
    return kind;
  }

  has(id: string): boolean {
    return this.kinds.has(id);
  }
}
