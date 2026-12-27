// The ONE save path for activity output (request-intake detailed design
// §8.1). Extracted from ActivityExecutor's private methods so interactive
// sessions and workflow activities persist through the same seam the headless
// executor uses — no output is ever "emitted into the void" again.
//
// Semantics contract:
//   - `writeArtifact` is FAIL-LOUD: it throws on any write/DB error. New
//     callers (e.g. the intake result writer's `materialise`) rely on that —
//     a "completed" step with no docs on disk is the trail-off this seam
//     exists to kill.
//   - `persistArtifacts` / `persistStepOutput` are fail-loud: required documents
//     must be durably retained before an activity can declare delivery complete.
//   - `persistSessionResult` is fail-loud; callers decide whether to swallow.

import type {
  AgentArtifact,
  AgentResult,
  RecordedExecution,
} from '../../../agent-execution/core/domain/agent.js';
import type { AgentSessionResult } from '../../../agent-execution/core/ports/AgentSessionRunner.port.js';
import type { ReviewEvidenceSummary } from '../domain/review-evidence.js';

// The minimal slice of AgentContext a write needs — AgentContext satisfies it
// structurally, and non-executor callers (the intake result writer) can build
// it from CR + repo lookups without fabricating a full context.
export interface ArtifactWriteTarget {
  changeRequestId: string;
  worktreePath: string;
  crDocsDir: string;
}

export interface IArtifactPersister {
  // Write and retain one artifact plus its step/cycle copy. Throws on failure. `agentId` null for code-rendered documents.
  writeArtifact(
    activityRecordId: string,
    stepKey: string,
    agentId: string | null,
    target: ArtifactWriteTarget,
    artifact: AgentArtifact,
  ): Promise<void>;

  // Write and retain every artifact of a result. Throws on any failure.
  persistArtifacts(
    activityRecordId: string,
    stepKey: string,
    agentId: string | null,
    target: ArtifactWriteTarget,
    result: AgentResult,
  ): Promise<void>;

  // Write and retain the typed ActivityOutput as steps/<stepKey>/output.md.
  persistStepOutput(
    activityRecordId: string,
    stepKey: string,
    activityType: string,
    target: ArtifactWriteTarget,
    result: AgentResult,
  ): Promise<void>;

  // Merge an interactive session's terminal result into the ActivityRecord's
  // outputData (`sessionResult` key) so interactive output is durable like
  // headless output. Throws on failure.
  persistSessionResult(activityRecordId: string, result: AgentSessionResult): Promise<void>;

  // Read the record's outputData as-is (null when unset or not an object).
  // Throws if the record does not exist.
  readOutputData(activityRecordId: string): Promise<Record<string, unknown> | null>;

  // The workflow-told facts this activity was started with, from the record's
  // `inputData.parameters` (`{}` when unset). These are the things an activity
  // may never infer — planning triage's `designWasSkipped`, design's
  // `revision`, review's `revisionId` — and a caller that re-derives an
  // activity's context later must read them from here rather than invent them.
  //
  // Exists because the interactive session path had no way to reach them and
  // passed `{}`, which planning_triage's contract rejects outright ("Session
  // failed to start") and design/review absorb silently as a null revision.
  // Throws if the record does not exist.
  readStepParameters(activityRecordId: string): Promise<Record<string, unknown>>;

  saveReviewEvidence(activityRecordId: string, evidence: ReviewEvidenceSummary): Promise<void>;

  // Shallow-merge a patch into the record's outputData (incremental draft
  // upserts, shape flips). Fail-loud.
  mergeOutputData(activityRecordId: string, patch: Record<string, unknown>): Promise<void>;

  // Overwrite the record's `inputData.execution` (admin-ui-execution-and-defaults
  // Phase 6) with what actually ran. The headless executor writes this at
  // record creation; a hosted session calls this again right before it opens,
  // since its own assignment resolution happens later and can differ from
  // whatever the record was first created with. Fail-loud.
  recordExecution(activityRecordId: string, execution: RecordedExecution): Promise<void>;

  // Git-derived done-ness: record the commit the step's deliverable was
  // projected from (`ActivityRecord.deliveredSha`) and, when the projection
  // decides the step's fate, its `status` — an announce leaves a human or
  // interactive step at `waiting`, and ONLY the reconciler's verdict
  // projection ever ends that (success for a delivered result, blocked for a retained
  // incomplete delivery, failed for an abandoned one). Pass null to leave the status alone (the headless
  // executor already wrote the run's own status). Fail-loud.
  markDelivered(
    activityRecordId: string,
    sha: string | null,
    status: 'success' | 'failed' | 'blocked' | null,
  ): Promise<void>;

  // The `_rogo` documents a session was delivered, kept on its record
  // (`activity_records.documents_delivered`, run-analysis-service 2.1). A
  // resumed session keeps its round's profile; the delivery summary merges beside it. Fail-loud.
  recordDocumentsDelivered(activityRecordId: string, delivered: object): Promise<void>;

  // Every row of the attempt is written: the verdict projection's last step
  // for an interactive one (`activity_records.capture_ready_at`,
  // run-analysis-service 2.5). Idempotent: the first stamp stays. Fail-loud.
  markCaptureReady(activityRecordId: string): Promise<void>;
}

let _impl: IArtifactPersister | undefined;

export function registerArtifactPersister(impl: IArtifactPersister): void {
  _impl = impl;
}

export function getArtifactPersister(): IArtifactPersister {
  if (!_impl) {
    throw new Error('IArtifactPersister not wired. Call wireInfrastructurePorts() first.');
  }
  return _impl;
}

export function resetArtifactPersister(): void {
  _impl = undefined;
}
