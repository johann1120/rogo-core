import { Prisma, type PrismaClient } from '@prisma/client';
import type { StopPointSource } from '@rogo/api-schemas';
import { crLogger, getLogger } from '../../../../logger.js';
import { readRepoGitSettings } from '../../../../shared/core/domain/repo-git-settings.js';
import type {
  ChangeRequest,
  ListedChangeRequest,
  Page,
} from '../../../../shared/core/domain/types.js';
import { getGitService } from '../../../../shared/core/ports/GitService.port.js';
import { materialise, resolveLimit } from '../../../../shared/infrastructure/data/prisma/cursor.js';
import { mapChangeRequest } from '../../../../shared/infrastructure/data/prisma/mappers.js';
import { PrismaBlobStore } from '../../../../shared/infrastructure/data/prisma/PrismaBlobStore.js';
import { retryEventLogTransaction } from '../../../../shared/infrastructure/data/prisma/PrismaEventLog.js';
import type { Carried } from '../../../../work-tracking/core/domain/carried.js';
import { crBranch, requirementsPathRel } from '../../../core/deliverables/index.js';
import type {
  DefinitionSnapshot,
  RecordedDefinition,
} from '../../../core/domain/definition-snapshot.js';
import type {
  CreateChangeRequestInput,
  CreateDraftWithIntakeInput,
  RestateDraftInput,
} from '../../../core/domain/inputs.js';
import type { PhaseChanges } from '../../../core/domain/phase-changes.js';
import type { StopArrival } from '../../../core/domain/stop-arrival.js';
import { type StopAfter, stopSelectionOf } from '../../../core/domain/stop-point.js';
import { CrStorePhaseChanges, currentRunPhasesOf } from '../../../core/pipeline/cr-store-phases.js';
import type {
  ChangeRequestDetailsPatch,
  ChangeRequestListOpts,
  IChangeRequestService,
} from '../../../core/ports/ChangeRequestService.port.js';
import { getCrDocumentRetention } from '../../../core/ports/CrDocumentRetention.port.js';
import { getCrStore } from '../../../core/ports/CrStore.port.js';
import { createDraftState } from '../../../core/state/index.js';
import {
  createCrDocumentIn,
  crReadsIn,
  generationsUsedIn,
  progressStateIn,
  startRecoveryIn,
  writeCrIndexIn,
  writeResetProgressIn,
} from './PrismaCrStore.js';
import {
  createIntakeAttemptIn,
  firstIntakeAttemptIn,
  restateIntakeOutputIn,
} from './PrismaCrStoreAttempts.js';
import { releaseCrLeaseIn } from './PrismaCrStoreLeases.js';
import { reviseAreaListIn, seedAreaListIn } from './PrismaCrStoreRecords.js';
import { runPhaseViewsOf } from './PrismaCrStoreRuns.js';
import { closeEarlierRunsIn } from './PrismaRestartCloser.js';

// Keep slugify in lock-step with FakeChangeRequestService.slugify so the
// integration + e2e suites see the same worktree paths.
//
// Not `primitives`' `slug`, on purpose (_plans/one-citation-reader-and-shared-helpers.md, 6.6):
// this one cuts at 64 characters AFTER dropping the trailing dash (so a cut slug can end in '-')
// and falls back to `cr`. Its output is stored — the CR's slug names its branch, its worktree and
// its docs folder — so its bytes stay exactly as they are (byte-identity.spec.ts
// pins them).
function slugify(input: string): string {
  const lower = input.toLowerCase();
  let out = '';
  let lastDash = true;
  for (const ch of lower) {
    const isAlnum = (ch >= 'a' && ch <= 'z') || (ch >= '0' && ch <= '9');
    if (isAlnum) {
      out += ch;
      lastDash = false;
    } else if (!lastDash) {
      out += '-';
      lastDash = true;
    }
  }
  if (out.endsWith('-')) out = out.slice(0, -1);
  return out.slice(0, 64) || 'cr';
}

function requirementsRelPath(crNumber: number, slug: string): string {
  return requirementsPathRel(crNumber, slug);
}

// The CR list's "phases N/M" column: each CR's current run's live phases, read from its CR store
// document (one-cr-store 6.2; `currentRunPhasesOf`, the rule `IPhaseService.findByCrId` reads by).
// A phase with no run and a CR that never had a run keep today's count; a CR whose runs are all
// over counts only the phases with no run.
async function phaseCountsByCrId(
  prisma: PrismaClient,
  crIds: string[],
): Promise<Map<string, { phasesTotal: number; phasesCompleted: number }>> {
  const counts = new Map<string, { phasesTotal: number; phasesCompleted: number }>();
  if (crIds.length === 0) return counts;
  const docs = await runPhaseViewsOf(prisma, crIds);
  for (const [crId, view] of docs) {
    const phases = currentRunPhasesOf(view);
    if (phases.length === 0) continue;
    counts.set(crId, {
      phasesTotal: phases.length,
      phasesCompleted: phases.filter((phase) => phase.status === 'completed').length,
    });
  }
  return counts;
}

export class PrismaChangeRequestService implements IChangeRequestService {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly blobs = new PrismaBlobStore(prisma),
  ) {}

  async list(opts: ChangeRequestListOpts = {}): Promise<Page<ListedChangeRequest>> {
    const limit = resolveLimit(opts);
    const rows = await this.prisma.changeRequest.findMany({
      ...(opts.repositoryIds !== undefined && {
        where: { repositoryId: { in: [...opts.repositoryIds] } },
      }),
      take: limit + 1,
      orderBy: { id: 'asc' },
      ...(opts.cursor !== undefined && { skip: 1, cursor: { id: opts.cursor } }),
    });
    const counts = await phaseCountsByCrId(
      this.prisma,
      rows.map((r) => r.id),
    );
    return materialise(rows, limit, 'id', (row) => ({
      ...mapChangeRequest(row),
      ...(counts.get(row.id) ?? { phasesTotal: 0, phasesCompleted: 0 }),
    }));
  }

  async findById(id: string): Promise<ChangeRequest | null> {
    const row = await this.prisma.changeRequest.findUnique({ where: { id } });
    return row ? mapChangeRequest(row) : null;
  }

  async findByFeatureBranch(repositoryId: string, branch: string): Promise<ChangeRequest | null> {
    const row = await this.prisma.changeRequest.findFirst({
      where: { repositoryId, featureBranchName: branch },
    });
    return row ? mapChangeRequest(row) : null;
  }

  async create(
    input: CreateChangeRequestInput,
    createdBy: string | null = null,
  ): Promise<ChangeRequest> {
    const repo = await this.prisma.repository.findUnique({ where: { id: input.repositoryId } });
    if (!repo) throw new Error(`Repository ${input.repositoryId} not found`);
    // Number allocation and its initial projection must restart together after an SSI conflict.
    const row = await retryEventLogTransaction(() =>
      this.prisma.$transaction(
        (tx) => this.insertDraft(tx, input, repo.defaultBranch, createdBy, {}),
        { isolationLevel: 'Serializable' },
      ),
    );
    return mapChangeRequest(row);
  }

  async createDraftWithIntake(
    input: CreateDraftWithIntakeInput,
    createdBy: string | null,
  ): Promise<{ changeRequest: ChangeRequest; created: boolean }> {
    const existing = await this.prisma.changeRequest.findUnique({
      where: { originKey: input.originKey },
    });
    if (existing) return { changeRequest: mapChangeRequest(existing), created: false };
    const repo = await this.prisma.repository.findUnique({ where: { id: input.repositoryId } });
    if (!repo) throw new Error(`Repository ${input.repositoryId} not found`);

    for (let attempt = 1; ; attempt += 1) {
      try {
        const row = await this.insertDraftWithIntake(input, repo.defaultBranch, createdBy);
        return { changeRequest: mapChangeRequest(row), created: true };
      } catch (error) {
        // Two creations of the same origin at once: the second meets the
        // unique key and reads back the first one's CR. A unique collision
        // with another origin's CR number is retried; serialization conflicts
        // already retry the complete owner transaction below.
        if (!isUniqueConflict(error)) throw error;
        getLogger().debug(
          { originKey: input.originKey, attempt, err: error },
          'change_request_service.write_raced',
        );
        const raced = await this.prisma.changeRequest.findUnique({
          where: { originKey: input.originKey },
        });
        if (raced) return { changeRequest: mapChangeRequest(raced), created: false };
        if (attempt === CREATE_ATTEMPTS) throw error;
      }
    }
  }

  // The row, its intake record and its pins: one serializable transaction.
  private insertDraftWithIntake(
    input: CreateDraftWithIntakeInput,
    defaultBranch: string,
    createdBy: string | null,
  ) {
    return retryEventLogTransaction(() =>
      this.prisma.$transaction(
        async (tx) => {
          const cr = await this.insertDraft(tx, input, defaultBranch, createdBy, {
            originKey: input.originKey,
            metadata: input.metadata as Prisma.InputJsonObject,
            briefSha: input.briefSha ?? null,
          });
          const now = new Date();
          // The intake result, as a finished intake leaves its record: a
          // success every later step finds by CR, type and status (the CR store's attempt).
          await createIntakeAttemptIn(tx, {
            crId: cr.id,
            origin: input.originKey,
            output: input.intakeOutput,
            at: now,
          });
          // Revision 1 of its functional area list and the projection, in this transaction
          // (15-functional-domain-gates): the CR store document is born with it (one-cr-store 6.4).
          await seedAreaListIn(tx, {
            changeRequestId: cr.id,
            entries: input.functionalAreas,
            revisedBy: 'cr_intake',
          });
          for (const pin of input.assignments) {
            await tx.activityAgent.create({
              data: {
                activityType: pin.activityType,
                agentId: pin.agentId,
                scopeLevel: 'change_request',
                scopeId: cr.id,
                changeRequestId: cr.id,
              },
            });
          }
          return cr;
        },
        { isolationLevel: 'Serializable' },
      ),
    );
  }

  // Numbered inside a serialisable transaction so two creates cannot pick
  // the same crNumber. A draft has no branch and no worktree; its brief is
  // kept on the row until start writes `requirements.md`.
  private async insertDraft(
    tx: Prisma.TransactionClient,
    input: CreateChangeRequestInput,
    defaultBranch: string,
    createdBy: string | null,
    extra: { originKey?: string; metadata?: Prisma.InputJsonObject; briefSha?: string | null },
  ) {
    const repository = await tx.repository.findUniqueOrThrow({
      where: { id: input.repositoryId },
      select: { project: { select: { product: { select: { customerId: true } } } } },
    });
    const agg = await tx.changeRequest.aggregate({
      where: {
        repository: { project: { product: { customerId: repository.project.product.customerId } } },
      },
      _max: { crNumber: true },
    });
    const crNumber = (agg._max.crNumber ?? 0) + 1;
    const data: Prisma.ChangeRequestCreateInput = {
      repository: { connect: { id: input.repositoryId } },
      crNumber,
      slug: slugify(input.title),
      title: input.title,
      description: input.description ?? null,
      requirements: input.requirements,
      // Only written when the requester stated one — an omitted kind stays
      // null for the analyst to fill, never a guessed default.
      ...(input.kind !== undefined && { kind: input.kind }),
      targetBranch: input.targetBranch ?? defaultBranch,
      // Only written when stated; an omitted flag takes the column default.
      ...(input.autoMerge !== undefined && { autoMerge: input.autoMerge }),
      ...(createdBy !== null && { createdBy }),
      ...(extra.originKey !== undefined && { originKey: extra.originKey }),
      ...(extra.metadata !== undefined && { metadata: extra.metadata }),
      ...(extra.briefSha != null && { briefSha: extra.briefSha }),
    };
    const cr = await tx.changeRequest.create({ data });
    // Its CR store row, in the same transaction (one-cr-store 3.3), its draft's progress in it (8.6).
    await createCrDocumentIn(tx, cr.id, {
      generation: 0,
      status: cr.status,
      draft: createDraftState({ crId: cr.id }),
    });
    return cr;
  }

  async cutBranch(id: string, from?: string): Promise<ChangeRequest> {
    const row = await this.prisma.changeRequest.findUnique({ where: { id } });
    if (!row) throw new Error(`ChangeRequest ${id} not found`);
    if (row.featureBranchName !== null) {
      throw new Error(`ChangeRequest ${id} already has its branch ${row.featureBranchName}`);
    }
    const repo = await this.prisma.repository.findUnique({ where: { id: row.repositoryId } });
    if (!repo) throw new Error(`Repository ${row.repositoryId} not found`);

    const git = getGitService();
    const branch = crBranch(
      row.crNumber,
      row.slug,
      readRepoGitSettings(repo.settings as Record<string, unknown>).crBranchPrefix,
    );
    try {
      await git.ensureBareClone(row.repositoryId, repo.repoUrl);
      const wt = await git.createWorktree(row.repositoryId, row.id, branch, row.targetBranch);
      if (from !== undefined) await git.resetWorktree(row.repositoryId, row.id, from);
      const updated = await this.prisma.changeRequest.update({
        where: { id },
        data: { featureBranchName: wt.branch, worktreePath: wt.path },
      });
      crLogger(row.id).info(
        {
          branch: wt.branch,
          path: wt.path,
          base: row.targetBranch,
          ...(from !== undefined && { from }),
        },
        'cr.worktree.provisioned',
      );
      return mapChangeRequest(updated);
    } catch (error) {
      // Never a CR pointing at a worktree that does not exist, nor the reverse.
      try {
        await git.removeWorktree(row.repositoryId, row.id, branch);
      } catch (cleanupError) {
        // Partial state, the original error wins — but the worktree it left is named.
        crLogger(row.id).warn(
          { err: cleanupError, cause: error, branch, repositoryId: row.repositoryId },
          'cr.worktree_orphaned',
        );
      }
      throw error;
    }
  }

  async findSummaries(
    ids: readonly string[],
    repositoryIds?: readonly string[],
  ): Promise<(ChangeRequest & { repositoryName: string })[]> {
    if (ids.length === 0) return [];
    const rows = await this.prisma.changeRequest.findMany({
      where: {
        id: { in: [...ids] },
        ...(repositoryIds && { repositoryId: { in: [...repositoryIds] } }),
      },
      include: { repository: { select: { name: true } } },
    });
    return rows.map((row) => ({ ...mapChangeRequest(row), repositoryName: row.repository.name }));
  }

  async search(input: {
    repositoryIds: readonly string[];
    q: string;
    limit: number;
  }): Promise<(ChangeRequest & { repositoryName: string })[]> {
    if (input.repositoryIds.length === 0) return [];
    const q = input.q.trim();
    const number = /^(?:cr-)?(\d+)$/i.exec(q)?.[1];
    const words = q.split(/\s+/).filter((word) => word !== '');
    const rows = await this.prisma.changeRequest.findMany({
      where: {
        repositoryId: { in: [...input.repositoryIds] },
        ...(number === undefined
          ? {
              AND: words.map((word) => ({
                title: { contains: word, mode: 'insensitive' as const },
              })),
            }
          : { crNumber: Number(number) }),
      },
      include: { repository: { select: { name: true } } },
      orderBy: { updatedAt: 'desc' },
      take: input.limit,
    });
    return rows.map((row) => ({ ...mapChangeRequest(row), repositoryName: row.repository.name }));
  }

  async updateDetails(id: string, patch: ChangeRequestDetailsPatch): Promise<ChangeRequest> {
    const row = await this.prisma.changeRequest.findUnique({ where: { id } });
    if (!row) throw new Error(`ChangeRequest ${id} not found`);
    // A draft with no branch keeps its brief on the row; one with a worktree
    // keeps it in `requirements.md`, as every CR made before chunk 4c does.
    const onRow = patch.requirements !== undefined && row.worktreePath === null;
    if (patch.requirements !== undefined && row.worktreePath !== null) {
      await getCrDocumentRetention().write({
        changeRequestId: id,
        activityRecordId: null,
        worktreePath: row.worktreePath,
        path: requirementsRelPath(row.crNumber, row.slug),
        content: patch.requirements,
      });
    }
    // A requirements-only edit still touches updatedAt via the empty update.
    const data = {
      ...(onRow && { requirements: patch.requirements }),
      ...(patch.title !== undefined && { title: patch.title }),
      ...(patch.assuranceLevelPin !== undefined && { assuranceLevelPin: patch.assuranceLevelPin }),
    };
    const updated = await this.prisma.changeRequest.update({ where: { id }, data });
    return mapChangeRequest(updated);
  }

  async delete(id: string): Promise<void> {
    const cr = await this.prisma.changeRequest.findUnique({ where: { id } });
    if (!cr) throw new Error(`ChangeRequest ${id} not found`);
    await getGitService().removeWorktree(cr.repositoryId, id, cr.featureBranchName);
    const digests = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM change_requests.change_requests WHERE id = ${id}::uuid FOR UPDATE`;
      await tx.changeRequest.delete({ where: { id } });
      return this.unrefContentIn(tx, id);
    });
    for (const digest of digests) await this.blobs.delete('change-requests', digest);
  }

  private async unrefContentIn(tx: Prisma.TransactionClient, id: string): Promise<string[]> {
    const owner = { kind: 'change_request', id };
    const refs = await tx.blobRef.findMany({
      where: { scope: 'change-requests', ownerKind: owner.kind, ownerId: id },
      select: { digest: true },
    });
    await this.blobs.unrefIn(tx, 'change-requests', owner);
    return [...new Set(refs.map((ref) => ref.digest))];
  }

  async setKind(id: string, kind: string): Promise<ChangeRequest> {
    const updated = await this.prisma.changeRequest.update({ where: { id }, data: { kind } });
    return mapChangeRequest(updated);
  }

  async mergeMetadata(id: string, patch: Record<string, unknown>): Promise<ChangeRequest> {
    const row = await this.prisma.changeRequest.findUnique({ where: { id } });
    if (!row) throw new Error(`ChangeRequest ${id} not found`);
    const current =
      row.metadata !== null && typeof row.metadata === 'object' && !Array.isArray(row.metadata)
        ? (row.metadata as Record<string, unknown>)
        : {};
    const updated = await this.prisma.changeRequest.update({
      where: { id },
      data: { metadata: { ...current, ...patch } as Prisma.InputJsonObject },
    });
    return mapChangeRequest(updated);
  }

  async recordDefinition(id: string, definition: RecordedDefinition): Promise<void> {
    const { hash, ...snapshot } = definition;
    await this.prisma.changeRequest.update({
      where: { id },
      data: {
        definitionSnapshot: snapshot as unknown as Prisma.InputJsonValue,
        definitionHash: hash,
      },
    });
  }

  async readDefinition(id: string): Promise<RecordedDefinition | null> {
    const row = await this.prisma.changeRequest.findUnique({
      where: { id },
      select: { definitionSnapshot: true, definitionHash: true },
    });
    if (row?.definitionSnapshot == null || row.definitionHash == null) return null;
    // Written by recordDefinition from typed rows; read back as-is.
    const snapshot = row.definitionSnapshot as unknown as DefinitionSnapshot;
    return { ...snapshot, hash: row.definitionHash };
  }

  async recordBaseSha(id: string, sha: string): Promise<void> {
    await this.prisma.changeRequest.update({ where: { id }, data: { baseSha: sha } });
  }

  // A rework's restatement (stage 4, 9b): the row only while it is a draft nobody claimed, then
  // its intake record and its pins, in one transaction.
  async restateDraft(id: string, input: RestateDraftInput): Promise<ChangeRequest | null> {
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM change_requests.change_requests WHERE id = ${id}::uuid FOR UPDATE`;
      const current = await tx.changeRequest.findUnique({ where: { id } });
      if (current === null) return null;
      const progress = await progressStateIn(tx, id);
      if (progress?.lifecycle.kind !== 'draft' || current.startedBy !== null) return null;
      const before =
        current.metadata !== null &&
        typeof current.metadata === 'object' &&
        !Array.isArray(current.metadata)
          ? (current.metadata as Record<string, unknown>)
          : {};
      const { count } = await tx.changeRequest.updateMany({
        where: { id, startedBy: null },
        data: {
          title: input.title,
          requirements: input.requirements,
          kind: input.kind,
          briefSha: input.briefSha,
          metadata: {
            ...before,
            ...input.metadata,
            origin: before['origin'],
          } as Prisma.InputJsonObject,
        },
      });
      if (count === 0) return null;
      await restateIntakeOutputIn(tx, id, input.intakeOutput);
      // The restated intake's list, as the next revision, with its projection — through the CR
      // store, in this transaction (one-cr-store 6.4).
      await reviseAreaListIn(tx, {
        changeRequestId: id,
        entries: input.functionalAreas,
        revisedBy: 'cr_intake',
      });
      await tx.activityAgent.deleteMany({ where: { scopeLevel: 'change_request', scopeId: id } });
      for (const pin of input.assignments) {
        await tx.activityAgent.create({
          data: {
            activityType: pin.activityType,
            agentId: pin.agentId,
            scopeLevel: 'change_request',
            scopeId: id,
            changeRequestId: id,
          },
        });
      }
      const row = await tx.changeRequest.findUnique({ where: { id } });
      return row === null ? null : mapChangeRequest(row);
    });
  }

  // A conditional update: of two claims at once, the second blocks on the first's row lock,
  // then finds `started_by` set and matches nothing.
  async claimStart(
    id: string,
    by: string,
    stopAfter: StopAfter | null = null,
    source?: StopPointSource,
  ): Promise<boolean> {
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM change_requests.change_requests WHERE id = ${id}::uuid FOR UPDATE`;
      const current = await tx.changeRequest.findUnique({
        where: { id },
        select: { startedBy: true },
      });
      if (current === null) return false;
      const progress = await progressStateIn(tx, id);
      if (progress?.lifecycle.kind !== 'draft' || current.startedBy !== null) return false;
      const { count } = await tx.changeRequest.updateMany({
        where: { id, startedBy: null },
        data: { startedBy: by },
      });
      if (count !== 1) return false;
      // Read through the canonical owner on this same transaction: a retry must
      // not borrow another pool slot or reconstruct its original selection.
      const savedReads = await crReadsIn(tx, [id]);
      const saved = savedReads.get(id);
      const selection = stopSelectionOf(
        saved?.view.control?.stop,
        stopAfter,
        () => source ?? { kind: 'person', by, selectedAt: new Date().toISOString() },
      );
      if (!selection.unchanged) {
        const generation = progress.generation;
        await getCrStore().applyIn(
          tx,
          id,
          `stop-set:${id}:g${String(generation)}:v${String(saved?.version ?? 0)}:${stopAfter ?? 'none'}`,
          { kind: 'stopSet', after: stopAfter, source: selection.source },
        );
      }
      return true;
    });
  }

  async giveBackRelease(id: string, by: string, arrival: StopArrival): Promise<void> {
    await this.prisma.$executeRaw`
      UPDATE change_requests.change_requests
      SET released_by = NULL, released_at = NULL, metadata = metadata - 'stopReleaseClaim'
      WHERE id = ${id}::uuid AND released_by = ${by}
        AND metadata->'stopReleaseClaim' = ${JSON.stringify(arrival)}::jsonb
    `;
  }

  async resetStopPoint(id: string, keepRelease: boolean): Promise<void> {
    await this.prisma.changeRequest.update({
      where: { id },
      data: keepRelease
        ? { stoppedAt: null }
        : { stoppedAt: null, releasedBy: null, releasedAt: null },
    });
  }

  async releaseStart(id: string, by: string): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM change_requests.change_requests WHERE id = ${id}::uuid FOR UPDATE`;
      const current = await tx.changeRequest.findUnique({
        where: { id },
        select: { startedBy: true },
      });
      if (current === null) return;
      const progress = await progressStateIn(tx, id);
      if (progress?.lifecycle.kind !== 'draft' || current.startedBy !== by) return;
      await tx.changeRequest.updateMany({
        where: { id, startedBy: by },
        data: { startedBy: null },
      });
    });
  }

  // Closes instead of deleting (_plans/activity-data-model.md 6.1): every earlier run's fact is
  // kept and what is live closed (`closeEarlierRunsIn`, the restart's own close, no document
  // carried); the intake's record stays outside runs. Its content stays referenced: the earlier
  // run's revisions still point at it. The preview lease is released — a lease is a live slot,
  // not history (its table has no released state; the lease store's own `release` removes it).
  async resetStrandedToDraft(id: string): Promise<boolean> {
    return await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM change_requests.change_requests WHERE id = ${id}::uuid FOR UPDATE`;
      const current = await tx.changeRequest.findUnique({
        where: { id },
        select: { startedBy: true },
      });
      if ((current?.startedBy ?? null) === null) return false;
      if ((await progressStateIn(tx, id)) !== null) return false;
      const intake = await firstIntakeAttemptIn(tx, id);
      if (intake === null) return false;
      await closeEarlierRunsIn(tx, { changeRequestId: id, before: new Date(), keepPaths: [] });
      await releaseCrLeaseIn(tx, id);
      await tx.changeRequest.update({
        where: { id },
        data: {
          status: 'draft',
          startedBy: null,
          startedAt: null,
          completedAt: null,
          pausedAt: null,
          definitionSnapshot: Prisma.DbNull,
          definitionHash: null,
          settingsSnapshot: Prisma.DbNull,
          carried: Prisma.DbNull,
          stoppedAt: null,
          releasedBy: null,
          releasedAt: null,
        },
      });
      const generation = await nextGenerationAfterKept(tx, id);
      // The CR store moves to the draft's generation, and holds the draft's progress (one-cr-store
      // 3.3, 8.6): the earlier run's writers are fenced out from here.
      await startRecoveryIn(tx, id, generation, 'reset');
      await writeResetProgressIn(tx, createDraftState({ crId: id, generation }));
      await writeCrIndexIn(tx, id, { status: 'draft', waitingOn: null });
      // The draft has no stop until its next start sets one (one-cr-store 7.6).
      await getCrStore().applyIn(tx, id, `stop-set:${id}:reset:g${String(generation)}`, {
        kind: 'stopSet',
        after: null,
      });
      return true;
    });
  }

  async recordCarried(id: string, carried: Carried): Promise<void> {
    await this.prisma.changeRequest.update({
      where: { id },
      data: { carried: carried as unknown as Prisma.InputJsonValue },
    });
  }

  async setPrUrl(id: string, prUrl: string): Promise<ChangeRequest> {
    const row = await this.prisma.changeRequest.update({
      where: { id },
      data: { prUrl },
    });
    return mapChangeRequest(row);
  }

  // What a phase's commit changed, on its phase in the CR store document, its diff a document of
  // the store (one-cr-store 6.2) — replaced on a redo's later commit.
  async recordPhaseChanges(changes: PhaseChanges): Promise<void> {
    await new CrStorePhaseChanges(getCrStore).recordChanges(changes);
  }

  async phaseChanges(phaseId: string): Promise<PhaseChanges | null> {
    return await new CrStorePhaseChanges(getCrStore).changesOf(phaseId);
  }
}

// How many times a draft with its intake is tried when another creation
// conflicts with it.
const CREATE_ATTEMPTS = 3;

// Only unique collisions reach the origin/number readback loop. Serialization and driver
// write conflicts have their own bounded whole-transaction retry and must not multiply here.
function isUniqueConflict(error: unknown): boolean {
  if (error instanceof Prisma.PrismaClientKnownRequestError) return error.code === 'P2002';
  return error instanceof Error && error.message.includes('23505');
}

// The generation a stranded reset's draft starts its next run at (activity-data-model Phase 6):
// one past every generation the kept facts used — evidence, control inputs, and the workflow's
// event ids (`cr-<id>~g<n>:<seq>`, `cr:<id>:generation:<n>:seq:<s>`) — and never 0, which the
// stranded run itself used when it carried no generation. Its keys and ids then never meet the
// earlier run's (evidence is one entry per (generation, key) of the CR document, `evidenceSaved`;
// `event_log.event_id` unique). The evidence and the inputs are read from the CR store's document
// (one-cr-store 6.5, 6.6), the event ids from the log.
async function nextGenerationAfterKept(
  tx: Prisma.TransactionClient,
  changeRequestId: string,
): Promise<number> {
  const rows = await tx.$queryRaw<{ used: number | null }[]>`
    SELECT max(COALESCE(substring(event_id from '~g([0-9]+):'),
                        substring(event_id from ':generation:([0-9]+):'))::int)::int AS used
      FROM shared.event_log
     WHERE change_request_id = ${changeRequestId}::uuid AND event_id IS NOT NULL`;
  const kept = await generationsUsedIn(tx, changeRequestId);
  return Math.max(1, Math.max(rows[0]?.used ?? 0, kept ?? 0) + 1);
}
