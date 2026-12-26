import { randomUUID } from 'node:crypto';
import { promises as disk } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { storedFileChangesSchema } from '@rogo/api-schemas';
import { codeReviewL3 } from '../../../../src/change-requests/core/activities/code-review/definition.js';
import { deliveryContract } from '../../../../src/change-requests/core/doer-reviewer/contract.js';
import { writeDoerDelivery } from '../../../../src/change-requests/core/doer-reviewer/delivery.js';
import { attemptStartSchema } from '../../../../src/run-insights/core/activity-replay/attempt-start.js';
import {
  captureWorkspace,
  restoreWorkspace,
  type WorkspaceArchive,
} from '../../../../src/shared/infrastructure/git/workspace.js';
import { developerFacts } from './developer-fixture.js';
import { developmentAgent } from './development-fixture.js';

async function delivered(before: WorkspaceArchive, fs: typeof disk = disk) {
  const root = await fs.mkdtemp(path.join(tmpdir(), 'review-delivery-'));
  try {
    const { worktree } = await restoreWorkspace(before, path.join(root, 'git'));
    await fs.writeFile(path.join(worktree, 'greeting.txt'), 'Hello, world!\n');
    return await captureWorkspace(worktree);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
}

export async function reviewerFixture() {
  const start = await developerFacts(true);
  const { parents, input, cutoff } = start;
  const workspace = await delivered(start.workspace);
  const previous = parents.activityRecords[0];
  if (!previous) throw new Error('Missing prior activity');
  const summary = 'Created greeting.txt containing Hello, world! and a single newline.';
  const payload = storedFileChangesSchema.parse({
    summary: [summary],
    fileChanges: [
      { filePath: 'greeting.txt', operation: 'create', isTest: false, summary: [summary] },
    ],
    steps: [{ step: 'S1', status: 'done' }],
  });
  const outputData = writeDoerDelivery(
    deliveryContract({
      contractId: 'developer@1',
      side: 'doer',
      payloadSchema: storedFileChangesSchema,
    }),
    { summary, payload },
    { identity: { recordId: start.record, levelId: 'developer' }, upstream: input.upstream },
  );
  const producer = {
    ...previous,
    id: start.record,
    phaseId: input.phaseId,
    activityType: input.activityType,
    agentId: start.execution.agentId,
    headAtStart: start.head,
    correlationId: input.correlationId,
    inputData: input,
    outputData,
    startedAt: cutoff,
    completedAt: cutoff,
  };
  const record = randomUUID();
  const { agent, execution } = developmentAgent();
  const {
    type: activityType,
    displayName,
    mode,
    role,
    outputShape,
    contextRequirements,
    structuredContract,
  } = codeReviewL3;
  return attemptStartSchema.parse({
    ...start,
    workspace,
    record,
    execution,
    attempts: [...start.attempts, { ...producer, placement: null }],
    input: {
      ...input,
      activityType,
      stepId: activityType,
      recordId: record,
      correlationId: randomUUID(),
      reviewed: { level: 'developer', recordId: start.record },
      parameters: { assuranceLevel: 3 },
    },
    parents: {
      ...parents,
      agents: [...parents.agents, agent],
      activities: [
        ...parents.activities,
        {
          activityType,
          displayName,
          mode,
          role,
          outputShape,
          contextRequirements,
          structuredContract,
          promptTemplatePath: `_docs/prompts/${activityType}.md`,
        },
      ],
      activityRecords: [...parents.activityRecords, producer].toSorted((a, b) =>
        a.id.localeCompare(b.id),
      ),
    },
  });
}
