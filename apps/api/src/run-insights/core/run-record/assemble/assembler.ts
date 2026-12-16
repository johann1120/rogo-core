// A part assembler (_plans/cr-retro/run-analysis-service.md, 4.1): one module per part kind,
// built with the one source it reads, registered in one registry. A new part kind is a module and
// a registration line (std.solid-in-run-services). An assembler that cannot build its part
// returns a gap instead of failing the record; a source that failed in a way worth trying again
// says `retry`, and a source not ready yet (a workflow still closing) says `notReady`.

import { errorMessage } from '@rogo/api-schemas/primitives';
import { getLogger } from '../../../../logger.js';
import type { Gap, RecordKind } from '../domain/manifest.js';
import type { NewPart } from '../domain/part.js';
import type { CrIdentity } from '../domain/records.js';
import type { AttemptRows, CrRows } from '../domain/sources.js';

export interface AssembledPart {
  role: string;
  part: NewPart;
}

export interface Assembled {
  parts: AssembledPart[];
  gaps: Gap[];
  // A transient failure: the capture is `incomplete` and is tried again.
  retry?: boolean;
  // A source not ready for a final record yet; seal waits, then records the gap.
  notReady?: string;
  // Code refs only this part knows, for the manifest (the redo heads).
  redoHeads?: { ref: string; sha: string }[];
}

export const NOTHING: Assembled = { parts: [], gaps: [] };

// An attempt as an assembler sees it: its rows, read once by the recorder.
export interface AttemptInput {
  rows: AttemptRows;
  // `<activityRecordId>#<attemptNumber>`, the key of every role this attempt's parts take.
  key: string;
}

export interface AttemptAssembler {
  readonly kind: string;
  assemble(input: AttemptInput): Promise<Assembled>;
}

// The run of the CR a record is of (_plans/one-redo-always-available.md 1.8): every redo starts
// the CR's next generation, a new Temporal run under the same workflow id.
export interface RecordRun {
  // `cr_state.generation`, 0 for the first run.
  generation: number;
  // Its Temporal run id, when the event that ended it named it; else found by its generation.
  runId: string | null;
  // When it ended; null for a snapshot of a running one, or when nothing recorded the moment.
  endedAt: Date | null;
}

// A change request as a CR-level assembler sees it.
export interface CrInput {
  changeRequestId: string;
  kind: RecordKind;
  run: RecordRun;
  // Null once the CR row is gone; its identity is kept.
  cr: CrRows | null;
  identity: CrIdentity | null;
  attempts: AttemptRows[];
  // The CR's last known head: the newest delivered commit, else the newest start.
  finalHead: string | null;
}

export interface CrAssembler {
  readonly kind: string;
  assemble(input: CrInput): Promise<Assembled>;
}

export function gap(role: string, kind: string, reason: string, detail?: string): Gap {
  return { role, kind, reason, expected: false, ...(detail !== undefined && { detail }) };
}

export function expectedGap(role: string, kind: string, reason: string, detail?: string): Gap {
  return { role, kind, reason, expected: true, ...(detail !== undefined && { detail }) };
}

// A source that threw: the gap keeps the message, the line keeps the error — its stack and cause
// chain (run-logging 12.1). The recorder builds a record in its CR's frame, so the line names
// the CR.
export function thrownGap(role: string, kind: string, reason: string, error: unknown): Gap {
  getLogger().warn({ err: error, role, kind, reason }, 'run_record.assembler.gap');
  return gap(role, kind, reason, errorMessage(error));
}

export class AssemblerRegistry {
  private readonly attempt: AttemptAssembler[] = [];
  private readonly cr: CrAssembler[] = [];

  registerAttempt(assembler: AttemptAssembler): this {
    this.refuseTwice(assembler.kind);
    this.attempt.push(assembler);
    return this;
  }

  registerCr(assembler: CrAssembler): this {
    this.refuseTwice(assembler.kind);
    this.cr.push(assembler);
    return this;
  }

  attemptAssemblers(): readonly AttemptAssembler[] {
    return this.attempt;
  }

  crAssemblers(): readonly CrAssembler[] {
    return this.cr;
  }

  private refuseTwice(kind: string): void {
    if ([...this.attempt, ...this.cr].some((a) => a.kind === kind)) {
      throw new Error(`part kind "${kind}" already has an assembler`);
    }
  }
}
