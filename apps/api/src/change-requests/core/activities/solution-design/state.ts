// Structured state for one solution-design run (§1.3, the crash-proof rule):
// the decisions recorded so far, plus the structured feedback awaiting
// resolution at the next submit. EVERY mutation is mirrored into
// `ActivityRecord.outputData` by the tool handlers the moment it happens —
// the gate and any re-run rebuild from that draft, never from memory. A
// headless run cannot resume, so the draft is the ONLY thing that survives a
// crash or a re-run.
//
// It extends the mechanism's generic `DraftState` rather than mirroring
// `core/intake/assessment/state.ts` field for field: `buildSubmitTool` takes
// that class, so a parallel implementation could never be handed to it. The
// persisted `shape` is the design draft's, because that is the schema the
// gate context hydrates through.

import { DraftState } from '../../structured-contract/index.js';

import type { ContradictionFlag, RecordDesignDecisionInput, SubmitDesignInput } from './schema.js';
import { solutionDesignDraftSchema } from './schema.js';

export const SOLUTION_DESIGN_DRAFT_SHAPE = 'solution_design_draft';

export class DesignSessionState extends DraftState<SubmitDesignInput> {
  // Keyed by decision id: a re-recorded decision upserts rather than
  // duplicating, the same rule the intake state applies.
  private readonly decisions_ = new Map<string, RecordDesignDecisionInput>();
  private contradictionFlags_: ContradictionFlag[] = [];

  // Rebuild from a persisted draft. An unknown or foreign shape is ignored —
  // a fresh execution starts empty rather than half-hydrated.
  override hydrate(outputData: Record<string, unknown> | null): void {
    const parsed = solutionDesignDraftSchema.safeParse(outputData);
    if (!parsed.success) return;
    for (const decision of parsed.data.decisions) this.decisions_.set(decision.id, decision);
    this.contradictionFlags_ = parsed.data.contradictionFlags;
    if (parsed.data.submitted !== undefined) this.recordSubmission(parsed.data.submitted);
  }

  recordDecision(decision: RecordDesignDecisionInput): void {
    this.decisions_.set(decision.id, decision);
  }

  decisions(): RecordDesignDecisionInput[] {
    return [...this.decisions_.values()];
  }

  hasDecision(id: string): boolean {
    return this.decisions_.has(id);
  }

  // A draft decision that contradicts an accepted one (req §24) — gate rule 9
  // refuses a resubmit that neither supersedes nor withdraws it.
  recordContradictionFlags(flags: ContradictionFlag[]): void {
    this.contradictionFlags_ = flags;
  }

  contradictionFlags(): ContradictionFlag[] {
    return this.contradictionFlags_;
  }

  // The incremental patch persisted after every mutation. The generic half
  // (tool-call log, submitted payload) comes from the base; the `shape` is
  // this activity's, so `solutionDesignDraftSchema` can hydrate it back.
  override draftPatch(): Record<string, unknown> {
    return {
      ...super.draftPatch(),
      shape: SOLUTION_DESIGN_DRAFT_SHAPE,
      decisions: this.decisions(),
      contradictionFlags: this.contradictionFlags_,
    };
  }
}
