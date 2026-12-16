import type { StopPointSource } from '@rogo/api-schemas';
import {
  crBranch,
  requirementsPathRel,
} from '../../../../change-requests/core/deliverables/index.js';
import type { RecordedDefinition } from '../../../../change-requests/core/domain/definition-snapshot.js';
import type {
  CreateChangeRequestInput,
  CreateDraftWithIntakeInput,
  RestateDraftInput,
} from '../../../../change-requests/core/domain/inputs.js';
import type { PhaseChanges } from '../../../../change-requests/core/domain/phase-changes.js';
import type { StopArrival } from '../../../../change-requests/core/domain/stop-arrival.js';
import {
  sameStopArrival,
  stopReleaseClaimOf,
} from '../../../../change-requests/core/domain/stop-arrival.js';
import {
  type StopAfter,
  stopSelectionOf,
} from '../../../../change-requests/core/domain/stop-point.js';
import type {
  ChangeRequestDetailsPatch,
  ChangeRequestListOpts,
  IChangeRequestService,
} from '../../../../change-requests/core/ports/ChangeRequestService.port.js';
import { getCrDocumentRetention } from '../../../../change-requests/core/ports/CrDocumentRetention.port.js';
import { findFunctionalAreaListStore } from '../../../../change-requests/core/ports/FunctionalAreaListStore.port.js';
import { createDraftState } from '../../../../change-requests/core/state/index.js';
import { validatedCrProjection } from '../../../../change-requests/core/state/validated-projection.js';
import type { Carried } from '../../../../work-tracking/core/domain/carried.js';
import { readRepoGitSettings } from '../../domain/repo-git-settings.js';
import type { ChangeRequest, ListedChangeRequest, Page } from '../../domain/types.js';
import { getGitService } from '../GitService.port.js';
import {
  applyFakeCrChange,
  createFakeCrDocument,
  removeFakeCrBlobContent,
  setFakeStop,
  startFakeRecovery,
  writeFakeCrIndex,
} from './FakeCrStore.js';
import { nextFakeAreaListTime, seedFakeAreaList } from './FakeCrStoreRecords.js';

import { fakeUuid, type InMemoryStore, paginate } from './store.js';

// Same slug rule as PrismaChangeRequestService — keeps fake + real in sync
// so worktree paths line up in both code paths. Like that one, not `primitives`'
// `slug`: it mirrors a stored-bytes exception (see PrismaChangeRequestService.ts).
export function slugify(input: string): string {
  const lower = input.toLowerCase();
  let out = '';
  let lastDash = true; // suppress leading dashes by treating start as a dash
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

export function crDocPath(crNumber: number, slug: string): string {
  return requirementsPathRel(crNumber, slug);
}

export class FakeChangeRequestService implements IChangeRequestService {
  constructor(private readonly store: InMemoryStore) {}

  async list(opts?: ChangeRequestListOpts): Promise<Page<ListedChangeRequest>> {
    const only = opts?.repositoryIds === undefined ? null : new Set(opts.repositoryIds);
    const rows = [...this.store.changeRequests.values()]
      .filter((cr) => only === null || only.has(cr.repositoryId))
      .map((cr) => ({
        ...cr,
        ...phaseCounts(this.store, cr.id),
      }));
    return paginate(rows, opts);
  }

  async findById(id: string): Promise<ChangeRequest | null> {
    return this.store.changeRequests.get(id) ?? null;
  }

  async findByFeatureBranch(repositoryId: string, branch: string): Promise<ChangeRequest | null> {
    for (const cr of this.store.changeRequests.values()) {
      if (cr.repositoryId === repositoryId && cr.featureBranchName === branch) return cr;
    }
    return null;
  }

  // A draft: no branch and no worktree until it starts; the brief on the row.
  async create(
    input: CreateChangeRequestInput,
    createdBy: string | null = null,
  ): Promise<ChangeRequest> {
    return this.insertDraft(input, createdBy, {});
  }

  async createDraftWithIntake(
    input: CreateDraftWithIntakeInput,
    createdBy: string | null,
  ): Promise<{ changeRequest: ChangeRequest; created: boolean }> {
    for (const cr of this.store.changeRequests.values()) {
      if (cr.originKey === input.originKey) return { changeRequest: cr, created: false };
    }
    const cr = await this.insertDraft(input, createdBy, {
      originKey: input.originKey,
      metadata: input.metadata,
      briefSha: input.briefSha ?? null,
    });
    const now = new Date();
    const recordId = fakeUuid();
    this.store.activityRecords.set(recordId, {
      id: recordId,
      changeRequestId: cr.id,
      phaseId: null,
      activityType: 'request_intake',
      agentId: null,
      status: 'success',
      attemptNumber: 1,
      maxAttempts: 1,
      inputData: { origin: input.originKey },
      outputData: structuredClone(input.intakeOutput),
      errorMessage: null,
      correlationId: null,
      startedAt: now,
      completedAt: now,
      createdAt: now,
      updatedAt: now,
    });
    // Revision 1 of its functional area list, as the Prisma adapter writes it in the creation's
    // transaction: in the CR store document it is born with — when a test wired a list store.
    if (findFunctionalAreaListStore() !== null) {
      seedFakeAreaList(
        this.store,
        { changeRequestId: cr.id, entries: input.functionalAreas, revisedBy: 'cr_intake' },
        nextFakeAreaListTime(this.store),
      );
    }
    for (const pin of input.assignments) {
      const id = fakeUuid();
      this.store.activityAgents.set(id, {
        id,
        activityType: pin.activityType,
        agentId: pin.agentId,
        scopeLevel: 'change_request',
        scopeId: cr.id,
        assuranceLevel: null,
        source: 'operator',
        clientId: null,
        customerId: null,
        repositoryId: null,
        changeRequestId: cr.id,
        panelMemberIds: [],
        createdAt: now,
        updatedAt: now,
      });
    }
    return { changeRequest: cr, created: true };
  }

  private async insertDraft(
    input: CreateChangeRequestInput,
    createdBy: string | null,
    extra: { originKey?: string; metadata?: Record<string, unknown>; briefSha?: string | null },
  ): Promise<ChangeRequest> {
    const repo = this.store.repositories.get(input.repositoryId);
    if (!repo) throw new Error(`Repository ${input.repositoryId} not found`);
    const now = new Date();
    const id = fakeUuid();
    const cr: ChangeRequest = {
      id,
      repositoryId: input.repositoryId,
      crNumber: nextCrNumber(this.store, input.repositoryId),
      slug: slugify(input.title),
      title: input.title,
      description: input.description ?? null,
      status: 'draft',
      kind: input.kind ?? null,
      targetBranch: input.targetBranch ?? repo.defaultBranch,
      // Same default as the Prisma column: an unstated flag means merge.
      autoMerge: input.autoMerge ?? true,
      featureBranchName: null,
      worktreePath: null,
      requirements: input.requirements,
      ...(extra.originKey !== undefined && { originKey: extra.originKey }),
      ...(extra.metadata !== undefined && { metadata: structuredClone(extra.metadata) }),
      // As the columns read on a new row: nothing started it or cut its branch yet.
      briefSha: extra.briefSha ?? null,
      baseSha: null,
      startedBy: null,
      prUrl: null,
      createdBy,
      createdAt: now,
      updatedAt: now,
      revision: 0,
    };
    this.store.changeRequests.set(id, cr);
    const state = createDraftState({ crId: id });
    this.store.crProjections.set(id, {
      state,
      generation: 0,
      seq: 0,
      updatedAt: now.toISOString(),
    });
    createFakeCrDocument(this.store, id, { generation: 0, status: 'draft' });
    return cr;
  }

  async cutBranch(id: string, from?: string): Promise<ChangeRequest> {
    const cr = this.store.changeRequests.get(id);
    if (!cr) throw new Error(`ChangeRequest ${id} not found`);
    if (cr.featureBranchName !== null) {
      throw new Error(`ChangeRequest ${id} already has its branch ${cr.featureBranchName}`);
    }
    const repo = this.store.repositories.get(cr.repositoryId);
    if (!repo) throw new Error(`Repository ${cr.repositoryId} not found`);
    const git = getGitService();
    const branch = crBranch(
      cr.crNumber,
      cr.slug,
      readRepoGitSettings(repo.settings).crBranchPrefix,
    );
    try {
      await git.ensureBareClone(cr.repositoryId, repo.repoUrl);
      const wt = await git.createWorktree(cr.repositoryId, id, branch, cr.targetBranch);
      if (from !== undefined) await git.resetWorktree(cr.repositoryId, id, from);
      const updated: ChangeRequest = {
        ...cr,
        featureBranchName: wt.branch,
        worktreePath: wt.path,
        updatedAt: new Date(),
      };
      this.store.changeRequests.set(id, updated);
      return updated;
    } catch (error) {
      try {
        await git.removeWorktree(cr.repositoryId, id, branch);
      } catch {
        // swallow — original error wins
      }
      throw error;
    }
  }

  async findSummaries(
    ids: readonly string[],
    repositoryIds?: readonly string[],
  ): Promise<(ChangeRequest & { repositoryName: string })[]> {
    return ids.flatMap((id) => {
      const cr = this.store.changeRequests.get(id);
      return cr === undefined || (repositoryIds && !repositoryIds.includes(cr.repositoryId))
        ? []
        : [this.withRepositoryName(cr)];
    });
  }

  async search(input: {
    repositoryIds: readonly string[];
    q: string;
    limit: number;
  }): Promise<(ChangeRequest & { repositoryName: string })[]> {
    const q = input.q.trim().toLowerCase();
    const number = /^(?:cr-)?(\d+)$/.exec(q)?.[1];
    const words = q.split(/\s+/).filter((word) => word !== '');
    return [...this.store.changeRequests.values()]
      .filter((cr) => input.repositoryIds.includes(cr.repositoryId))
      .filter((cr) =>
        number === undefined
          ? words.every((word) => cr.title.toLowerCase().includes(word))
          : cr.crNumber === Number(number),
      )
      .toSorted((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime())
      .slice(0, input.limit)
      .map((cr) => this.withRepositoryName(cr));
  }

  private withRepositoryName(cr: ChangeRequest): ChangeRequest & { repositoryName: string } {
    return { ...cr, repositoryName: this.store.repositories.get(cr.repositoryId)?.name ?? '' };
  }

  async updateDetails(id: string, patch: ChangeRequestDetailsPatch): Promise<ChangeRequest> {
    const cr = this.store.changeRequests.get(id);
    if (!cr) throw new Error(`ChangeRequest ${id} not found`);
    // A draft with no branch keeps its brief on the row.
    const onRow = patch.requirements !== undefined && cr.worktreePath === null;
    if (patch.requirements !== undefined && cr.worktreePath !== null) {
      await getCrDocumentRetention().write({
        changeRequestId: id,
        activityRecordId: null,
        worktreePath: cr.worktreePath,
        path: crDocPath(cr.crNumber, cr.slug),
        content: patch.requirements,
      });
    }
    const updated: ChangeRequest = {
      ...cr,
      ...(onRow && { requirements: patch.requirements ?? null }),
      ...(patch.title !== undefined && { title: patch.title }),
      ...(patch.assuranceLevelPin !== undefined && { assuranceLevelPin: patch.assuranceLevelPin }),
      updatedAt: new Date(),
    };
    this.store.changeRequests.set(id, updated);
    return updated;
  }

  async delete(id: string): Promise<void> {
    const cr = this.store.changeRequests.get(id);
    if (!cr) throw new Error(`ChangeRequest ${id} not found`);
    await getGitService().removeWorktree(cr.repositoryId, id, cr.featureBranchName);
    this.store.changeRequests.delete(id);
    removeFakeCrBlobContent(this.store, id);
  }

  async recordDefinition(id: string, definition: RecordedDefinition): Promise<void> {
    if (!this.store.changeRequests.has(id)) throw new Error(`ChangeRequest ${id} not found`);
    this.store.crDefinitions.set(id, structuredClone(definition));
  }

  async readDefinition(id: string): Promise<RecordedDefinition | null> {
    return this.store.crDefinitions.get(id) ?? null;
  }

  async recordBaseSha(id: string, sha: string): Promise<void> {
    const cr = this.store.changeRequests.get(id);
    if (!cr) throw new Error(`ChangeRequest ${id} not found`);
    this.store.changeRequests.set(id, { ...cr, baseSha: sha, updatedAt: new Date() });
  }

  async restateDraft(id: string, input: RestateDraftInput): Promise<ChangeRequest | null> {
    const cr = this.store.changeRequests.get(id);
    const projection = this.store.crProjections.get(id);
    if (
      cr === undefined ||
      projection === undefined ||
      validatedCrProjection(id, projection).lifecycle.kind !== 'draft' ||
      (cr.startedBy ?? null) !== null
    )
      return null;
    const metadata: unknown = cr.metadata;
    const before =
      typeof metadata === 'object' && metadata !== null && !Array.isArray(metadata)
        ? (metadata as Record<string, unknown>)
        : {};
    const next: ChangeRequest = {
      ...cr,
      title: input.title,
      requirements: input.requirements,
      kind: input.kind,
      briefSha: input.briefSha,
      metadata: { ...before, ...input.metadata, origin: before['origin'] },
      updatedAt: new Date(),
    };
    this.store.changeRequests.set(id, next);
    for (const record of this.store.activityRecords.values()) {
      if (record.changeRequestId === id && record.activityType === 'request_intake') {
        record.outputData = structuredClone(input.intakeOutput);
      }
    }
    await findFunctionalAreaListStore()?.revise({
      changeRequestId: id,
      entries: input.functionalAreas,
      revisedBy: 'cr_intake',
    });
    for (const [key, pin] of this.store.activityAgents) {
      if (pin.scopeLevel === 'change_request' && pin.scopeId === id)
        this.store.activityAgents.delete(key);
    }
    const now = new Date();
    for (const pin of input.assignments) {
      const pinId = fakeUuid();
      this.store.activityAgents.set(pinId, {
        id: pinId,
        activityType: pin.activityType,
        agentId: pin.agentId,
        scopeLevel: 'change_request',
        scopeId: id,
        assuranceLevel: null,
        source: 'operator',
        clientId: null,
        customerId: null,
        repositoryId: null,
        changeRequestId: id,
        panelMemberIds: [],
        createdAt: now,
        updatedAt: now,
      });
    }
    return structuredClone(next);
  }

  async claimStart(
    id: string,
    by: string,
    stopAfter: StopAfter | null = null,
    source?: StopPointSource,
  ): Promise<boolean> {
    const cr = this.store.changeRequests.get(id);
    const projection = this.store.crProjections.get(id);
    if (
      cr === undefined ||
      projection === undefined ||
      validatedCrProjection(id, projection).lifecycle.kind !== 'draft' ||
      (cr.startedBy ?? null) !== null
    )
      return false;
    this.store.changeRequests.set(id, { ...cr, startedBy: by });
    const saved = this.store.crDocuments.get(id);
    const selection = stopSelectionOf(
      saved?.view.control?.stop,
      stopAfter,
      () => source ?? { kind: 'person', by, selectedAt: new Date().toISOString() },
    );
    if (!selection.unchanged) {
      setFakeStop(
        this.store,
        id,
        `stop-set:${id}:g${String(projection.generation)}:v${String(saved?.version ?? 0)}:${stopAfter ?? 'none'}`,
        stopAfter,
        selection.source,
      );
    }
    return true;
  }

  async giveBackRelease(id: string, by: string, arrival: StopArrival): Promise<void> {
    const cr = this.store.changeRequests.get(id);
    if (cr?.releasedBy !== by || !sameStopArrival(stopReleaseClaimOf(cr.metadata), arrival)) return;
    const metadata = { ...cr.metadata };
    Reflect.deleteProperty(metadata, 'stopReleaseClaim');
    this.store.changeRequests.set(id, { ...cr, metadata, releasedBy: null, releasedAt: null });
  }

  async resetStopPoint(id: string, keepRelease: boolean): Promise<void> {
    const cr = this.store.changeRequests.get(id);
    if (!cr) return;
    this.store.changeRequests.set(
      id,
      keepRelease
        ? { ...cr, stoppedAt: null }
        : { ...cr, stoppedAt: null, releasedBy: null, releasedAt: null },
    );
  }

  async releaseStart(id: string, by: string): Promise<void> {
    const cr = this.store.changeRequests.get(id);
    const projection = this.store.crProjections.get(id);
    if (
      cr === undefined ||
      projection === undefined ||
      validatedCrProjection(id, projection).lifecycle.kind !== 'draft' ||
      cr.startedBy !== by
    )
      return;
    this.store.changeRequests.set(id, { ...cr, startedBy: null });
  }

  async resetStrandedToDraft(id: string): Promise<boolean> {
    const cr = this.store.changeRequests.get(id);
    if (cr === undefined || this.store.crProjections.has(id) || (cr.startedBy ?? null) === null)
      return false;
    const records = [...this.store.activityRecords.values()].filter(
      (r) => r.changeRequestId === id,
    );
    const intake = records.find(
      (r) => r.activityType === 'request_intake' && r.status === 'success',
    );
    if (intake === undefined) return false;
    // Closes, as `closeEarlierRunsIn` does (activity-data-model 6.1): records kept (an open one
    // failed, its run being over), live phases superseded, pending tickets cancelled.
    const now = new Date();
    for (const r of records)
      if (r.id !== intake.id && ['pending', 'in_progress', 'waiting'].includes(r.status))
        this.store.activityRecords.set(r.id, { ...r, status: 'failed', completedAt: now });
    for (const p of this.store.implementationPhases.values())
      if (p.changeRequestId === id) this.store.supersededPhases.add(p.id);
    for (const [key, t] of this.store.interactiveTickets)
      if (t.changeRequestId === id && t.status === 'pending')
        this.store.interactiveTickets.set(key, { ...t, status: 'cancelled', resolvedAt: now });
    this.store.crDefinitions.delete(id);
    this.store.changeRequests.set(id, {
      ...cr,
      status: 'draft',
      startedBy: null,
      startedAt: null,
      completedAt: null,
      pausedAt: null,
      carried: null,
      stoppedAt: null,
      releasedBy: null,
      releasedAt: null,
      updatedAt: now,
    });
    // As `resetStrandedToDraft`: the lease released, a live slot and not history.
    this.store.crLeases.delete(id);
    // As `nextGenerationAfterKept`: one past every generation the kept evidence and control inputs
    // of the CR document used, never 0.
    const view = this.store.crDocuments.get(id)?.view;
    const used = [
      ...(view?.evidence ?? []).map((entry) => entry.generation),
      ...(view?.inputs ?? []).flatMap((input) =>
        typeof input.input['generation'] === 'number' ? [input.input['generation']] : [],
      ),
    ].reduce((max, generationUsed) => Math.max(max, generationUsed), 0);
    const generation = used + 1;
    // As `resetStrandedToDraft`: the document moves to the draft's generation, then holds the
    // draft's progress (`progressWritten`, `reset`).
    startFakeRecovery(this.store, id, generation, 'reset');
    const state = createDraftState({ crId: id, generation });
    const row = this.store.crDocuments.get(id);
    if (row === undefined)
      this.store.crProjections.set(id, {
        state,
        generation,
        seq: 0,
        updatedAt: now.toISOString(),
      });
    else
      applyFakeCrChange(
        this.store,
        id,
        {
          generation: row.generation,
          version: row.version,
          opId: `progress:reset:${id}:g${String(generation)}`,
        },
        {
          kind: 'progressWritten',
          mode: 'reset',
          state,
          at: now.toISOString(),
          correlationId: state.correlationId,
        },
      );
    writeFakeCrIndex(this.store, id, { status: 'draft', waitingOn: null });
    setFakeStop(this.store, id, `stop-set:${id}:reset:g${String(generation)}`, null);
    return true;
  }

  async recordCarried(id: string, carried: Carried): Promise<void> {
    const cr = this.store.changeRequests.get(id);
    if (!cr) throw new Error(`ChangeRequest ${id} not found`);
    this.store.changeRequests.set(id, { ...cr, carried: structuredClone(carried) });
  }

  async recordPhaseChanges(changes: PhaseChanges): Promise<void> {
    this.store.phaseChanges.set(changes.phaseId, structuredClone(changes));
  }

  async phaseChanges(phaseId: string): Promise<PhaseChanges | null> {
    return this.store.phaseChanges.get(phaseId) ?? null;
  }

  async setPrUrl(id: string, prUrl: string): Promise<ChangeRequest> {
    const cr = this.store.changeRequests.get(id);
    if (!cr) throw new Error(`ChangeRequest ${id} not found`);
    const updated: ChangeRequest = { ...cr, prUrl, updatedAt: new Date() };
    this.store.changeRequests.set(id, updated);
    return updated;
  }

  async setKind(id: string, kind: string): Promise<ChangeRequest> {
    const cr = this.store.changeRequests.get(id);
    if (!cr) throw new Error(`ChangeRequest ${id} not found`);
    const updated: ChangeRequest = { ...cr, kind, updatedAt: new Date() };
    this.store.changeRequests.set(id, updated);
    return updated;
  }

  async mergeMetadata(id: string, patch: Record<string, unknown>): Promise<ChangeRequest> {
    const cr = this.store.changeRequests.get(id);
    if (!cr) throw new Error(`ChangeRequest ${id} not found`);
    const updated: ChangeRequest = {
      ...cr,
      metadata: { ...cr.metadata, ...patch },
      updatedAt: new Date(),
    };
    this.store.changeRequests.set(id, updated);
    return updated;
  }
}

// Mirrors PrismaChangeRequestService's groupBy: only the live (non-superseded)
// generation counts — a redo's earlier attempt at these phases does not.
function phaseCounts(
  store: InMemoryStore,
  crId: string,
): { phasesTotal: number; phasesCompleted: number } {
  const phases = [...store.implementationPhases.values()].filter(
    (p) => p.changeRequestId === crId && !store.supersededPhases.has(p.id),
  );
  return {
    phasesTotal: phases.length,
    phasesCompleted: phases.filter((p) => p.status === 'completed').length,
  };
}

function nextCrNumber(store: InMemoryStore, repositoryId: string): number {
  let max = 0;
  for (const cr of store.changeRequests.values()) {
    if (cr.repositoryId === repositoryId && cr.crNumber > max) max = cr.crNumber;
  }
  return max + 1;
}
