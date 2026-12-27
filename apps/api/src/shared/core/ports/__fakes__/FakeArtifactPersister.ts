import path from 'node:path';
import type { ReviewEvidenceSummary } from '../../../../change-requests/core/domain/review-evidence.js';
import { FakeProducedDocumentRepository } from './FakeProducedDocumentRepository.js';
// In-memory IArtifactPersister. Records every call so tests can assert the
// save path was exercised; `persistSessionResult` mirrors the real adapter's
// outputData merge against the fake store so integration tests observe the
// same durable shape (`sessionResult` key) the Prisma adapter writes.

import type {
  AgentArtifact,
  AgentResult,
  RecordedExecution,
} from '../../../../agent-execution/core/domain/agent.js';
import type { AgentSessionResult } from '../../../../agent-execution/core/ports/AgentSessionRunner.port.js';
import { OUTPUT_MD, STEPS_DIR } from '../../../../change-requests/core/deliverables/layout.js';
import { renderStepOutput } from '../../../../change-requests/core/deliverables/step-output.js';
import type {
  ArtifactWriteTarget,
  IArtifactPersister,
} from '../../../../change-requests/core/ports/ArtifactPersister.port.js';

import type { InMemoryStore } from './store.js';

export interface PersistedArtifactCall {
  activityRecordId: string;
  stepKey: string;
  agentId: string | null;
  artifact: AgentArtifact;
}

export interface PersistedStepOutputCall {
  activityRecordId: string;
  stepKey: string;
  activityType: string;
}

export class FakeArtifactPersister implements IArtifactPersister {
  readonly writtenArtifacts: PersistedArtifactCall[] = [];
  readonly stepOutputs: PersistedStepOutputCall[] = [];
  readonly sessionResults: { activityRecordId: string; result: AgentSessionResult }[] = [];

  constructor(private readonly store: InMemoryStore) {}

  async writeArtifact(
    activityRecordId: string,
    stepKey: string,
    agentId: string | null,
    target: ArtifactWriteTarget,
    artifact: AgentArtifact,
  ): Promise<void> {
    this.writtenArtifacts.push({ activityRecordId, stepKey, agentId, artifact });
    await this.keep(
      target.changeRequestId,
      activityRecordId,
      artifact.relativePath,
      artifact.content,
    );
    if (target.crDocsDir) {
      await this.keep(
        target.changeRequestId,
        activityRecordId,
        path.relative(
          target.worktreePath,
          path.join(target.crDocsDir, STEPS_DIR, stepKey, path.basename(artifact.relativePath)),
        ),
        artifact.content,
      );
    }
  }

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

  async persistStepOutput(
    activityRecordId: string,
    stepKey: string,
    activityType: string,
    target: ArtifactWriteTarget,
    result: AgentResult,
  ): Promise<void> {
    this.stepOutputs.push({ activityRecordId, stepKey, activityType });
    if (target.crDocsDir) {
      await this.keep(
        target.changeRequestId,
        activityRecordId,
        path.relative(
          target.worktreePath,
          path.join(target.crDocsDir, STEPS_DIR, stepKey, OUTPUT_MD),
        ),
        renderStepOutput(activityType, result),
      );
    }
  }

  private async keep(
    crId: string,
    recordId: string,
    filePath: string,
    content: string,
  ): Promise<void> {
    await new FakeProducedDocumentRepository(this.store).save(crId, recordId, filePath, content);
  }

  persistSessionResult(activityRecordId: string, result: AgentSessionResult): Promise<void> {
    this.sessionResults.push({ activityRecordId, result });
    const sessionResult: Record<string, unknown> = {
      finalText: result.finalText,
      sessionId: result.sessionId,
      ...(result.usage !== undefined && { usage: result.usage }),
      ...(result.totalCostUsd !== undefined && { totalCostUsd: result.totalCostUsd }),
      ...(result.answeredModel !== undefined && { answeredModel: result.answeredModel }),
      ...(result.resultSubtype !== undefined && { resultSubtype: result.resultSubtype }),
    };
    return this.mergeOutputData(activityRecordId, { sessionResult });
  }

  readOutputData(activityRecordId: string): Promise<Record<string, unknown> | null> {
    const record = this.store.activityRecords.get(activityRecordId);
    if (!record) {
      return Promise.reject(new Error(`activity record ${activityRecordId} not found`));
    }
    return Promise.resolve(record.outputData);
  }

  readStepParameters(activityRecordId: string): Promise<Record<string, unknown>> {
    const record = this.store.activityRecords.get(activityRecordId);
    if (!record) {
      return Promise.reject(new Error(`activity record ${activityRecordId} not found`));
    }
    const parameters = record.inputData?.['parameters'];
    return Promise.resolve(
      typeof parameters === 'object' && parameters !== null && !Array.isArray(parameters)
        ? (parameters as Record<string, unknown>)
        : {},
    );
  }

  markDelivered(
    activityRecordId: string,
    sha: string | null,
    status: 'success' | 'failed' | 'blocked' | null,
  ): Promise<void> {
    const record = this.store.activityRecords.get(activityRecordId);
    if (!record) {
      return Promise.reject(new Error(`activity record ${activityRecordId} not found`));
    }
    record.deliveredSha = sha;
    if (status !== null) {
      record.status = status;
      record.completedAt = new Date();
    }
    record.updatedAt = new Date();
    return Promise.resolve();
  }

  recordDocumentsDelivered(activityRecordId: string, delivered: object): Promise<void> {
    const record = this.store.activityRecords.get(activityRecordId);
    if (!record) {
      return Promise.reject(new Error(`activity record ${activityRecordId} not found`));
    }
    record.documentsDelivered = { ...record.documentsDelivered, ...delivered };
    record.updatedAt = new Date();
    return Promise.resolve();
  }

  markCaptureReady(activityRecordId: string): Promise<void> {
    const record = this.store.activityRecords.get(activityRecordId);
    if (!record) {
      return Promise.reject(new Error(`activity record ${activityRecordId} not found`));
    }
    record.captureReadyAt ??= new Date();
    return Promise.resolve();
  }

  saveReviewEvidence(id: string, evidence: ReviewEvidenceSummary): Promise<void> {
    const record = this.store.activityRecords.get(id);
    if (!record) return Promise.reject(new Error('Missing evidence attempt'));
    record.inputData = { ...record.inputData, reviewEvidence: evidence };
    return Promise.resolve();
  }

  mergeOutputData(activityRecordId: string, patch: Record<string, unknown>): Promise<void> {
    const record = this.store.activityRecords.get(activityRecordId);
    if (!record) {
      return Promise.reject(new Error(`activity record ${activityRecordId} not found`));
    }
    record.outputData = { ...record.outputData, ...patch };
    record.updatedAt = new Date();
    return Promise.resolve();
  }

  recordExecution(activityRecordId: string, execution: RecordedExecution): Promise<void> {
    const record = this.store.activityRecords.get(activityRecordId);
    if (!record) {
      return Promise.reject(new Error(`activity record ${activityRecordId} not found`));
    }
    record.inputData = { ...record.inputData, execution };
    record.updatedAt = new Date();
    return Promise.resolve();
  }
}
