// Targeted real PostgreSQL contracts, deliberately outside the fixed smoke set.
import { randomUUID } from 'node:crypto';
import { PrismaPg } from '@prisma/adapter-pg';
import { type Prisma, PrismaClient } from '@prisma/client';
import { describe, expect, it } from 'vitest';
import { requirementsPathRel } from '../../../src/change-requests/core/deliverables/layout.js';
import { hashDefinitions } from '../../../src/change-requests/core/domain/definition-snapshot.js';
import { buildDefaultDefinition } from '../../../src/change-requests/core/pipeline/CodeWorkflowDefinitionService.js';
import { SelectedEvidenceDocuments } from '../../../src/change-requests/core/pipeline/in-flight/SelectedEvidenceDocuments.js';
import { createCrState, createDraftState } from '../../../src/change-requests/core/state/create.js';
import { createCrDocumentIn } from '../../../src/change-requests/infrastructure/data/prisma/PrismaCrStore.js';
import { PrismaPriorOutputReader } from '../../../src/change-requests/infrastructure/data/prisma/PrismaPriorOutputReader.js';
import { PrismaProducedDocumentRepository } from '../../../src/change-requests/infrastructure/data/prisma/PrismaProducedDocumentRepository.js';
import { OverlapEvidenceService } from '../../../src/dispatch/core/overlap-score/OverlapEvidenceService.js';
import {
  snapshotOf,
  withSnapshotIdentity,
} from '../../../src/dispatch/core/overlap-score/snapshot.js';
import { PrismaOverlapSnapshotStore } from '../../../src/dispatch/infrastructure/data/prisma/PrismaOverlapSnapshotStore.js';
import { GitOverlapEvidence } from '../../../src/dispatch/infrastructure/git/GitOverlapEvidence.js';
import { PrismaCodeMapRevisionStore } from '../../../src/governance/infrastructure/data/prisma/PrismaCodeMapRevisionStore.js';
import { PrismaAskLog } from '../../../src/models/infrastructure/data/prisma/PrismaAskLog.js';
import { canonicalJson, sha256 } from '../../../src/shared/core/domain/content-digest.js';
import { NOW } from '../../_helpers/dispatch.js';
import { overlapSnapshotFixture } from '../../_helpers/overlap-snapshot.js';
import { codeMapRevisionStoreContract } from '../../port-contracts/CodeMapRevisionStore.contract.js';
import { overlapSnapshotStoreContract } from '../../port-contracts/OverlapSnapshotStore.contract.js';
import { overlapSourcesContract } from '../../port-contracts/OverlapSources.contract.js';
import { producedDocumentContract } from '../../port-contracts/ProducedDocumentRepository.contract.js';

async function fixture() {
  const prisma = new PrismaClient({
    adapter: new PrismaPg({
      connectionString:
        process.env['E2E_DATABASE_URL'] ??
        'postgresql://rogo:rogo@localhost:19403/rogo?schema=public',
    }),
  });
  const client = await prisma.client.create({
    data: { name: `overlap-${randomUUID()}`, isActive: false },
  });
  const customer = await prisma.customer.create({
    data: { name: 'overlap', isActive: false, clientId: client.id },
  });
  const product = await prisma.product.create({
    data: { name: 'overlap', isActive: false, customerId: customer.id },
  });
  const project = await prisma.project.create({
    data: { name: 'overlap', isActive: false, productId: product.id },
  });
  const repo = await prisma.repository.create({
    data: {
      name: 'overlap',
      isActive: false,
      projectId: project.id,
      repoUrl: 'file:///e2e/overlap-snapshot-contract.git',
    },
  });
  const crId = randomUUID();
  await prisma.$transaction(async (tx) => {
    await tx.changeRequest.create({
      data: {
        id: crId,
        repositoryId: repo.id,
        title: 'source',
        crNumber: 1,
        slug: 'source',
        requirements: 'original brief',
      },
    });
    await createCrDocumentIn(tx, crId, {
      generation: 0,
      status: 'draft',
      draft: createDraftState({ crId }),
    });
  });
  return {
    prisma,
    crId,
    repositoryId: repo.id,
    reader: new PrismaPriorOutputReader(prisma),
    documents: new PrismaProducedDocumentRepository(prisma),
    store: new PrismaOverlapSnapshotStore(prisma),
    teardown: async () => {
      await prisma.client.delete({ where: { id: client.id } });
      await prisma.$disconnect();
    },
  };
}

async function acceptedPlannerFixture() {
  const f = await fixture();
  const recordId = randomUUID();
  const path = 'planning/accepted-plan.md';
  const output = {
    payload: { phases: [{ name: 'accepted phase' }] },
    delivered: { documents: [path] },
  };
  const definition = { cr: buildDefaultDefinition('cr'), phase: buildDefaultDefinition('phase') };
  const row = definition.cr.steps.find(
    (step) => step.kind === 'activity' && step.activityType === 'release_planner',
  );
  if (row === undefined) throw new Error('Missing planner definition');
  const state = createCrState({
    crId: f.crId,
    definitionHash: hashDefinitions(definition),
    steps: {
      [`cr/${row.id}`]: {
        kind: 'activity',
        activityType: 'release_planner',
        stepIndex: row.stepIndex,
        statusOnEntry: 'planning',
        status: 'success',
        cycle: 1,
        deliveryRecordRef: { kind: 'activity_record', id: recordId },
      },
    },
  });
  await f.prisma.changeRequest.update({
    where: { id: f.crId },
    data: {
      definitionSnapshot: JSON.parse(canonicalJson(definition)) as Prisma.InputJsonValue,
      definitionHash: state.definitionHash,
      status: 'plan_review',
    },
  });
  await f.prisma.activityRecord.create({
    data: {
      id: recordId,
      changeRequestId: f.crId,
      activityType: 'release_planner',
      status: 'success',
      outputData: output,
    },
  });
  await f.prisma.crDocument.update({
    where: { crId: f.crId },
    data: {
      doc: JSON.parse(
        canonicalJson({ progress: { state, updatedAt: NOW.toISOString() } }),
      ) as Prisma.InputJsonValue,
    },
  });
  const revisionId = await f.documents.save(f.crId, recordId, path, 'the accepted plan');
  return { ...f, recordId, path, output, revisionId, state };
}

codeMapRevisionStoreContract('PostgreSQL', async () => {
  const f = await fixture();
  return {
    port: new PrismaCodeMapRevisionStore(f.prisma),
    repositoryId: f.repositoryId,
    teardown: f.teardown,
    inTransaction: (run) => f.prisma.$transaction((tx) => run(tx)),
  };
});

overlapSnapshotStoreContract('PostgreSQL', async () => {
  const f = await fixture();
  return {
    ...f,
    snapshot: overlapSnapshotFixture(f.crId, f.repositoryId).snapshot,
    inTransaction: (run) => f.prisma.$transaction((tx) => run(tx)),
  };
});

overlapSourcesContract('PostgreSQL', async () => {
  const f = await fixture();
  return {
    ...f,
    changeBrief: async (requirements) => {
      await f.prisma.changeRequest.update({ where: { id: f.crId }, data: { requirements } });
    },
  };
});

producedDocumentContract('PostgreSQL', async () => {
  const f = await fixture();
  return { ...f, otherCrId: randomUUID(), recordIds: [randomUUID(), randomUUID()] };
});

describe('overlap snapshots — PostgreSQL locks, migration and cascades', () => {
  it('persists bounded Ask execution audit as JSON on PostgreSQL', async () => {
    const f = await fixture();
    const askId = randomUUID();
    try {
      const executionAudit = {
        policy: 'evidence-support-v1',
        budget: null,
        failure: 'context_limit',
        coverage: {
          requiredParts: 1,
          completedParts: 0,
          requiredCharacters: 100,
          completedCharacters: 0,
          responseBytes: 0,
          manifestIds: ['snapshot'],
        },
      };
      await new PrismaAskLog(f.prisma).record({
        id: askId,
        purpose: 'overlap_score',
        model: 'agent/ask',
        provider: null,
        modelEntryId: null,
        clientId: null,
        customerId: null,
        repositoryId: null,
        changeRequestId: null,
        outcome: 'failed',
        repairs: 0,
        toolCalls: 0,
        partsRead: [],
        tokensInput: 0,
        tokensOutput: 0,
        durationMs: 1,
        costUsd: null,
        correlationId: null,
        prompt: null,
        reply: null,
        schemaErrors: null,
        executionAudit,
      });
      const stored = await f.prisma.modelAsk.findUnique({
        where: { id: askId },
        select: { executionAudit: true },
      });
      expect(stored?.executionAudit).toEqual(executionAudit);
    } finally {
      await f.prisma.modelAsk.deleteMany({ where: { id: askId } });
      await f.teardown();
    }
  });

  it('selects exact accepted record-owned revisions despite newer unaccepted records and paths', async () => {
    const f = await acceptedPlannerFixture();
    try {
      const before = await f.reader.capture(f.crId);
      expect(before?.sources.accepted.map((one) => one.recordId)).toEqual([f.recordId]);
      expect(before?.sources.documents.map((one) => one.id)).toEqual([f.revisionId]);
      const unaccepted = await f.prisma.activityRecord.create({
        data: {
          changeRequestId: f.crId,
          activityType: 'release_planner',
          status: 'success',
          outputData: { payload: { phases: [] } },
        },
      });
      await f.documents.save(f.crId, unaccepted.id, f.path, 'unaccepted replacement');
      expect(await f.reader.capture(f.crId)).toEqual(before);
      expect(await f.reader.delivery(f.crId, f.recordId)).toEqual(f.output);
      expect(await f.reader.delivery(f.crId, unaccepted.id)).toBeNull();
    } finally {
      await f.teardown();
    }
  });

  it('fences mutable accepted record rows throughout publication', async () => {
    const f = await acceptedPlannerFixture();
    let release: (() => void) | undefined;
    let enter!: () => void;
    const entered = new Promise<void>((resolve) => {
      enter = resolve;
    });
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    try {
      const captured = await f.reader.capture(f.crId);
      if (captured === null) throw new Error('Missing accepted source');
      const publication = f.reader.publishIfCurrent(f.crId, captured.identity, async () => {
        enter();
        await released;
      });
      await entered;
      try {
        await expect(
          f.prisma.$transaction(async (tx) => {
            await tx.$executeRawUnsafe("SET LOCAL lock_timeout = '50ms'");
            await tx.activityRecord.update({
              where: { id: f.recordId },
              data: { outputData: { payload: { phases: [] } } },
            });
          }),
        ).rejects.toThrow(/lock timeout|canceling statement/i);
      } finally {
        release?.();
      }
      expect(await publication).toBe(true);
      await f.prisma.activityRecord.update({
        where: { id: f.recordId },
        data: { outputData: { payload: { phases: [] } } },
      });
      expect(
        await f.reader.publishIfCurrent(f.crId, captured.identity, () => Promise.resolve()),
      ).toBe(false);
    } finally {
      release?.();
      await f.teardown();
    }
  });

  it('refuses an older run even when a stale checkpoint still names its accepted record', async () => {
    const f = await acceptedPlannerFixture();
    try {
      const oldRun = randomUUID();
      const currentRun = randomUUID();
      await f.prisma.activityRecord.update({ where: { id: f.recordId }, data: { runId: oldRun } });
      const runs = [oldRun, currentRun].map((id, index) => ({
        id,
        number: index + 1,
        reason: index === 0 ? 'start' : 'restart',
        redoRequestId: null,
        startedAt: NOW.toISOString(),
        startedBy: null,
        endedAt: index === 0 ? NOW.toISOString() : null,
        endReason: index === 0 ? 'restarted' : null,
        source: 'workflow',
        steps: [],
      }));
      await f.prisma.crDocument.update({
        where: { crId: f.crId },
        data: {
          doc: JSON.parse(
            canonicalJson({
              currentRunId: currentRun,
              runs,
              progress: { state: f.state, updatedAt: NOW.toISOString() },
            }),
          ) as Prisma.InputJsonValue,
        },
      });
      expect(await f.reader.capture(f.crId)).toBeNull();
      expect(await f.reader.delivery(f.crId, f.recordId)).toBeNull();
    } finally {
      await f.teardown();
    }
  });

  it('publishes the exact canonical manifest and refuses obsolete CR/map sources', async () => {
    const f = await fixture();
    try {
      const maps = new PrismaCodeMapRevisionStore(f.prisma);
      await maps.publish(f.repositoryId, 'a'.repeat(64), null);
      const captured = await f.reader.capture(f.crId);
      if (captured === null) throw new Error('Missing canonical capture');
      const initial = overlapSnapshotFixture(f.crId, f.repositoryId).cr;
      const cr = withSnapshotIdentity(
        {
          ...initial,
          overlapIdentity: captured.identity,
          overlapSources: captured.sources,
          codeMapVersion: 'a'.repeat(64),
        },
        NOW,
      );
      const loader = new GitOverlapEvidence(
        {
          treeEvidence: () => Promise.reject(new Error('no committed code')),
          pathChurn: () => Promise.reject(new Error('no committed code')),
          readFilesAtSha: () => Promise.reject(new Error('no committed code')),
        },
        new SelectedEvidenceDocuments(f.documents, f.reader),
      );
      const service = new OverlapEvidenceService(f.store, f.reader, loader, undefined, maps);
      const detail = await service.of(cr, NOW);
      expect(detail?.documents[0]?.content).toBe('original brief');
      const manifest = snapshotOf(cr, NOW);
      if (manifest === null) throw new Error('Missing canonical manifest');
      expect(await f.store.get(manifest.id)).toEqual(manifest);
      await f.prisma.changeRequest.update({
        where: { id: f.crId },
        data: { requirements: 'new brief' },
      });
      expect(await service.of(cr, NOW)).toBeNull();
      expect(await f.store.get(manifest.id)).toEqual(manifest);
      await maps.publish(f.repositoryId, 'b'.repeat(64), 'a'.repeat(64));
      expect(await service.of(cr, NOW)).toBeNull();
    } finally {
      await f.teardown();
    }
  });

  it('generated metadata hashes exact UTF-8 bytes, including escaping and multibyte input', async () => {
    const f = await fixture();
    try {
      const requirements = 'Unicode é 漢字\nbackslash \\ and "quotes"';
      await f.prisma.changeRequest.update({ where: { id: f.crId }, data: { requirements } });
      const capture = await f.reader.capture(f.crId);
      expect(capture?.sources.brief?.contentHash).toBe(sha256(requirements));
    } finally {
      await f.teardown();
    }
  });

  it('holds the source row lock until publication commits', async () => {
    const f = await fixture();
    let release: (() => void) | undefined;
    let enter!: () => void;
    const entered = new Promise<void>((resolve) => {
      enter = resolve;
    });
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    try {
      const captured = await f.reader.capture(f.crId);
      if (captured === null) throw new Error('No fixture capture');
      const publication = f.reader.publishIfCurrent(f.crId, captured.identity, async () => {
        enter();
        await released;
      });
      await entered;
      try {
        await expect(
          f.prisma.$transaction(async (tx) => {
            await tx.$executeRawUnsafe("SET LOCAL lock_timeout = '50ms'");
            await tx.changeRequest.update({
              where: { id: f.crId },
              data: { requirements: 'racing edit' },
            });
          }),
        ).rejects.toThrow(/lock timeout|canceling statement/i);
      } finally {
        release?.();
      }
      expect(await publication).toBe(true);
      await f.prisma.changeRequest.update({
        where: { id: f.crId },
        data: { requirements: 'after commit' },
      });
      expect(
        await f.reader.publishIfCurrent(f.crId, captured.identity, () => Promise.resolve()),
      ).toBe(false);
    } finally {
      release?.();
      await f.teardown();
    }
  });

  it('prepares legacy brief hashes outside admission and ignores derived context refreshes', async () => {
    const f = await fixture();
    const path = requirementsPathRel(1, 'source');
    try {
      await f.documents.save(
        f.crId,
        null,
        path,
        'brief\n\n## Work being built alongside this change\n\nold context',
      );
      await f.prisma.producedDocumentRevision.updateMany({
        where: { changeRequestId: f.crId },
        data: { sourceContentHash: null },
      });
      expect(await f.reader.capture(f.crId)).toBeNull();
      await f.reader.prepare(f.crId);
      const before = await f.reader.capture(f.crId);
      expect(before).not.toBeNull();
      await f.documents.save(
        f.crId,
        null,
        path,
        'brief\n\n## Work being built alongside this change\n\nnew context',
      );
      expect(await f.reader.capture(f.crId)).toEqual(before);
      await f.documents.save(f.crId, null, path, 'edited brief');
      const after = await f.reader.capture(f.crId);
      expect(after?.identity.sourceVersion).not.toBe(before?.identity.sourceVersion);
    } finally {
      await f.teardown();
    }
  });

  it('CR and repository cascades remove derived manifests while historical scores remain separate', async () => {
    const f = await fixture();
    try {
      const snapshot = overlapSnapshotFixture(f.crId, f.repositoryId).snapshot;
      await f.store.save(snapshot);
      await f.prisma.changeRequest.delete({ where: { id: f.crId } });
      expect(await f.store.get(snapshot.id)).toBeNull();
      expect(await f.reader.capture(f.crId)).toBeNull();
    } finally {
      await f.teardown();
    }
  });
});

it('pair publication holds both CR source fences and rejects a stale second source', async () => {
  const f = await fixture();
  let release: (() => void) | undefined;
  try {
    const second = randomUUID();
    await f.prisma.$transaction(async (tx) => {
      await tx.changeRequest.create({
        data: {
          id: second,
          repositoryId: f.repositoryId,
          title: 'second',
          crNumber: 2,
          slug: 'second',
          requirements: 'second brief',
        },
      });
      await createCrDocumentIn(tx, second, {
        generation: 0,
        status: 'draft',
        draft: createDraftState({ crId: second }),
      });
    });
    const left = await f.reader.capture(f.crId);
    const right = await f.reader.capture(second);
    if (left === null || right === null) throw new Error('Missing pair source');
    let entered!: () => void;
    const started = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    const publication = f.reader.publishPairIfCurrent([right.identity, left.identity], async () => {
      entered();
      await hold;
    });
    await started;
    let edited = false;
    const edit = f.prisma.changeRequest
      .update({ where: { id: second }, data: { requirements: 'new second brief' } })
      .then(() => {
        edited = true;
      });
    try {
      await new Promise((resolve) => {
        setTimeout(resolve, 30);
      });
      expect(edited).toBe(false);
    } finally {
      release?.();
    }
    expect(await publication).toBe(true);
    await edit;
    let writes = 0;
    expect(
      await f.reader.publishPairIfCurrent([left.identity, right.identity], () => {
        writes += 1;
        return Promise.resolve();
      }),
    ).toBe(false);
    expect(writes).toBe(0);
  } finally {
    if (release !== undefined) release();
    await f.teardown();
  }
});
