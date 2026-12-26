import { randomUUID } from 'node:crypto';
import { documentRevisionIdentity } from '../../../../src/change-requests/core/deliverables/document-revision.js';
import type { AttemptStartEvidence } from '../../../../src/run-insights/core/activity-replay/attempt-start.js';

export function replayFixture(text = 'original input') {
  const cr = randomUUID();
  const repository = randomUUID();
  const customer = randomUUID();
  const client = randomUUID();
  const project = randomUUID();
  const product = randomUUID();
  const agentId = randomUUID();
  const activityType = 'fixture';
  const cutoff = '2026-12-24T12:00:00.000Z';
  const record = randomUUID();
  const prior = {
    id: record,
    changeRequestId: cr,
    phaseId: null,
    activityType,
    agentId,
    status: 'failed',
    attemptNumber: 1,
    maxAttempts: 3,
    inputData: { evidence: 'before' },
    outputData: null,
    errorMessage: null,
    deliveryError: null,
    failureClass: null,
    errorDetail: null,
    correlationId: null,
    deliveredSha: null,
    submitAttempts: null,
    lastRejection: null,
    submitRejections: null,
    startedAt: null,
    completedAt: null,
    lastProgressAt: null,
    headAtStart: null,
    timing: null,
    caps: null,
    trigger: null,
    documentsDelivered: null,
    deploySha: null,
    taskQueue: null,
    captureReadyAt: null,
    runId: null,
    roundId: null,
    seatKind: null,
    seatKey: null,
    stepKey: null,
    runNumber: null,
    roundNumber: null,
    seat: null,
    reviewThreads: null,
    createdAt: cutoff,
    updatedAt: cutoff,
  };
  const path = '_rogo/change-requests/CR-1-test/requirements.md';
  const identity = documentRevisionIdentity(cr, record, path, text);
  const current = {
    changeRequestId: cr,
    activityRecordId: record,
    path,
    contentHash: identity.contentHash,
    createdAt: cutoff,
  };
  const parents = {
    documents: {
      current: [current],
      revisions: [
        { ...current, id: identity.id, writeIntentId: null, sequence: 17, sourceContentHash: null },
      ],
      exports: [],
      contents: { [identity.contentHash]: text },
    },
    client: { id: client, name: 'test' },
    customer: { id: customer, clientId: client, name: 'test' },
    product: { id: product, customerId: customer, name: 'test' },
    project: { id: project, productId: product, name: 'test' },
    repository: {
      id: repository,
      projectId: project,
      name: 'sample-repo',
      clonePath: 'repos/sample-repo',
    },
    request: {
      id: cr,
      repositoryId: repository,
      status: 'draft',
      crNumber: 1,
      slug: 'test',
      title: 'test',
    },
    activities: [
      {
        activityType,
        displayName: 'fixture',
        mode: 'agent',
        role: 'coder',
        outputShape: 'code_change',
      },
    ],
    agents: [{ id: agentId, type: 'null', harness: 'none' }],
    models: [],
    providers: [],
    activityRecords: [prior],
  };
  const start: AttemptStartEvidence = {
    schema: 1,
    cr,
    repository,
    head: null,
    record,
    attempt: 2,
    cutoff,
    generation: 3,
    version: 10,
    document: {},
    input: { activityType, changeRequestId: cr, recordId: record, attempt: 2 },
    execution: { agentId, harness: 'none' },
    parents,
    attempts: [{ ...prior, placement: null }],
    gaps: [],
  };
  return { start, parents, paths: { worktree: '/trial/worktree', origin: '/trial/origin.git' } };
}
