import { z } from 'zod';
import type { BudgetContinuationContext } from '../../../../agent-execution/core/ports/BudgetContinuations.port.js';
import type { IGitService } from '../../../../shared/core/ports/GitService.port.js';
import type { IArtifactPersister } from '../../../core/ports/ArtifactPersister.port.js';
import {
  budgetContinuationRefSchema,
  parsedBudgetContinuation,
  sameBudgetOwner,
} from '../../../core/structured-contract/budget-continuation-state.js';
import { VALIDATION_RECORD_KEY } from '../../../core/structured-contract/validation-record.js';

const BASELINE = 'budgetContinuationBaseline';
const markerSchema = z.strictObject({
  version: z.literal(1),
  segment: z.number().int().positive(),
  ref: budgetContinuationRefSchema,
  restoring: z.boolean(),
});
const snapshotSchema = z.strictObject({
  head: z.string().min(1),
  tree: z.string().min(1),
  index: z.string().min(1),
});

// The marker is committed before either restore half. A replacement process completes the same
// immutable file+draft restore before another prompt; it cannot capture half-restored state.
export function continuationBaselineFactory(ports: {
  context: BudgetContinuationContext;
  persister: IArtifactPersister;
  git: Pick<IGitService, 'snapshotWorktree' | 'restoreWorktree'>;
  repositoryId: string;
}) {
  const { context, persister, git, repositoryId } = ports;
  const recordId = context.owner.activityRecordId;
  return async (
    draft: Record<string, unknown>,
    segment: number,
  ): Promise<{ restoreWorkspace(): Promise<void> }> => {
    const current = await persister.readOutputData(recordId);
    const raw = current?.['budgetContinuationBaseline'];
    let marker = raw === undefined ? undefined : markerSchema.parse(raw);
    if (marker !== undefined && marker.segment > segment)
      throw new Error('Continuation baseline is ahead of its driving segment');
    if (marker?.segment !== segment) {
      const envelope = parsedBudgetContinuation(draft['budgetContinuation']);
      if (
        !sameBudgetOwner(envelope.owner, context.owner) ||
        envelope.phase !== 'driving' ||
        envelope.segment !== segment
      )
        throw new Error('Continuation baseline does not match its driving draft');
      const workspace = await git.snapshotWorktree(repositoryId, context.owner.changeRequestId);
      const ref = await context.delegate.persistCheckpoint(context.owner, {
        payload: null,
        draft,
        report: { purpose: 'fallback_baseline', workspace, segment },
        agentSessionId: null,
      });
      marker = { version: 1, segment, ref, restoring: false };
      await persister.mergeOutputData(recordId, { [BASELINE]: marker });
    }
    const saved = await context.delegate.loadCheckpoint(marker.ref, context.owner);
    if (saved.report['purpose'] !== 'fallback_baseline' || saved.report['segment'] !== segment)
      throw new Error('Continuation baseline checkpoint has a different purpose or segment');
    const snapshot = snapshotSchema.parse(saved.report['workspace']);
    const savedState = parsedBudgetContinuation(saved.draft['budgetContinuation']);
    if (
      !sameBudgetOwner(savedState.owner, context.owner) ||
      savedState.phase !== 'driving' ||
      savedState.segment !== segment
    )
      throw new Error('Continuation baseline checkpoint has a foreign draft');
    const baseline = marker;
    const restoreWorkspace = async (): Promise<void> => {
      await persister.mergeOutputData(recordId, { [BASELINE]: { ...baseline, restoring: true } });
      await git.restoreWorktree(repositoryId, context.owner.changeRequestId, snapshot);
      const latest = await persister.readOutputData(recordId);
      const validation = latest?.['validationRecord'];
      await persister.mergeOutputData(recordId, {
        ...saved.draft,
        ...(validation === undefined ? {} : { [VALIDATION_RECORD_KEY]: validation }),
        [BASELINE]: { ...baseline, restoring: false },
      });
    };
    if (marker.restoring) await restoreWorkspace();
    return { restoreWorkspace };
  };
}
