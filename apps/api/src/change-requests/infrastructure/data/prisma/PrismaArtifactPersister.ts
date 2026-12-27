// IArtifactPersister over Prisma + the filesystem — the methods extracted
// verbatim from ActivityExecutor (request-intake detailed design §8.1) so
// every activity, headless or interactive, persists through one seam.
//
// Every document write is fail-loud and retained before this method succeeds.

import path from 'node:path';
import type { PrismaClient } from '@prisma/client';
import type {
  AgentArtifact,
  AgentResult,
  RecordedExecution,
} from '../../../../agent-execution/core/domain/agent.js';
import type { AgentSessionResult } from '../../../../agent-execution/core/ports/AgentSessionRunner.port.js';
import { getLogger } from '../../../../logger.js';
import { OUTPUT_MD, STEPS_DIR } from '../../../core/deliverables/index.js';
import { renderStepOutput } from '../../../core/deliverables/step-output.js';
import type { ReviewEvidenceSummary } from '../../../core/domain/review-evidence.js';
import type {
  ArtifactWriteTarget,
  IArtifactPersister,
} from '../../../core/ports/ArtifactPersister.port.js';
import { getCrDocumentRetention } from '../../../core/ports/CrDocumentRetention.port.js';
import {
  attemptJsonIn,
  markAttemptCaptureReadyIn,
  mergeAttemptJsonIn,
  updateAttemptIn,
} from './PrismaCrStoreAttempts.js';

export class PrismaArtifactPersister implements IArtifactPersister {
  constructor(private readonly prisma: PrismaClient) {}

  // Writes each returned artifact to `{worktreePath}/{relativePath}` and
  // retains its full content. Documents (design.md / plan.yaml / phase-plan.md)
  // land exactly where the downstream reviewer's gatherer reads them (P7-D5).
  // Code changes carry no artifacts — Claude writes source directly.
  // A failed disk/store write fails delivery; cleanup must never lose a required document.
  async persistArtifacts(
    activityRecordId: string,
    stepKey: string,
    agentId: string | null,
    target: ArtifactWriteTarget,
    result: AgentResult,
  ): Promise<void> {
    for (const artifact of result.artifacts) {
      await this.writeArtifact(activityRecordId, stepKey, agentId, target, artifact);
    }
  }

  async writeArtifact(
    activityRecordId: string,
    stepKey: string,
    agentId: string | null,
    target: ArtifactWriteTarget,
    artifact: AgentArtifact,
  ): Promise<void> {
    const documents = getCrDocumentRetention();
    const base = {
      changeRequestId: target.changeRequestId,
      activityRecordId,
      worktreePath: target.worktreePath,
    };
    await documents.write({ ...base, path: artifact.relativePath, content: artifact.content });
    if (target.crDocsDir) {
      const copyPath = path.relative(
        target.worktreePath,
        path.join(target.crDocsDir, STEPS_DIR, stepKey, path.basename(artifact.relativePath)),
      );
      await documents.write({ ...base, path: copyPath, content: artifact.content });
    }
    getLogger().info(
      { activityRecordId, agentId, relativePath: artifact.relativePath },
      'executor.artifact.written',
    );
  }

  // Every activity's typed ActivityOutput lands in its step/cycle folder as
  // output.md — summary up top, full JSON below. This is what makes the CR's
  // step trail complete on disk (reviewers produce no doc artifact, so without
  // this their verdicts would only live in the DB). Both copies are required.
  async persistStepOutput(
    activityRecordId: string,
    stepKey: string,
    activityType: string,
    target: ArtifactWriteTarget,
    result: AgentResult,
  ): Promise<void> {
    if (!target.crDocsDir) return;
    await getCrDocumentRetention().write({
      changeRequestId: target.changeRequestId,
      activityRecordId,
      worktreePath: target.worktreePath,
      path: path.relative(
        target.worktreePath,
        path.join(target.crDocsDir, STEPS_DIR, stepKey, OUTPUT_MD),
      ),
      content: renderStepOutput(activityType, result),
    });
  }

  // Merge the interactive session's terminal result into the record's
  // outputData under `sessionResult`, preserving whatever the activity already
  // stored there (e.g. an assessment draft). Fail-loud — the caller decides
  // whether the failure is tolerable.
  async persistSessionResult(activityRecordId: string, result: AgentSessionResult): Promise<void> {
    const sessionResult: Record<string, unknown> = {
      finalText: result.finalText,
      sessionId: result.sessionId,
      ...(result.usage !== undefined && { usage: result.usage }),
      // `null` is carried through, not dropped: "billed, amount unknown" is a
      // fact the record has to keep, and an absent key would read as "free".
      ...(result.totalCostUsd !== undefined && { totalCostUsd: result.totalCostUsd }),
      ...(result.answeredModel !== undefined && { answeredModel: result.answeredModel }),
      ...(result.resultSubtype !== undefined && { resultSubtype: result.resultSubtype }),
    };
    await this.mergeOutputData(activityRecordId, { sessionResult });
    getLogger().info({ activityRecordId }, 'executor.session_result.persisted');
  }

  async readOutputData(activityRecordId: string): Promise<Record<string, unknown> | null> {
    const record = await attemptJsonIn(this.prisma, activityRecordId, 'outputData');
    if (!record) {
      throw new Error(`activity record ${activityRecordId} not found`);
    }
    return record.value !== null && typeof record.value === 'object'
      ? (record.value as Record<string, unknown>)
      : null;
  }

  async readStepParameters(activityRecordId: string): Promise<Record<string, unknown>> {
    const record = await attemptJsonIn(this.prisma, activityRecordId, 'inputData');
    if (!record) {
      throw new Error(`activity record ${activityRecordId} not found`);
    }
    const input =
      record.value !== null && typeof record.value === 'object'
        ? (record.value as Record<string, unknown>)
        : {};
    const parameters = input['parameters'];
    // `{}` for a record written before parameters were persisted. The
    // contracts that REQUIRE a parameter reject the empty case themselves and
    // say which one is missing — better than this guessing a default.
    return typeof parameters === 'object' && parameters !== null && !Array.isArray(parameters)
      ? (parameters as Record<string, unknown>)
      : {};
  }

  async markDelivered(
    activityRecordId: string,
    sha: string | null,
    status: 'success' | 'failed' | 'blocked' | null,
  ): Promise<void> {
    await updateAttemptIn(this.prisma, activityRecordId, {
      deliveredSha: sha,
      ...(status !== null && { status, completedAt: new Date() }),
    });
  }

  async recordDocumentsDelivered(activityRecordId: string, delivered: object): Promise<void> {
    if (!(await mergeAttemptJsonIn(this.prisma, activityRecordId, 'documents', { ...delivered })))
      throw new Error(`activity record ${activityRecordId} not found`);
  }

  async markCaptureReady(activityRecordId: string): Promise<void> {
    await markAttemptCaptureReadyIn(this.prisma, activityRecordId, new Date());
  }

  // ONE statement (architecture-review Phase 11, the CR store's `mergeAttemptJsonIn`): the merge
  // happens in Postgres, so two concurrent patches of disjoint keys both land — a
  // read-modify-write here lost whichever finished first. Top-level keys only,
  // like `||` and like the fake.
  async saveReviewEvidence(id: string, evidence: ReviewEvidenceSummary): Promise<void> {
    if (!(await mergeAttemptJsonIn(this.prisma, id, 'input', { reviewEvidence: evidence })))
      throw new Error('Missing evidence attempt');
  }

  async mergeOutputData(activityRecordId: string, patch: Record<string, unknown>): Promise<void> {
    if (!(await mergeAttemptJsonIn(this.prisma, activityRecordId, 'output', patch)))
      throw new Error(`activity record ${activityRecordId} not found`);
  }

  // Same shape as `mergeOutputData` but for `inputData` — the only field a
  // hosted session ever overwrites post-creation is `execution`, so this
  // stays a single named key rather than a general merge.
  async recordExecution(activityRecordId: string, execution: RecordedExecution): Promise<void> {
    if (!(await mergeAttemptJsonIn(this.prisma, activityRecordId, 'input', { execution })))
      throw new Error(`activity record ${activityRecordId} not found`);
  }
}
