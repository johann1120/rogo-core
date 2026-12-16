// What a feature's model run writes and reads its deliverable through
// (_plans/initiatives-and-epics/detailed-design-stage2.md, chunk 4b).
//
// It generalises `IArtifactPersister`, whose target is a change request: an
// activity record's outputData for the draft, the CR's worktree for the
// documents. A feature's run has neither, so the feature hands the engine a
// sink over its own store — change request intake's writes its intake's
// versions — and the engine writes the same things through it that it writes
// through the persister for a CR.
//
// A per-run object, handed in the run's context, never a registry port: one
// sink addresses one owner's record, and the engine is built from explicit
// ports (`createEngine(ports)`).

import type { AgentArtifact } from '../../../agent-execution/core/domain/agent.js';

export interface DocumentSinkWriteMeta {
  // The step the document belongs to, as the context named it.
  stepKey: string;
  // Who authored it: the agent id, or null for a code-rendered document.
  agentId: string | null;
}

export interface DocumentSink {
  // Write one rendered document. FAIL-LOUD: it throws on any error. The
  // engine catches per document, as it does for a CR, so one write that
  // fails costs that document and not the record already computed.
  writeArtifact(artifact: AgentArtifact, meta: DocumentSinkWriteMeta): Promise<void>;

  // The run's persisted draft, null when there is none yet. The engine
  // hydrates the run's draft state from it, so a retried run resumes where
  // the last one died.
  readDraft(): Promise<Record<string, unknown> | null>;

  // Shallow-merge a patch into the draft. FAIL-LOUD. The tools' crash-proof
  // draft writes, the submit projection and the engine's final output all go
  // through it — what `mergeOutputData` is for a CR's activity record.
  mergeDraft(patch: Record<string, unknown>): Promise<void>;
}
