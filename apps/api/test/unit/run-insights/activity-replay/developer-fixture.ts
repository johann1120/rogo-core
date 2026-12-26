import { randomUUID } from 'node:crypto';
import { storedReleasePlanSchema } from '@rogo/api-schemas';
import { developer } from '../../../../src/change-requests/core/activities/developer/definition.js';
import { releasePlanner } from '../../../../src/change-requests/core/activities/release-plan/definition.js';
import { renderReleasePlanDocs } from '../../../../src/change-requests/core/activities/release-plan/renderers.js';
import { documentRevisionIdentity } from '../../../../src/change-requests/core/deliverables/document-revision.js';
import { deliveryContract } from '../../../../src/change-requests/core/doer-reviewer/contract.js';
import { writeDoerDelivery } from '../../../../src/change-requests/core/doer-reviewer/delivery.js';
import { attemptStartSchema } from '../../../../src/run-insights/core/activity-replay/attempt-start.js';
import { developmentFacts } from './development-fixture.js';

export const requirement =
  'Create greeting.txt containing exactly Hello, world! followed by one newline. Leave all other tracked files unchanged. Use isolated_shell to check greeting.txt has one line, then run the repository test with run_check.';
export async function developerFixture(codex = false) {
  return attemptStartSchema.parse(await developerFacts(codex));
}

export async function developerFacts(codex: boolean) {
  const title = 'Add a greeting';
  const files = ['greeting.txt'];
  const payload = {
    summary: [requirement],
    phases: [
      {
        id: 'P1',
        title,
        delivers: [requirement],
        files: files.map((path) => ({ path, status: 'new' as const })),
        after: [],
        beyondCode: [],
        satisfies: ['R1'],
        createsFunctionalAreas: [],
        steps: [
          {
            id: 'S1',
            title,
            does: [requirement],
            files,
            doneMeans: [requirement],
            after: [],
            verifies: ['R1'],
          },
        ],
      },
    ],
    documentConformance: [],
    deviations: [],
    claims: [],
  };
  const start = await developmentFacts({
    activity: developer,
    requirement,
    codex,
    testScript: String.raw`node -e "require('node:assert/strict').equal(require('node:fs').readFileSync('greeting.txt','utf8'),'Hello, world!\n')"`,
  });
  const { parents, cutoff } = start;
  const prior = parents.activityRecords[0];
  if (!prior) throw new Error('Missing fixture intake');
  const id = randomUUID();
  const planner = {
    ...prior,
    id,
    activityType: releasePlanner.type,
    outputData: writeDoerDelivery(
      deliveryContract({
        contractId: 'release_plan@1',
        side: 'doer',
        payloadSchema: storedReleasePlanSchema,
      }),
      { summary: requirement, payload },
      { identity: { recordId: id, levelId: 'planner' } },
    ),
  };
  const [plan] = renderReleasePlanDocs({
    crNumber: parents.request.crNumber,
    crSlug: parents.request.slug,
    crTitle: title,
    payload,
  });
  if (!plan) throw new Error('No plan');
  const identity = documentRevisionIdentity(start.cr, id, plan.relativePath, plan.content);
  const current = {
    changeRequestId: parents.request.id,
    activityRecordId: id,
    path: plan.relativePath,
    contentHash: identity.contentHash,
    createdAt: cutoff,
  };
  const docs = parents.documents;
  docs.current.push(current);
  docs.current.sort((a, b) => a.path.localeCompare(b.path));
  docs.contents[identity.contentHash] = plan.content;
  docs.revisions.push({
    ...current,
    id: identity.id,
    writeIntentId: null,
    sequence: 18,
    sourceContentHash: null,
  });
  const phaseId = randomUUID();
  return {
    ...start,
    attempts: [...start.attempts, { ...planner, placement: null }],
    input: {
      ...start.input,
      phaseId,
      stepId: 'developer',
      cycle: 1,
      upstream: [{ level: 'planner', recordId: id }],
    },
    document: {
      phases: [
        {
          id: phaseId,
          phaseNumber: 1,
          phaseName: title,
          description: requirement,
          status: 'in_progress',
          commitSha: null,
          commitMessage: null,
          startedAt: cutoff,
          completedAt: null,
          generation: 1,
          supersededAt: null,
          runId: null,
          createdAt: cutoff,
          updatedAt: cutoff,
          changes: null,
        },
      ],
    },
    parents: {
      ...parents,
      request: { ...parents.request, title },
      activityRecords: [prior, planner].toSorted((a, b) => a.id.localeCompare(b.id)),
      activities: [
        ...parents.activities,
        {
          activityType: releasePlanner.type,
          displayName: releasePlanner.displayName,
          mode: releasePlanner.mode,
          role: releasePlanner.role,
          outputShape: releasePlanner.outputShape,
          structuredContract: releasePlanner.structuredContract,
        },
      ],
    },
  };
}
