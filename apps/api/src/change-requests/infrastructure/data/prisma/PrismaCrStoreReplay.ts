import { Prisma, type PrismaClient } from '@prisma/client';
import { normalizeRepoPath } from '@rogo/api-schemas/primitives';
import { z } from 'zod';
import {
  type AttemptStartEvidence,
  attemptStartSchema,
} from '../../../../run-insights/core/activity-replay/attempt-start.js';
import { safeFacts } from '../../../../run-insights/core/domain/safe-facts.js';
import { canonicalJson, sha256 } from '../../../../shared/core/domain/content-digest.js';
import {
  PrismaBlobStore,
  readBlobsIn,
} from '../../../../shared/infrastructure/data/prisma/PrismaBlobStore.js';
import { pendingInputsOf } from '../../../core/domain/cr-store/apply.js';
import { assertAttemptStart, seatColumnOf } from '../../../core/domain/cr-store/attempt.js';
import { crExportEntrySchema, exportOpId } from '../../../core/domain/cr-store/export.js';
import { assertCrState } from '../../../core/state/assert.js';
import { statusOf } from '../../../core/state/status.js';
import { revisionMetadataIn } from './PrismaProducedDocumentRepository.js';
export function replayQuery(cr: string, customer: string, repository: string): string {
  for (const id of [cr, customer, repository])
    if (!/^[0-9a-f-]{36}$/.test(id)) throw new Error('Invalid replay scope');
  return `SELECT json_build_object(
    'cutoff', transaction_timestamp(), 'schemaVersion', (select max(migration_name) from public._prisma_migrations where finished_at is not null),
    'customer', d.customer_id, 'repository', c.repository_id, 'cr', c.id, 'number', c.cr_number, 'clone', r.clone_path,
    'generation',d.generation,'version',d.version,'document',d.doc,
    'request',json_build_object('title',c.title,'description',c.description,'branch',c.feature_branch_name,'target',c.target_branch),
    'settings',c.settings_snapshot,'definitions',c.definition_snapshot,
    'attempts',coalesce((select json_agg(json_build_object(
      'id',a.id,'run',a.run_id,'runNumber',a.run,'phase',a.phase_id,'step',a.activity_type,'stepKey',a.step_key,'cycle',a.round,'seat',a.seat,
      'attempt',a.attempt_number,'head',a.head_at_start,'delivered',a.delivered_sha,'input',a.input_data,'output',a.output_data,
      'trigger',a.trigger,'agent',a.agent_id,'deployment',a.deploy_sha,'caps',a.caps,'documents',a.documents_delivered,
      'started',a.started_at,'ended',a.completed_at,'status',a.status,
      'sessions',(select json_agg(json_build_object('model',s.model,'actual',s.answered_model,'harness',s.harness,'prompt',s.prompt_hash,'config',s.config_hash,'status',s.status,'tokensIn',s.tokens_input,'tokensOut',s.tokens_output,'cost',s.api_cost_usd) order by s.started_at) from agent_execution.agent_sessions s where s.activity_record_id=a.id and (s.customer_id is null or s.customer_id=d.customer_id))
      ) order by a.created_at) from change_requests.activity_records a where a.change_request_id=c.id),'[]')
    ) from change_requests.change_requests c join change_requests.cr d on d.cr_id=c.id join organization.repositories r on r.id=c.repository_id
    where c.id='${cr}' and d.customer_id='${customer}' and r.id='${repository}'`;
}

export async function exportReplayParents(
  prisma: PrismaClient,
  cr: string,
  agentId: string,
  activityType: string,
) {
  return prisma.$transaction(
    async (tx) => {
      const {
        repository: {
          project: {
            product: {
              customer: { client, ...customer },
              ...product
            },
            ...project
          },
          ...repository
        },
        activityRecords,
        ...request
      } = await tx.changeRequest.findUniqueOrThrow({
        where: { id: cr },
        omit: { worktreePath: true, prUrl: true, requirementsContentHash: true },
        include: {
          repository: {
            omit: { repoUrl: true },
            include: {
              project: {
                include: { product: { include: { customer: { include: { client: true } } } } },
              },
            },
          },
          activityRecords: { omit: { sessionPath: true }, orderBy: { id: 'asc' } },
        },
      });
      const ids = new Set([agentId]);
      const types = new Set([activityType]);
      for (const row of activityRecords) {
        if (row.agentId) ids.add(row.agentId);
        types.add(row.activityType);
      }
      const activities = await tx.activity.findMany({
        where: { activityType: { in: [...types] } },
        orderBy: { activityType: 'asc' },
      });
      const agents = await tx.agent.findMany({
        where: { id: { in: [...ids] } },
        orderBy: { id: 'asc' },
      });
      const modelIds = agents.flatMap((a) =>
        a.modelEntryId ? [a.modelEntryId, ...a.fallbackEntryIds] : a.fallbackEntryIds,
      );
      const models = await tx.modelEntry.findMany({
        where: { id: { in: modelIds } },
        orderBy: { id: 'asc' },
        omit: { settings: true },
      });
      const providers = await tx.provider.findMany({
        where: { id: { in: models.map((m) => m.providerId) } },
        orderBy: { id: 'asc' },
        omit: { baseUrl: true, account: true, settings: true },
      });
      return {
        client,
        customer,
        product,
        project,
        repository,
        request,
        activities,
        agents,
        models,
        providers,
        activityRecords,
        documents: await readDocuments(tx, cr),
      };
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
  );
}

export function trialDatabase(trialId: string) {
  return `rogo_replay_${z.uuidv4().parse(trialId).replaceAll('-', '')}`;
}

const retained = z.strictObject({
  changeRequestId: z.uuid(),
  path: z
    .string()
    .min(1)
    .refine((value) => normalizeRepoPath(value) === value && !value.includes('\0')),
  activityRecordId: z.uuid().nullable(),
  contentHash: z.string().regex(/^[0-9a-f]{64}$/),
  createdAt: z.iso.datetime(),
});
const documents = z.strictObject({
  current: z.array(retained),
  revisions: z.array(
    retained.extend({
      sequence: z.int().positive(),
      id: z.string(),
      sourceContentHash: z.string().nullable(),
      writeIntentId: z.string().nullable(),
    }),
  ),
  contents: z.record(z.string(), z.string()),
  exports: z.array(
    z.strictObject({
      id: z.uuid(),
      crId: z.uuid(),
      version: z.null(),
      opId: z.string(),
      change: crExportEntrySchema,
      at: z.iso.datetime(),
      exportedAt: z.iso.datetime().nullable(),
      activityRecordId: z.uuid().nullable(),
    }),
  ),
});

async function readDocuments(tx: Prisma.TransactionClient, cr: string) {
  const revisions = await revisionMetadataIn(tx, cr);
  const current = await tx.producedDocument.findMany({
    where: { changeRequestId: cr },
    orderBy: { path: 'asc' },
  });
  const exports = await tx.crOutbox.findMany({
    where: { crId: cr, version: null, opId: { startsWith: 'export:' } },
    orderBy: { id: 'asc' },
  });
  const digests = new Set([...current, ...revisions].map((row) => row.contentHash));
  const blobs = await readBlobsIn(tx, 'change-requests', [...digests]);
  const contents = new Map<string, string>();
  for (const digest of digests) {
    const blob = blobs.get(digest);
    if (!blob) throw new Error(`Missing retained document blob: ${digest}`);
    const text =
      blob.value instanceof Uint8Array
        ? Buffer.from(blob.value).toString('utf8')
        : canonicalJson(blob.value);
    if (sha256(text) !== digest) throw new Error(`Corrupt retained document blob: ${digest}`);
    contents.set(digest, text);
  }
  return { current, revisions, exports, contents: Object.fromEntries(contents) };
}

function verifyDocuments(start: AttemptStartEvidence, docs: z.infer<typeof documents>) {
  const contents = new Map(Object.entries(docs.contents));
  const hashes = new Set([...docs.current, ...docs.revisions].map((r) => r.contentHash));
  if (contents.size !== hashes.size) throw new Error('Unexpected document blob inventory');
  for (const row of [...docs.current, ...docs.revisions]) {
    const text = contents.get(row.contentHash);
    if (row.changeRequestId !== start.cr || Date.parse(row.createdAt) > Date.parse(start.cutoff))
      throw new Error('Foreign or future revision');
    if (text === undefined || sha256(text) !== row.contentHash)
      throw new Error('Missing or changed retained document');
  }
  const revisions = new Map(docs.revisions.map((r) => [r.id, r]));
  for (const row of docs.exports) {
    const revision = revisions.get(row.change.revisionId);
    if (
      !revision ||
      row.crId !== start.cr ||
      row.opId !== exportOpId(revision.id) ||
      row.change.path !== revision.path ||
      row.change.digest !== revision.contentHash ||
      row.change.activityRecordId !== revision.activityRecordId ||
      row.activityRecordId !== revision.activityRecordId ||
      Date.parse(row.at) > Date.parse(start.cutoff) ||
      (row.exportedAt !== null && Date.parse(row.exportedAt) > Date.parse(start.cutoff))
    )
      throw new Error('Inconsistent document export');
  }
}

async function restoreDocuments(
  prisma: PrismaClient,
  tx: Tx,
  start: AttemptStartEvidence,
  docs: z.infer<typeof documents>,
) {
  const owner = new PrismaBlobStore(prisma);
  for (const [digest, text] of Object.entries(docs.contents)) {
    await owner.putIn(tx, 'change-requests', digest, Buffer.from(text), 'document');
    await owner.refIn(
      tx,
      'change-requests',
      { kind: 'change_request', id: start.cr },
      'document',
      digest,
    );
  }
  await tx.producedDocumentRevision.createMany({ data: docs.revisions });
  await tx.producedDocument.createMany({ data: docs.current });
  await tx.crOutbox.createMany({ data: docs.exports });
  if (docs.revisions.length > 0)
    await tx.$queryRaw`SELECT setval(pg_get_serial_sequence('change_requests.produced_document_revisions','sequence'),(SELECT max(sequence) FROM change_requests.produced_document_revisions))`;
  if (canonicalJson(await readDocuments(tx, start.cr)) !== canonicalJson(docs))
    throw new Error('Restored revision inventory differs');
}

const row = z.looseObject({ id: z.uuid() });
const parents = z.strictObject({
  documents,
  client: row,
  customer: row.extend({ clientId: z.uuid() }),
  product: row.extend({ customerId: z.uuid() }),
  project: row.extend({ productId: z.uuid() }),
  repository: row.extend({ projectId: z.uuid() }),
  request: row.extend({ repositoryId: z.uuid(), status: z.string() }),
  activities: z.array(z.looseObject({ activityType: z.string() })),
  agents: z.array(row),
  models: z.array(row.extend({ providerId: z.string() })),
  providers: z.array(z.looseObject({ id: z.string() })),
  activityRecords: z.array(
    row.extend({
      changeRequestId: z.uuid(),
      activityType: z.string(),
      phaseId: z.uuid().nullable(),
      agentId: z.uuid().nullable(),
      createdAt: z.iso.datetime(),
      updatedAt: z.iso.datetime(),
    }),
  ),
});

type Parents = z.infer<typeof parents>;
const placementSchema = z.strictObject({
  runId: z.uuid(),
  roundId: z.uuid(),
  stepKey: z.string(),
  seatKind: z.enum(['single', 'panel_member', 'panel_consolidator']),
  seatKey: z.string(),
  run: z.int(),
  round: z.int(),
});

function validateAttempts(start: AttemptStartEvidence, p: Parents) {
  const records = new Map(p.activityRecords.map((a) => [a.id, a]));
  if (records.size !== start.attempts.length || records.size !== p.activityRecords.length)
    throw new Error('Attempt inventory changed');
  for (const { placement, ...item } of start.attempts) {
    const record = records.get(item.id);
    if (
      record?.changeRequestId !== start.cr ||
      record.updatedAt > start.cutoff ||
      record.createdAt > start.cutoff
    )
      throw new Error('Missing, foreign or future activity row');
    records.delete(item.id);
    const link = placementSchema.nullable().parse(placement);
    assertAttemptStart(
      start.document,
      { id: item.id, phaseId: record.phaseId, placement: link, retry: false, placeOnRetry: false },
      false,
    );
    const expected = {
      ...item,
      roundId: link?.roundId ?? null,
      seatKey: link?.seatKey ?? null,
      seatKind: link?.seatKind ?? null,
      seat: link ? seatColumnOf(link) : null,
      stepKey: link?.stepKey ?? null,
      runNumber: link?.run ?? null,
      roundNumber: link?.round ?? null,
    };
    if ((record['runId'] ?? null) !== (link?.runId ?? null)) throw new Error('Inconsistent run');
    for (const [key, value] of Object.entries(expected)) {
      if (canonicalJson(Reflect.get(record, key)) !== canonicalJson(value))
        throw new Error(`Attempt evidence mismatch: ${key}`);
    }
  }
}

function scopeOf(start: AttemptStartEvidence) {
  const p = parents.parse(start.parents);
  if (
    p.request.id !== start.cr ||
    p.request.repositoryId !== start.repository ||
    p.repository.id !== start.repository ||
    p.repository.projectId !== p.project.id ||
    p.project.productId !== p.product.id ||
    p.product.customerId !== p.customer.id ||
    p.customer.clientId !== p.client.id
  )
    throw new Error('Foreign replay parent');
  const progress = start.document.progress?.state;
  if (progress) {
    assertCrState(progress);
    if (
      progress.crId !== start.cr ||
      progress.generation !== start.generation ||
      statusOf(progress) !== p.request.status
    )
      throw new Error('CR progress fence mismatch');
  }
  validateAttempts(start, p);
  verifyDocuments(start, p.documents);
  return p;
}

type Tx = Prisma.TransactionClient;
async function ensureEmpty(tx: Tx, trialId: string) {
  const [row] = await tx.$queryRaw<
    { db: string; role: string; owned: boolean; restricted: boolean; marker: string | null }[]
  >`
 SELECT current_database() as db,current_user::text as role,d.datdba=r.oid as owned,
 not(r.rolsuper or r.rolcreatedb or r.rolcreaterole or r.rolreplication) as restricted,
 current_setting('rogo.replay_trial',true) as marker
 FROM pg_catalog.pg_database d JOIN pg_catalog.pg_roles r ON r.rolname=current_user WHERE d.datname=current_database()`;
  const expected = trialDatabase(trialId);
  if (
    !row?.owned ||
    !row.restricted ||
    row.db !== expected ||
    row.role !== expected ||
    row.marker !== trialId
  )
    throw new Error('Not an isolated activity replay database');
  if (
    (await tx.changeRequest.count()) ||
    (await tx.crDocument.count()) ||
    (await tx.activityRecord.count()) ||
    (await tx.repository.count())
  )
    throw new Error('Replay target is not empty');
}

async function insertParents(
  tx: Tx,
  p: Parents,
  start: AttemptStartEvidence,
  paths: { worktree: string; origin: string },
) {
  await tx.client.createMany({ data: p.client as Prisma.ClientCreateManyInput });
  await tx.customer.createMany({ data: p.customer as Prisma.CustomerCreateManyInput });
  await tx.product.createMany({ data: p.product as Prisma.ProductCreateManyInput });
  await tx.project.createMany({ data: p.project as Prisma.ProjectCreateManyInput });
  await tx.repository.createMany({
    data: { ...p.repository, repoUrl: paths.origin } as Prisma.RepositoryCreateManyInput,
  });
  await tx.changeRequest.createMany({
    data: {
      ...p.request,
      worktreePath: paths.worktree,
      prUrl: null,
    } as Prisma.ChangeRequestCreateManyInput,
  });
  await tx.provider.createMany({ data: p.providers as Prisma.ProviderCreateManyInput[] });
  await tx.modelEntry.createMany({ data: p.models as Prisma.ModelEntryCreateManyInput[] });
  await tx.agent.createMany({ data: p.agents as Prisma.AgentCreateManyInput[] });
  await tx.activity.createMany({ data: p.activities as Prisma.ActivityCreateManyInput[] });
  await tx.activityAgent.createMany({
    data: {
      activityType: start.input.activityType,
      agentId: start.execution.agentId,
      scopeLevel: 'change_request',
      scopeId: start.cr,
      changeRequestId: start.cr,
    },
  });
}

export async function restoreReplay(
  prisma: PrismaClient,
  trialId: string,
  raw: AttemptStartEvidence,
  paths: { worktree: string; origin: string },
) {
  const start = attemptStartSchema.parse(raw);
  if (
    canonicalJson(start) !== canonicalJson(raw) ||
    canonicalJson(safeFacts(start)) !== canonicalJson(start)
  )
    throw new Error('Incompatible or sensitive replay facts');
  const p = scopeOf(start);
  return prisma.$transaction(
    async (tx) => {
      await ensureEmpty(tx, trialId);
      await insertParents(tx, p, start, paths);
      const document = {
        crId: start.cr,
        doc: start.document as Prisma.InputJsonObject,
        generation: start.generation,
        version: start.version,
        customerId: p.customer.id,
        status: p.request.status,
        waitingOn: start.document.progress?.state.park?.kind ?? null,
        pendingInputs: pendingInputsOf(start.document) as unknown as Prisma.InputJsonArray,
        updatedAt: start.cutoff,
      };
      await tx.crDocument.create({ data: document });
      await tx.activityRecord.createMany({
        data: p.activityRecords,
      });
      await restoreDocuments(prisma, tx, start, p.documents);
      const restored = await tx.crDocument.findUniqueOrThrow({ where: { crId: start.cr } });
      const rows = await tx.activityRecord.findMany({
        where: { changeRequestId: start.cr },
        orderBy: { id: 'asc' },
        omit: { sessionPath: true },
      });
      if (
        canonicalJson(restored) !== canonicalJson(document) ||
        canonicalJson(rows) !== canonicalJson(p.activityRecords)
      )
        throw new Error('Replay database conversion lost captured facts');
      return {
        digest: sha256(canonicalJson({ document, rows, documents: p.documents })),
        attempts: rows.length,
      };
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.Serializable, timeout: 60_000 },
  );
}
