// The implementation phases through the CR store (one-cr-store 6.2): `IPhaseService`, the port
// every reader and writer of a phase uses, kept as it was, over `doc.phases`; and what a phase's
// commit changed (`IChangeRequestService.recordPhaseChanges` / `phaseChanges`), its diff a
// document of the store by digest. Each write reads the document, decides on it — the guarded
// write today's table made with one statement — and applies the one change for it; a write that
// lost a race decides again (`writeDecided`). A phase is found by its id through the store's index
// (`index.phaseOwner`), since those callers hold no change request id.
//
// A redo's effects are archived and reset in the redo request's own transaction: the decision is
// made here (`redoPhasesChange`) and applied by the adapter's `IRedoPhaseEffectsWriter`, beside
// the request's stamp.

import { randomUUID } from 'node:crypto';
import type { CrView, CrViewPhase } from '@rogo/api-schemas';
import { PhaseNotFoundError } from '../../../shared/core/domain/errors.js';
import type { CrChange } from '../domain/cr-store/changes.js';
import type { CreatePhaseInput } from '../domain/inputs.js';
import type { PhaseChangedFile, PhaseChanges } from '../domain/phase-changes.js';
import { inCurrentRun } from '../domain/run-history-scope.js';
import type { PhaseRow, PhaseStatus } from '../domain/workflow.js';
import { getCrChangeNotifier } from '../ports/CrChangeNotifier.port.js';
import type { ICrStore } from '../ports/CrStore.port.js';
import type { IPhaseService, RedoPhaseEffects } from '../ports/PhaseService.port.js';
import type { RedoRequest } from '../ports/RedoRequests.port.js';
import { writeDecided } from '../run-history/cr-store-write.js';

// The document role a phase's diff is kept under.
export function phaseDiffRole(phaseId: string): string {
  return `phase-diff:${phaseId}`;
}

export function phaseRowOf(crId: string, phase: CrViewPhase): PhaseRow {
  return {
    id: phase.id,
    changeRequestId: crId,
    phaseNumber: phase.phaseNumber,
    phaseName: phase.phaseName,
    description: phase.description,
    status: phase.status as PhaseStatus,
    commitSha: phase.commitSha,
  };
}

// The live phases of the change request's current run (activity-data-model 5.1): an earlier
// run's phase never answers, whether or not a start-over archived it. A phase with no run (from
// before run history) is kept; a change request that never had a run keeps every live phase; one
// whose runs are all over (a stranded reset's draft) keeps only the phases with none.
export function currentRunPhasesOf(view: CrView | undefined): CrViewPhase[] {
  const current = view?.currentRunId ?? null;
  const hasRuns = (view?.runs ?? []).length > 0;
  return (view?.phases ?? [])
    .filter((phase) => phase.supersededAt === null)
    .filter((phase) => inCurrentRun(phase.runId, current, hasRuns))
    .toSorted((a, b) => a.phaseNumber - b.phaseNumber);
}

// A redo's effects as one change on the document it is applied to: every id the change request's
// own, a reset phase still live (archiving wins over a reset). Refuses with `PhaseNotFoundError`.
export function redoPhasesChange(view: CrView, effects: RedoPhaseEffects, at: Date): CrChange {
  const superseded = [...new Set(effects.supersededPhaseIds)];
  const reset = [...new Set(effects.resetPhaseIds)].filter((id) => !superseded.includes(id));
  const phases = new Map((view.phases ?? []).map((phase) => [phase.id, phase]));
  for (const id of [...superseded, ...reset]) {
    const phase = phases.get(id);
    if (phase === undefined || (reset.includes(id) && phase.supersededAt !== null))
      throw new PhaseNotFoundError(id);
  }
  return { kind: 'phasesRedone', superseded, reset, at: at.toISOString() };
}

// The adapter's half of `applyRedoEffects`: in the redo request's transaction, the request read
// and checked (`redoPhaseEffectsPending`), the change `decide` makes on the locked document
// applied, and the request stamped `phasesSupersededAt`.
export interface IRedoPhaseEffectsWriter {
  apply(
    crId: string,
    effects: RedoPhaseEffects,
    decide: (view: CrView) => CrChange,
  ): Promise<RedoRequest>;
}

// A phase by its id, and one write of it; with what its commit changed
// (`IChangeRequestService.recordPhaseChanges` / `phaseChanges`).
export class CrStorePhaseChanges {
  constructor(
    protected readonly store: () => ICrStore,
    protected readonly now: () => Date = () => new Date(),
  ) {}

  protected async owned(id: string): Promise<{ crId: string; phase: CrViewPhase } | null> {
    const crId = await this.store().index.phaseOwner(id);
    if (crId === null) return null;
    const read = await this.store().read(crId);
    const phase = read?.view.phases?.find((one) => one.id === id);
    return phase === undefined ? null : { crId, phase };
  }

  // One write of one phase: the phase's change request found by its id, the change decided on the
  // document read. The phase as the document holds it after.
  protected async writePhase(
    id: string,
    change: (phase: CrViewPhase, at: string) => CrChange,
  ): Promise<{ crId: string; phase: CrViewPhase }> {
    const found = await this.owned(id);
    if (found === null) throw new PhaseNotFoundError(id);
    const read = await writeDecided(this.store(), found.crId, ({ view }) => {
      const phase = view.phases?.find((one) => one.id === id);
      if (phase === undefined) throw new PhaseNotFoundError(id);
      const decided = change(phase, this.now().toISOString());
      return { opId: `phases:${decided.kind}:${id}`, change: decided };
    });
    const phase = read.view.phases?.find((one) => one.id === id);
    if (phase === undefined) throw new PhaseNotFoundError(id);
    return { crId: found.crId, phase };
  }

  // What the phase's commit changed (`phase_changes`): its diff a document, the rest on the
  // phase. A redo's later commit replaces it.
  async recordChanges(changes: PhaseChanges): Promise<void> {
    const found = await this.owned(changes.phaseId);
    if (found === null) throw new PhaseNotFoundError(changes.phaseId);
    const diffDigest = await this.store().documents.put(
      found.crId,
      phaseDiffRole(changes.phaseId),
      new TextEncoder().encode(changes.diff),
      'phase-diff',
    );
    await this.writePhase(changes.phaseId, () => ({
      kind: 'phaseChangesRecorded',
      phaseId: changes.phaseId,
      changes: {
        parentSha: changes.parentSha,
        sha: changes.sha,
        files: changes.files.map((file) => ({ ...file })),
        diffDigest,
        truncated: changes.truncated,
        createdAt: changes.createdAt.toISOString(),
      },
    }));
  }

  async changesOf(phaseId: string): Promise<PhaseChanges | null> {
    const found = await this.owned(phaseId);
    const stored = found?.phase.changes ?? null;
    if (found === null || stored === null) return null;
    const diff = await this.store().documents.get(found.crId, stored.diffDigest);
    return {
      phaseId,
      parentSha: stored.parentSha,
      sha: stored.sha,
      // Written by `recordChanges` from typed rows; read back as stored.
      files: stored.files as unknown as PhaseChangedFile[],
      diff: diff instanceof Uint8Array ? new TextDecoder().decode(diff) : '',
      truncated: stored.truncated,
      createdAt: new Date(stored.createdAt),
    };
  }
}

export class CrStorePhases extends CrStorePhaseChanges implements IPhaseService {
  // `newId`: a new phase's id (a spec's in-memory store mints its own).
  constructor(
    store: () => ICrStore,
    private readonly redo: () => IRedoPhaseEffectsWriter,
    now: () => Date = () => new Date(),
    private readonly newId: () => string = randomUUID,
  ) {
    super(store, now);
  }

  async findByCrId(crId: string): Promise<PhaseRow[]> {
    const read = await this.store().read(crId);
    return currentRunPhasesOf(read?.view).map((phase) => phaseRowOf(crId, phase));
  }

  async supersedeAll(crId: string): Promise<void> {
    await this.supersede(crId, (view) =>
      (view.phases ?? []).filter((phase) => phase.supersededAt === null).map((phase) => phase.id),
    );
  }

  async supersedeExact(crId: string, phaseIds: readonly string[]): Promise<void> {
    const ids = [...new Set(phaseIds)];
    if (ids.length === 0) return;
    await this.supersede(crId, (view) => {
      const phases = new Map((view.phases ?? []).map((phase) => [phase.id, phase]));
      for (const id of ids) if (!phases.has(id)) throw new PhaseNotFoundError(id);
      // A repeat keeps the first stamp: only the live ones are archived.
      return ids.filter((id) => phases.get(id)?.supersededAt === null);
    });
  }

  private async supersede(crId: string, ids: (view: CrView) => string[]): Promise<void> {
    const read = await this.store().read(crId);
    if (read === null) return;
    await writeDecided(this.store(), crId, ({ view }) => {
      const phaseIds = ids(view);
      if (phaseIds.length === 0) return null;
      return {
        opId: 'phases:superseded',
        change: { kind: 'phasesSuperseded', phaseIds, at: this.now().toISOString() },
      };
    });
  }

  applyRedoEffects(crId: string, effects: RedoPhaseEffects): Promise<RedoRequest> {
    return this.redo().apply(crId, effects, (view) => redoPhasesChange(view, effects, this.now()));
  }

  async findById(id: string): Promise<PhaseRow | null> {
    const found = await this.owned(id);
    return found === null ? null : phaseRowOf(found.crId, found.phase);
  }

  async create(input: CreatePhaseInput): Promise<PhaseRow> {
    const crId = input.changeRequestId;
    const id = this.newId();
    const read = await writeDecided(this.store(), crId, ({ view }) => {
      // (phase number, generation) is unique: a superseded generation keeps its number, the fresh
      // one takes the next generation.
      const generation =
        (view.phases ?? [])
          .filter((phase) => phase.phaseNumber === input.phaseNumber)
          .reduce((max, phase) => Math.max(max, phase.generation), 0) + 1;
      const at = this.now().toISOString();
      return {
        opId: `phases:created:${id}`,
        change: {
          kind: 'phaseCreated',
          phase: {
            id,
            phaseNumber: input.phaseNumber,
            phaseName: input.phaseName,
            description: input.description ?? null,
            status: 'pending',
            commitSha: null,
            commitMessage: null,
            startedAt: null,
            completedAt: null,
            generation,
            supersededAt: null,
            runId: input.runId ?? null,
            createdAt: at,
            updatedAt: at,
            changes: null,
          },
        },
      };
    });
    const phase = read.view.phases?.find((one) => one.id === id);
    if (phase === undefined) throw new PhaseNotFoundError(id);
    return phaseRowOf(crId, phase);
  }

  async updateStatus(id: string, status: PhaseStatus): Promise<PhaseRow> {
    const { crId, phase } = await this.writePhase(id, (_phase, at) => ({
      kind: 'phaseStatusSet',
      phaseId: id,
      status,
      at,
    }));
    // The snapshot reads the phase: the bump lives here, beside the write, so no call site can
    // forget it.
    await getCrChangeNotifier().bump(crId, 'phase.status', id);
    return phaseRowOf(crId, phase);
  }

  async recordCommit(id: string, sha: string, message: string): Promise<PhaseRow> {
    const { crId, phase } = await this.writePhase(id, (_phase, at) => ({
      kind: 'phaseCommitRecorded',
      phaseId: id,
      sha,
      message,
      at,
    }));
    return phaseRowOf(crId, phase);
  }
}
