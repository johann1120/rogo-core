// cr:test seeds — the adapter behind ISeedService (_plans/cr-test-seeds.md).
//
// capture      a CR that has passed a boundary → `<seeds>/<scenario>/<step>/`
//              (records + documents + branch bundle + manifest), after the
//              quality gate. Never overwrites.
// instantiate  a seed → a brand-new draft CR whose branch sits on the seed's
//              tip, whose records and documents are the seed's, re-keyed, and
//              whose CR folder is written from them into the worktree (it is
//              never in git: _plans/cr-lands-as-one-commit.md 1.3). The seed
//              is untouched.
// seedInputFor what `/dev/seeds/:crId/start` hands the workflow.
//
// Everything reaches the outside through ports (git, CR, repository,
// records, documents, definitions, snapshot, text completion), so the same
// class runs on the fakes in the integration suite.

import { randomUUID } from 'node:crypto';

import {
  type CrProgressState,
  progressOfState,
  type SubmitAssessmentInput,
  submitAssessmentSchema,
} from '@rogo/api-schemas';
import { errorMessage } from '@rogo/api-schemas/primitives';
import { crLogger } from '../../../logger.js';
import { getRepositoryService } from '../../../organization/core/ports/RepositoryService.port.js';
import type { ChangeRequest, Repository } from '../../../shared/core/domain/types.js';
import { getGitService } from '../../../shared/core/ports/GitService.port.js';
import { crDocsDirRel } from '../../core/deliverables/layout.js';
import { type DefinitionSnapshot, hashDefinitions } from '../../core/domain/definition-snapshot.js';
import type { Placement } from '../../core/domain/run-history.js';
import { currentRunRecordsOf } from '../../core/domain/run-history-scope.js';
import { freezeGateValidatorRoles } from '../../core/pipeline/freeze-gate-validator-roles.js';
import { withGateSettings } from '../../core/pipeline/gate-settings.js';
import {
  getActivityRecordRepository,
  type RestoredRunHistory,
} from '../../core/ports/ActivityRecordRepository.port.js';
import { getChangeRequestGateway } from '../../core/ports/ChangeRequestGateway.port.js';
import { getChangeRequestService } from '../../core/ports/ChangeRequestService.port.js';
import { getCrControlInputs } from '../../core/ports/CrControlInputs.port.js';
import { getCrEvidence } from '../../core/ports/CrEvidence.port.js';
import { getCrFolderExport } from '../../core/ports/CrFolderExport.port.js';
import { getCrSnapshotService } from '../../core/ports/CrSnapshotService.port.js';
import { getCrStateReader } from '../../core/ports/CrStateReader.port.js';
import { getProducedDocumentRepository } from '../../core/ports/ProducedDocumentRepository.port.js';
import { getRunHistory } from '../../core/ports/RunHistory.port.js';
import {
  type CaptureSeedInput,
  type CaptureSeedResult,
  type InstantiateSeedInput,
  type InstantiateSeedResult,
  type ISeedService,
  SeedExistsError,
  type SeedListing,
  SeedNotCapturableError,
  SeedNotFoundError,
  SeedRejectedError,
  SeedStaleError,
} from '../../core/ports/SeedService.port.js';
import { getWorkflowDefinitionService } from '../../core/ports/WorkflowDefinitionService.port.js';
import {
  boundaryFor,
  INTAKE_RECORD_TYPE,
  seedableBoundaries,
} from '../../core/seeds/boundaries.js';
import {
  type CurrentState,
  classifySeed,
  type SeedClassification,
} from '../../core/seeds/classify.js';
import type {
  SeedDb,
  SeedDocument,
  SeedExecution,
  SeedFingerprints,
  SeedLocation,
  SeedManifest,
  SeedRecord,
  SeedRunHistory,
} from '../../core/seeds/manifest.js';
import { SEED_MANIFEST_VERSION, seedDbSchema } from '../../core/seeds/manifest.js';
import { judgeSeed, mechanicalChecks, REQUIREMENTS_MD } from '../../core/seeds/quality.js';
import {
  captureRunHistory,
  inferSeedRunHistory,
  restoreRunHistory,
  treeRoundCounters,
} from '../../core/seeds/run-history.js';
import { selectSeedRecords } from '../../core/seeds/select.js';
import {
  remapSeedBundle,
  remapSeedInput,
  remapSeedOutput,
  seedCaptureClosure,
  seedSnapshotAtBoundary,
} from '../../core/seeds/state.js';
import { assertCrState } from '../../core/state/index.js';

import type { FsSeedStore } from './FsSeedStore.js';
import { hashDocuments, hashText } from './SourceFingerprints.js';

// What the service asks of the source fingerprints — `SourceFingerprints`
// reads the real tree; a test hands in fixed strings.
export interface ISourceFingerprints {
  shared(): Promise<string>;
  perActivity(activityTypes: readonly string[]): Promise<SeedFingerprints['perActivity']>;
  rogo(): Promise<SeedManifest['rogo']>;
}

export interface SeedServiceDeps {
  store: FsSeedStore;
  fingerprints: ISourceFingerprints;
  // The raw scenario file (before `{stamp}` substitution) for
  // `scripts/scenarios/<repo>/<name>.json`; null when no such scenario.
  // Injected: the service must not know the scripts dir.
  readScenario: (repo: string, name: string) => Promise<string | null>;
  // The seed judge's model. It runs on the operator's subscription
  // (llm-provider-design D13).
  judge: { model: string };
  // What the scenario's agents would run on now, per activity type — the
  // harness pins per CR, so the adapter cannot know; null = not compared.
  resolveExecution?: (activityTypes: readonly string[]) => Promise<SeedExecution>;
}

const SEED_META_KEY = 'seed';

// The seed's intake result: what its `request_intake` record submitted. A
// seed cut before chunk 4c holds it in the shape an intake inside the CR left
// it; a seed whose result no longer parses is rebuilt, not guessed at.
function seedIntakeResult(
  ref: SeedLocation,
  records: readonly SeedRecord[],
): SubmitAssessmentInput {
  const record = records.find(
    (r) => r.activityType === INTAKE_RECORD_TYPE && r.status === 'success',
  );
  const output = record?.outputData;
  const parsed = submitAssessmentSchema.safeParse(output?.['payload'] ?? output?.['submitted']);
  if (!parsed.success) {
    throw new SeedNotCapturableError(
      `seed ${ref.scenario}@${ref.step} carries no intake result a change request can be made from — rebuild it`,
    );
  }
  return parsed.data;
}

interface SeedMeta {
  repo: string;
  scenario: string;
  step: string;
  boundaryStepIndex: number;
  fromCrId: string;
}

function metaOf(cr: ChangeRequest): SeedMeta | null {
  // eslint-disable-next-line security/detect-object-injection -- module-constant key
  const m = cr.metadata?.[SEED_META_KEY];
  if (m === null || typeof m !== 'object') return null;
  const o = m as Record<string, unknown>;
  if (
    typeof o['repo'] !== 'string' ||
    typeof o['scenario'] !== 'string' ||
    typeof o['step'] !== 'string' ||
    typeof o['boundaryStepIndex'] !== 'number' ||
    typeof o['fromCrId'] !== 'string'
  ) {
    return null;
  }
  return {
    repo: o['repo'],
    scenario: o['scenario'],
    step: o['step'],
    boundaryStepIndex: o['boundaryStepIndex'],
    fromCrId: o['fromCrId'],
  };
}

// A seed names its repository by NAME: the row id is reminted by a dev-DB
// reset, which orphans every seed keyed on it. Matches the way the scenario
// folder names it — the registered name, or the last clone-path segment.
async function repositoryNamed(name: string): Promise<Repository | null> {
  const page = await getRepositoryService().list({ limit: 500 });
  return (
    page.data.find((r) => r.name === name || (r.clonePath ?? '').split('/').at(-1) === name) ?? null
  );
}

function stampOf(title: string): string | null {
  return /\[cr:test ([^\]]+)\]/.exec(title)?.[1] ?? null;
}

function allocatedRecordId(ids: ReadonlyMap<string, string>, oldId: string): string {
  const id = ids.get(oldId);
  if (id === undefined) throw new SeedNotCapturableError('Seed record has no allocated identity');
  return id;
}

// The seed's records with their placements, and the run history they sit in (activity-data-model
// 3.6): the source's runs, steps and rounds as far as the records reach. The intake is never
// placed. Null history for a source with no run. Refuses a state whose run is not the current one.
async function placedSeedRecords(
  cr: ChangeRequest,
  state: CrProgressState,
  records: readonly SeedRecord[],
): Promise<{ records: SeedRecord[]; runHistory: SeedRunHistory | null }> {
  const captured = await captureRunHistory(getRunHistory(), cr.id, records);
  const current = captured?.runHistory.runs.find(
    (run) => run.id === captured.runHistory.currentRunId,
  );
  if (state.run !== undefined && current !== undefined && current.number !== state.run) {
    throw new SeedNotCapturableError(
      `CR-${String(cr.crNumber)}'s state is run ${String(state.run)} but its current run is ${String(current.number)}`,
    );
  }
  return {
    records: records.map((record) => {
      const placement = captured?.placements.get(record.id);
      return placement === undefined ? record : { ...record, placement };
    }),
    runHistory: captured?.runHistory ?? null,
  };
}

// The seed state's progress is in the run history's current run, or the seed is not restorable.
function assertSeedRun(ref: SeedLocation, state: CrProgressState, runNumber: number): void {
  if (state.run !== undefined && runNumber !== state.run) {
    throw new SeedNotCapturableError(
      `seed ${ref.scenario}@${ref.step}: its state is run ${String(state.run)} but its run history's current run is ${String(runNumber)} — rebuild it`,
    );
  }
}

// The seed state's run and round counters are the restored tree's (activity-data-model 3.6): an
// old seed's state takes the tree's run; `rounds` keeps exactly the paths the tree holds rounds
// for, at the tree's latest round, and `roundRedos` only for those paths. A step past the boundary
// never ran in the seeded CR, so its first round there is round 1 (`first`).
function withTreeRounds(
  state: CrProgressState,
  placed: { runNumber: number; history: RestoredRunHistory },
): CrProgressState {
  const rounds = treeRoundCounters(placed.history);
  const redos =
    state.roundRedos === undefined
      ? undefined
      : Object.fromEntries(Object.entries(state.roundRedos).filter(([path]) => path in rounds));
  return {
    ...state,
    run: state.run ?? placed.runNumber,
    rounds,
    ...(redos !== undefined && { roundRedos: redos }),
  };
}

async function assertPastBoundary(
  cr: ChangeRequest,
  boundaryStepIndex: number,
  step: string,
): Promise<CrProgressState> {
  const projection = await getCrStateReader().read(cr.id);
  if (projection === null)
    throw new SeedNotCapturableError(`CR-${String(cr.crNumber)} has no state checkpoint`);
  if (projection.state.lifecycle.kind === 'terminal') return progressOfState(projection.state);
  const key = projection.state.position.crStepKey;
  const row = key === null ? undefined : new Map(Object.entries(projection.state.steps)).get(key);
  if (row === undefined || row.stepIndex <= boundaryStepIndex) {
    throw new SeedNotCapturableError(
      `CR-${String(cr.crNumber)} has not passed "${step}": it is still on "${key ?? 'no step'}"`,
    );
  }
  // The seed keeps the progress: its record ids are the restored records' placement (8.4).
  return progressOfState(projection.state);
}

export class SeedService implements ISeedService {
  constructor(private readonly deps: SeedServiceDeps) {}

  // ── capture ─────────────────────────────────────────────────────────────

  // The branch's code since its base, as a bundle beside the seed. A seed whose tip is its base
  // carries no code — every boundary before implementation, now that no step is a commit
  // (_plans/cr-lands-as-one-commit.md 1.1) — and git refuses an empty bundle: none is written, and
  // an instantiation cuts its branch on the base itself.
  private async bundleBranch(
    ref: SeedLocation,
    crId: string,
    repositoryId: string,
    baseSha: string,
    tipSha: string,
  ): Promise<void> {
    if (tipSha === baseSha) {
      crLogger(crId).info({ tip: tipSha }, 'seed.bundle_skipped');
      return;
    }
    await getGitService().createBundle(
      repositoryId,
      this.deps.store.bundlePath(ref),
      baseSha,
      tipSha,
      seedRefName(ref),
    );
  }

  async capture(input: CaptureSeedInput): Promise<CaptureSeedResult> {
    const ref: SeedLocation = { repo: input.repo, scenario: input.scenario, step: input.step };
    const cr = await getChangeRequestService().findById(input.changeRequestId);
    if (!cr) throw new SeedNotCapturableError(`change request ${input.changeRequestId} not found`);
    if (cr.featureBranchName === null) {
      throw new SeedNotCapturableError(`CR-${String(cr.crNumber)} has no branch`);
    }
    if (await this.deps.store.exists(ref)) {
      const existing = await this.deps.store.readManifest(ref);
      throw new SeedExistsError(
        ref,
        this.deps.store.dir(ref),
        existing.capturedAt,
        existing.capturedFrom.crNumber,
      );
    }
    const scenarioRaw = await this.deps.readScenario(input.repo, input.scenario);
    if (scenarioRaw === null) {
      throw new SeedNotCapturableError(`no scenario "${input.repo}/${input.scenario}"`);
    }
    const stamp = stampOf(cr.title);
    if (stamp === null) {
      throw new SeedNotCapturableError(
        `CR-${String(cr.crNumber)} was not started by cr:test (no "[cr:test <stamp>]" in its title)`,
      );
    }
    if (cr.status === 'draft') {
      throw new SeedNotCapturableError(`CR-${String(cr.crNumber)} has not started`);
    }
    // v9 records the complete frozen table; capture the definition that owns this checkpoint.
    const frozen = await getChangeRequestService().readDefinition(cr.id);
    if (frozen === null) throw new SeedNotCapturableError('Seed requires its frozen definition');
    const recorded = { cr: frozen.cr, phase: frozen.phase };
    const steps = recorded.cr.steps;
    const boundary = boundaryFor(steps, input.step);
    if (boundary === null) {
      throw new SeedNotCapturableError(
        `"${input.step}" is not a seedable boundary; one of: ${seedableBoundaries(steps)
          .map((b) => b.name)
          .join(', ')}`,
      );
    }

    const checkpoint = await assertPastBoundary(cr, boundary.stepIndex, input.step);
    const snapshotState = await seedSnapshotAtBoundary(
      checkpoint,
      boundary.stepIndex,
      getCrEvidence(),
      getCrControlInputs(),
    );

    // A seed is one run's prefix (activity-data-model 5.1): the current run's records and the
    // intake (outside runs); an earlier run's record is never captured, nor its documents (their
    // owners are the captured records, `documentRevisions`).
    const rows = await currentRunRecordsOf(cr.id);
    const selection = selectSeedRecords(steps, boundary.stepIndex, rows);
    if (selection.missing.length > 0) {
      throw new SeedNotCapturableError(
        `CR-${String(cr.crNumber)} has not passed "${input.step}": no success record for ${selection.missing.join(', ')}`,
      );
    }
    const historical = new Map(snapshotState.evidence.map((row) => [row.id, row]));
    const rowOwners = new Map(rows.map((row) => [row.id, row.changeRequestId]));
    const closure = await seedCaptureClosure({
      state: snapshotState.state,
      selected: selection.records,
      candidates: selectSeedRecords(steps, Number.MAX_SAFE_INTEGER, rows).records.map((row) => ({
        ...row,
        changeRequestId: rowOwners.get(row.id) ?? '',
      })),
      store: {
        load: (crId, id) => {
          const retained = historical.get(id);
          return retained === undefined
            ? getCrEvidence().load(crId, id)
            : Promise.resolve(retained.payload);
        },
      },
    });
    // The run history the records sit in (activity-data-model 3.6): the source's runs, steps and
    // rounds as far as the records reach, and each record's placement. The intake is never placed.
    const { records: seedRecords, runHistory } = await placedSeedRecords(
      cr,
      snapshotState.state,
      closure.records,
    );
    const tip = selection.tip;
    if (tip === null) {
      throw new SeedNotCapturableError(
        `CR-${String(cr.crNumber)}: no covered record carries a deliveredSha`,
      );
    }

    const repo = await getRepositoryService().findById(cr.repositoryId);
    if (!repo) throw new SeedNotCapturableError(`repository ${cr.repositoryId} not found`);
    const git = getGitService();
    const baseSha = await git.mergeBase(repo.id, tip.sha, cr.targetBranch);
    if (baseSha === null) {
      throw new SeedNotCapturableError(
        `no merge base between ${tip.sha.slice(0, 7)} and ${cr.targetBranch}`,
      );
    }

    const documents = await this.documentsOf(cr.id, cr.crNumber, cr.slug, closure.records);
    const snapshot = await getCrSnapshotService().getSnapshot(cr.id, null);
    const gateExhausted = (snapshot?.gateExhaustions ?? []).length > 0;

    const checks = mechanicalChecks({
      steps,
      boundaryStepIndex: boundary.stepIndex,
      selection,
      gateExhausted,
      documents,
    });
    if (checks.some((c) => !c.pass)) throw new SeedRejectedError(ref, checks, null);

    const requirements = documents.find((d) => d.path === REQUIREMENTS_MD)?.content ?? '';
    const judge = await judgeSeed(
      { scenario: input.scenario, step: input.step, requirements, documents },
      { model: this.deps.judge.model },
    );
    if (judge.verdict === 'reject') throw new SeedRejectedError(ref, checks, judge);

    const fingerprints = await this.fingerprintsFor(
      { cr: recorded.cr, phase: recorded.phase },
      scenarioRaw,
      [...new Set(closure.records.map((row) => row.activityType))],
      repo.id,
      baseSha,
    );
    const manifest: SeedManifest = {
      version: SEED_MANIFEST_VERSION,
      repo: input.repo,
      scenario: input.scenario,
      step: input.step,
      boundaryStepIndex: boundary.stepIndex,
      stamp,
      capturedAt: new Date().toISOString(),
      capturedFrom: { crId: cr.id, crNumber: cr.crNumber, slug: cr.slug, title: cr.title },
      repository: {
        name: repo.name,
        repoUrl: repo.repoUrl,
        targetBranch: cr.targetBranch,
        baseSha,
      },
      tip,
      assurance: selection.assurance,
      fingerprints,
      execution: selection.execution,
      quality: { checks, judge },
      rogo: await this.deps.fingerprints.rogo(),
    };
    const db: SeedDb = {
      state: snapshotState.state,
      evidence: closure.evidence,
      records: seedRecords,
      documents,
      documentRevisions: await this.documentRevisions(cr.id, cr.crNumber, cr.slug, closure.records),
      ...(runHistory !== null && { runHistory }),
    };

    await this.deps.store.prepareDir(ref);
    await this.bundleBranch(ref, cr.id, repo.id, baseSha, tip.sha);
    const dir = await this.deps.store.write(ref, { manifest, db });
    crLogger(cr.id).info(
      { repo: ref.repo, scenario: ref.scenario, step: ref.step, tip: tip.sha, dir },
      'seed.captured',
    );
    return { ref, dir, manifest };
  }

  // ── instantiate ─────────────────────────────────────────────────────────

  async instantiate(input: InstantiateSeedInput): Promise<InstantiateSeedResult> {
    const ref: SeedLocation = { repo: input.repo, scenario: input.scenario, step: input.step };
    if (!(await this.deps.store.exists(ref))) throw new SeedNotFoundError(ref);
    const { manifest, db } = await this.deps.store.read(ref);
    await this.validateSeed(db, manifest);
    const classification = await this.classify(manifest);
    if (classification.class === 'hard') throw new SeedStaleError(ref, classification);

    const repo = await repositoryNamed(manifest.repository.name);
    if (!repo) {
      throw new SeedNotCapturableError(
        `seed ${ref.scenario}@${ref.step} names repository "${manifest.repository.name}", which is not registered`,
      );
    }
    const requirements = db.documents.find((d) => d.path === REQUIREMENTS_MD)?.content;
    if (requirements === undefined) {
      throw new SeedNotCapturableError(
        `seed ${ref.scenario}@${ref.step} carries no requirements.md`,
      );
    }

    // Made the way every CR is made (stage 2, chunk 4c): through the gateway,
    // with its intake result — the seed's own — recorded at creation.
    const intakeResult = seedIntakeResult(ref, db.records);
    const crs = getChangeRequestService();
    const created = await getChangeRequestGateway().createWithIntake({
      repositoryId: repo.id,
      title: manifest.capturedFrom.title,
      requirements,
      areaIds: [],
      intakeResult,
      origin: { feature: 'seed', id: randomUUID(), key: 'C1' },
      targetBranch: manifest.repository.targetBranch,
      autoMerge: false,
      createdBy: 'cr-test-seed',
    });

    // The branch: fetch the bundle, cut the new branch on the seed tip. Its code only: the CR
    // folder comes from the seed's documents, below.
    const git = getGitService();
    const tip =
      manifest.tip.sha === manifest.repository.baseSha
        ? manifest.tip.sha
        : await git.fetchBundle(repo.id, this.deps.store.bundlePath(ref), seedRefName(ref));
    const cr = await crs.cutBranch(created.id, tip);
    const worktree = cr.worktreePath ?? (await git.resolveWorktreePath(repo.id, cr.id));

    // Records, re-keyed to the new CR. `deliveredSha` stays the seed's — an
    // ancestor of the new head, so ancestry checks still hold.
    const records = getActivityRecordRepository();
    const copied = db.records.filter((row) => row.activityType !== INTAKE_RECORD_TYPE);
    const recordIds = new Map<string, string>(copied.map((row) => [row.id, randomUUID()]));
    const oldIntake = db.records.find((row) => row.activityType === INTAKE_RECORD_TYPE);
    // The new CR's intake: it sits outside runs, and the CR has no other record yet.
    const currentRecords = await records.listForChangeRequest(cr.id);
    const newIntake = currentRecords.find((row) => row.activityType === INTAKE_RECORD_TYPE);
    if (oldIntake === undefined || newIntake === undefined)
      throw new SeedNotCapturableError('Seed intake has no exact copied owner');
    recordIds.set(oldIntake.id, newIntake.id);
    const remapped = await remapSeedBundle({
      state: db.state,
      evidence: db.evidence,
      newCrId: cr.id,
      recordIds,
      store: getCrEvidence(),
    });
    // The run history (activity-data-model 3.6): the seed's tree under new ids, or — a seed
    // captured before run history — its records placed by the inference rule. Either way the new
    // CR's current run is the one the seed state's progress is in; its intake stays unplaced.
    const placed = await this.seedRunHistory(db, cr.id, copied, recordIds);
    assertSeedRun(ref, remapped.state, placed.runNumber);
    const inserted = await getActivityRecordRepository().insertMany(
      // The intake's record the CR has from its creation, above.
      copied.map((r) => ({
        id: allocatedRecordId(recordIds, r.id),
        changeRequestId: cr.id,
        phaseId: null,
        activityType: r.activityType,
        agentId: null,
        status: r.status,
        attemptNumber: r.attemptNumber,
        maxAttempts: 3,
        inputData: {
          ...remapSeedInput({
            inputData: r.inputData,
            oldCrId: db.state.crId,
            newCrId: cr.id,
            recordIds,
            evidenceIds: remapped.evidenceIds,
          }),
          seededFrom: {
            scenario: ref.scenario,
            step: ref.step,
            crId: manifest.capturedFrom.crId,
            stepIndex: r.stepIndex,
          },
        },
        outputData: remapSeedOutput(r.outputData, recordIds),
        errorMessage: r.errorMessage,
        correlationId: null,
        deliveredSha: r.deliveredSha,
        startedAt: r.startedAt === null ? null : new Date(r.startedAt),
        completedAt: r.completedAt === null ? null : new Date(r.completedAt),
        placement: placed.placementOf(r),
      })),
      placed.history,
    );
    const expectedIds = new Set(copied.map((row) => allocatedRecordId(recordIds, row.id)));
    if (
      inserted.length !== copied.length ||
      new Set(inserted.map((row) => row.id)).size !== copied.length ||
      inserted.some((row) => row.changeRequestId !== cr.id || !expectedIds.has(row.id))
    )
      throw new SeedNotCapturableError('Seed record insertion lost its allocated identity');
    const docs = getProducedDocumentRepository();
    const folder = crDocsDirRel(cr.crNumber, cr.slug);
    for (const revision of db.documentRevisions) {
      const recordId =
        revision.activityRecordId === null ? null : recordIds.get(revision.activityRecordId);
      if (recordId === undefined)
        throw new SeedNotCapturableError('Document revision has no copied owning record');
      await docs.save(
        cr.id,
        recordId,
        `${folder}/${revision.path}`,
        revision.content,
        revision.writeIntentId,
      );
    }
    for (const document of db.documents) {
      const path = `${folder}/${document.path}`;
      const latest = await docs.latest(cr.id, path);
      if (latest?.content !== document.content)
        await docs.save(cr.id, null, path, document.content, `seed-current:${document.path}`);
    }
    // The CR folder written from the documents just restored: the old CR's step trail and
    // documents under the new name.
    const written = await getCrFolderExport().materialize({
      changeRequestId: cr.id,
      worktreePath: worktree,
      crDocsDir: folder,
    });
    const seedState = withTreeRounds(remapped.state, placed);
    const meta: SeedMeta = {
      repo: ref.repo,
      scenario: ref.scenario,
      step: ref.step,
      boundaryStepIndex: manifest.boundaryStepIndex,
      fromCrId: manifest.capturedFrom.crId,
    };
    const updated = await crs.mergeMetadata(cr.id, {
      [SEED_META_KEY]: { ...meta, tip, head: tip, state: seedState },
    });
    crLogger(cr.id).info(
      {
        repo: ref.repo,
        scenario: ref.scenario,
        step: ref.step,
        fromCrId: manifest.capturedFrom.crId,
        head: tip,
        files: written.length,
        class: classification.class,
      },
      'seed.instantiated',
    );
    return { changeRequest: updated, manifest, classification };
  }

  // ── start input ─────────────────────────────────────────────────────────

  // The seed's progress, as captured (`seedDbSchema`): no record ids — the restored CR's are read
  // from its placed records (8.4).
  async seedInputFor(changeRequestId: string): Promise<CrProgressState | null> {
    const cr = await getChangeRequestService().findById(changeRequestId);
    if (cr === null || metaOf(cr) === null) return null;
    const meta = new Map(Object.entries(cr.metadata ?? {})).get(SEED_META_KEY) as
      | Record<string, unknown>
      | undefined;
    const parsed = seedDbSchema.shape.state.safeParse(meta?.['state']);
    if (!parsed.success)
      throw new SeedNotCapturableError('Seed has no current state checkpoint; rebuild it');
    return parsed.data;
  }

  // ── list / remove ───────────────────────────────────────────────────────

  async list(): Promise<SeedListing[]> {
    const out: SeedListing[] = [];
    for (const ref of await this.deps.store.list()) {
      let manifest: SeedManifest;
      try {
        manifest = await this.deps.store.readManifest(ref);
      } catch (error) {
        // An unreadable manifest is a hard-stale seed with one reason.
        const reason = errorMessage(error);
        out.push({
          ref,
          dir: this.deps.store.dir(ref),
          manifest: null as unknown as SeedManifest,
          classification: { class: 'hard', hard: [`manifest unreadable: ${reason}`], soft: [] },
        });
        continue;
      }
      out.push({
        ref,
        dir: this.deps.store.dir(ref),
        manifest,
        classification: await this.classify(manifest),
      });
    }
    return out;
  }

  remove(ref: SeedLocation): Promise<boolean> {
    return this.deps.store.remove(ref);
  }

  // ── helpers ─────────────────────────────────────────────────────────────

  // The new CR's run history for the seed's records: the seed's own tree re-keyed, or the one the
  // inference rule gives a seed captured before run history.
  private async seedRunHistory(
    db: SeedDb,
    newCrId: string,
    copied: readonly SeedRecord[],
    recordIds: ReadonlyMap<string, string>,
  ): Promise<{
    history: RestoredRunHistory;
    runNumber: number;
    placementOf: (record: SeedRecord) => Placement | null;
  }> {
    if (db.runHistory !== undefined && db.runHistory.currentRunId !== null) {
      const restored = restoreRunHistory(db.runHistory, newCrId, randomUUID);
      if (restored.currentRunNumber === null)
        throw new SeedNotCapturableError('Seed run history has no current run');
      return {
        history: restored.history,
        runNumber: restored.currentRunNumber,
        placementOf: (record) => restored.placementOf(record.placement) ?? null,
      };
    }
    const definitions = getWorkflowDefinitionService();
    const inferred = inferSeedRunHistory({
      changeRequestId: newCrId,
      runNumber: db.state.run ?? 1,
      definition: {
        cr: await definitions.resolveDefault('cr'),
        phase: await definitions.resolveDefault('phase'),
      },
      records: copied.map((record) => ({
        id: allocatedRecordId(recordIds, record.id),
        activityType: record.activityType,
        inputData: record.inputData,
        startedAt: record.startedAt === null ? null : new Date(record.startedAt),
      })),
      newId: randomUUID,
      now: new Date(),
    });
    return {
      history: inferred.history,
      runNumber: db.state.run ?? 1,
      placementOf: (record) =>
        inferred.placements.get(allocatedRecordId(recordIds, record.id)) ?? null,
    };
  }

  private async validateSeed(db: SeedDb, manifest: SeedManifest): Promise<void> {
    assertCrState(db.state);
    if (db.state.crId !== manifest.capturedFrom.crId || db.state.designCorrection !== undefined)
      throw new SeedNotCapturableError('Seed has foreign or active correction authority');
    if (
      db.state.inputs.length > 0 ||
      Object.values(db.state.steps).some(
        (step) => Object.keys(step.activeExecutions ?? {}).length > 0,
      )
    )
      throw new SeedNotCapturableError('Seed has active control or execution authority');
    const evidence = new Map(db.evidence.map((row) => [row.id, row]));
    if (evidence.size !== db.evidence.length)
      throw new SeedNotCapturableError('Seed has duplicate evidence identities');
    const closure = await seedCaptureClosure({
      state: db.state,
      selected: db.records,
      candidates: db.records.map((row) => ({ ...row, changeRequestId: db.state.crId })),
      store: {
        load: (_crId, id) => {
          const row = evidence.get(id);
          if (row === undefined) return Promise.reject(new Error(`Seed evidence ${id} is missing`));
          return Promise.resolve(row.payload);
        },
      },
    });
    if (closure.evidence.length !== db.evidence.length)
      throw new SeedNotCapturableError('Seed has evidence outside its exact historical closure');
  }

  private async classify(manifest: SeedManifest): Promise<SeedClassification> {
    const scenarioRaw = await this.deps.readScenario(manifest.repo, manifest.scenario);
    const definitions = getWorkflowDefinitionService();
    const recorded = {
      cr: await definitions.resolveDefault('cr'),
      phase: await definitions.resolveDefault('phase'),
    };
    const activityTypes = Object.keys(manifest.fingerprints.perActivity);
    const resolved = await repositoryNamed(manifest.repository.name);
    const fingerprints = await this.fingerprintsFor(
      recorded,
      scenarioRaw ?? '',
      activityTypes,
      resolved?.id ?? '',
      manifest.repository.baseSha,
    );
    const repo = await repositoryNamed(manifest.repository.name);
    const targetBranchSha =
      repo === null
        ? null
        : await getGitService().headSha(repo.id, manifest.repository.targetBranch);
    const execution =
      this.deps.resolveExecution === undefined
        ? {}
        : await this.deps.resolveExecution(activityTypes);
    const current: CurrentState = {
      fingerprints,
      execution,
      targetBranchSha,
      repositoryResolved: repo !== null,
    };
    const cls = classifySeed(manifest, current);
    if (scenarioRaw === null) cls.hard.unshift(`scenario file "${manifest.scenario}" is gone`);
    if (cls.hard.length > 0) cls.class = 'hard';
    return cls;
  }

  private async fingerprintsFor(
    recorded: DefinitionSnapshot,
    scenarioRaw: string,
    activityTypes: readonly string[],
    repoId: string,
    baseSha: string,
  ): Promise<SeedFingerprints> {
    const git = getGitService();
    const mapFiles = await git.listFilesAtSha(repoId, baseSha, '_rogo');
    const map: SeedDocument[] = [];
    for (const p of mapFiles) {
      const content = await git.readFileAtSha(repoId, baseSha, p);
      if (content !== null) map.push({ path: p, content });
    }
    return {
      // Compare code structure using the same concrete defaults on both sides. Captured
      // per-CR budget overrides remain in state; settings are frozen anew for pending work.
      definition: hashDefinitions({
        cr: withGateSettings(freezeGateValidatorRoles(recorded.cr), null),
        phase: withGateSettings(freezeGateValidatorRoles(recorded.phase), null),
      }),
      scenario: hashText(scenarioRaw),
      shared: await this.deps.fingerprints.shared(),
      perActivity: await this.deps.fingerprints.perActivity(activityTypes),
      target: { codeMap: hashDocuments(map) },
    };
  }

  private async documentRevisions(
    crId: string,
    crNumber: number,
    slug: string,
    records: readonly SeedRecord[],
  ): Promise<SeedDb['documentRevisions']> {
    const documents = getProducedDocumentRepository();
    const prefix = `${crDocsDirRel(crNumber, slug)}/`;
    const paths = await documents.underPath(crId, prefix);
    const owners = new Set(records.map((record) => record.id));
    const revisions = await Promise.all(
      paths.map((document) => documents.history(crId, document.path)),
    );
    return revisions
      .flat()
      .filter((row) => row.activityRecordId === null || owners.has(row.activityRecordId))
      .toSorted((a, b) => a.sequence - b.sequence)
      .map((row) => ({
        path: row.path.slice(prefix.length),
        content: row.content,
        activityRecordId: row.activityRecordId,
        writeIntentId: row.writeIntentId,
      }));
  }

  // Every document under the CR docs folder as the seed's records left it, except the step trail:
  // each path's newest revision written by none of the change request's attempts or by a captured
  // one (`documentRevisions`' selection). `requirements.md` is among them — what the context
  // gatherer reads as `requirements_doc` and what an instantiated CR is created from, so the
  // capture refuses a seed without it.
  private async documentsOf(
    crId: string,
    crNumber: number,
    slug: string,
    records: readonly SeedRecord[],
  ): Promise<SeedDocument[]> {
    const documents = getProducedDocumentRepository();
    const prefix = `${crDocsDirRel(crNumber, slug)}/`;
    const owners = new Set(records.map((record) => record.id));
    const newest = new Map<string, { id: string; sequence: number }>();
    for (const row of await documents.revisionMetadata(crId)) {
      if (!row.path.startsWith(prefix) || row.path.startsWith(`${prefix}steps/`)) continue;
      if (row.activityRecordId !== null && !owners.has(row.activityRecordId)) continue;
      const kept = newest.get(row.path);
      if (kept === undefined || kept.sequence < row.sequence) newest.set(row.path, row);
    }
    const out: SeedDocument[] = [];
    for (const [path, row] of [...newest].toSorted(([a], [b]) => a.localeCompare(b))) {
      const revision = await documents.revision(crId, row.id);
      if (revision !== null && revision.content !== '')
        out.push({ path: path.slice(prefix.length), content: revision.content });
    }
    if (!out.some((d) => d.path === REQUIREMENTS_MD)) {
      throw new SeedNotCapturableError(
        `CR-${String(crNumber)}: the store holds no ${REQUIREMENTS_MD} for it`,
      );
    }
    return out;
  }
}

export function seedRefName(ref: SeedLocation): string {
  return `refs/seeds/${ref.scenario}-${ref.step}`;
}
