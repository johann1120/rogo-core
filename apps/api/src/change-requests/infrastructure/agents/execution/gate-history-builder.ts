// The gate history's I/O (_plans/gate-cycle-history.md): read this gate's step
// revisions from accepted CR state records, date them by completion, read the
// phase's uncommitted files, and hand all of it to the pure core
// (`core/gate-history`) to decide and render.
//
// The phase gate's reviewers get it from cycle 1 (_plans/pipeline-efficiency.md
// #10): this round's verification — the verifiers ran before them — and the
// "Now" block.
//
// Never fails a run. A trail it cannot read logs `gate_history.unavailable`
// and returns the base reference; a diff it cannot read logs
// `gate_history.now_unavailable` and drops only the "Now" block.
//
// A reviewer's build from round 2 on also starts the gate comment ledger
// (_plans/jev/jev-pilots-implementation.md 5.2): every item the gate's earlier
// rejections asked for, put to `gate_comment_addressed` against the delivery
// the round reviews. It runs behind the build and is never awaited — its reads
// are its own, so the section returned is the one returned without it, whatever
// the model, the log or the reads do — and a failure only logs. It checks its
// model's route before any read (the model use and `hasRoute`, both cached by
// their adapters), so on a box with no route it reads nothing.
//
// Once `gate_comment_addressed` acts (7.3, built and left off), the reviewer's
// build reads the ledger back: the rows of the exact delivery it reviews, waited
// for up to DECIDE_TIMEOUT_MS, and the items judged still open above their
// threshold listed under "Still open from earlier rounds". Missing answers leave
// today's section; with the switch off nothing is read back or waited for, and
// the section is today's byte for byte.

import { type CrEvidenceRef, type CrStateGate, readDeliveryRunPart } from '@rogo/api-schemas';
import { normalizeRepoPath } from '@rogo/api-schemas/primitives';
import { getLogger } from '../../../../logger.js';
import { getGitService } from '../../../../shared/core/ports/GitService.port.js';
import {
  type LedgerAsk,
  ledgerActs,
  stillOpenWithin,
} from '../../../core/decide/act/still-open.js';
import type { CitedDiff, DeliveryReads } from '../../../core/decide/gate-ledger/delivery.js';
import {
  type LedgerPlan,
  ledgerOn,
  ledgerPlan,
  ledgerRouted,
  startLedger,
} from '../../../core/decide/gate-ledger/ledger.js';
import type { DecisionScope } from '../../../core/decide/types.js';
import {
  MARKER_FILES,
  parsePhaseStepId,
  parseStepPath,
  STEPS_DIR,
} from '../../../core/deliverables/layout.js';
import type { ActivityRecordRow } from '../../../core/domain/activity-record.js';
import type { DefinitionSnapshot } from '../../../core/domain/definition-snapshot.js';
import { currentRunRecordsOf } from '../../../core/domain/run-history-scope.js';
import { readGateDefinition } from '../../../core/gate-history/definition.js';
import {
  buildGateTrail,
  type DocsNow,
  docsBaseOf,
  docsNowOf,
  type GateNow,
  type GatePosition,
  type GateTrail,
  gateBudgetFor,
  gateNowOf,
  gatePositionOf,
  isOtherProducersDocument,
  producerDocuments,
  type RoundVerification,
  renderGateHistory,
  renderNowBlocks,
  roundInFlight,
  type StepFolder,
  type StepFolderFile,
  type StillOpenItem,
  TRAIL_FILES,
  verifiersToTell,
} from '../../../core/gate-history/index.js';
import { getChangeRequestService } from '../../../core/ports/ChangeRequestService.port.js';
import { getCrEvidence } from '../../../core/ports/CrEvidence.port.js';
import {
  baseCrHistoryText,
  type CrHistory,
  type CrHistoryInput,
  type ICrHistoryBuilder,
} from '../../../core/ports/CrHistoryBuilder.port.js';
import { getCrStateReader } from '../../../core/ports/CrStateReader.port.js';
import {
  getProducedDocumentRepository,
  type ProducedDocumentRevision,
} from '../../../core/ports/ProducedDocumentRepository.port.js';
import { getScopeContextResolver } from '../../../core/ports/ScopeContextResolver.port.js';
import { exportProvenanceOf } from '../../../core/review-protocol/export-provenance.js';
import { changeBaseOf } from '../../../core/scope/change-tree-facts.js';
import { scopeRangeOf } from '../../../core/scope/cr-changes.js';

function deliveryOrder(a: RetainedDelivery, b: RetainedDelivery): number {
  return (
    (a.record.completedAt?.getTime() ?? Infinity) - (b.record.completedAt?.getTime() ?? Infinity) ||
    a.record.createdAt.getTime() - b.record.createdAt.getTime() ||
    (a.record.id < b.record.id ? -1 : Number(a.record.id > b.record.id))
  );
}

interface RetainedDelivery {
  record: ActivityRecordRow;
  documents: ProducedDocumentRevision[];
}

// Current state owns acceptance. A newer retained draft is never a delivery.
async function retainedDeliveries(
  input: Pick<CrHistoryInput, 'changeRequestId' | 'phaseId'>,
  position: GatePosition,
): Promise<RetainedDelivery[]> {
  const projection = await getCrStateReader().read(input.changeRequestId);
  if (projection === null) throw new Error('CR has no durable state projection');
  const scope = input.phaseId === null ? 'cr' : `phase:${input.phaseId}`;
  const logical = (physical: string): string =>
    `${scope}/${parsePhaseStepId(physical)?.stepId ?? physical}`;
  const opening = position.openingStepId?.slice(0, -(position.producer.length + 2));
  const ids = new Set<string>();
  const receipts = new Set<string>();
  const addRef = (ref: CrEvidenceRef | undefined): void => {
    if (ref?.kind === 'activity_record') {
      ids.add(ref.id);
      receipts.add(ref.id);
    }
  };
  const addBundle = async (ref: CrEvidenceRef | null | undefined): Promise<void> => {
    if (ref == null) return;
    const payload = await getCrEvidence().load(input.changeRequestId, ref.id);
    const value = ref.field === undefined ? payload : payload[ref.field];
    const recordIds =
      typeof value === 'object' && value !== null && 'recordIds' in value
        ? value.recordIds
        : undefined;
    if (!Array.isArray(recordIds) || !recordIds.every((id): id is string => typeof id === 'string'))
      throw new Error('Invalid gate history record bundle');
    for (const id of recordIds) ids.add(id);
  };
  for (const key of new Set([
    ...(opening === undefined ? [] : [logical(opening)]),
    logical(position.gateStepId),
  ])) {
    const step = new Map(Object.entries(projection.state.steps)).get(key);
    if (step !== undefined) {
      for (const id of step.recordIds) ids.add(id);
      addRef(step.resultRef);
      addRef(step.deliveryRecordRef);
      await addBundle(step.recordBundleRef);
    }
    await addGate(new Map(Object.entries(projection.state.gates)).get(key));
  }
  async function addGate(gate: CrStateGate | undefined): Promise<void> {
    if (gate === undefined) return;
    for (const id of [...gate.recordIds, ...gate.accumulatedRecordIds, ...gate.reviseRecordIds])
      ids.add(id);
    for (const decision of [
      ...Object.values(gate.decisions),
      ...Object.values(gate.lastDecisions ?? {}),
    ]) {
      if (decision.recordId !== null) ids.add(decision.recordId);
    }
    await addBundle(gate.recordBundleRef);
  }

  // The captured ids stay the answer; run history constrains them to the current run
  // (activity-data-model 5.1): an id the state holds that an earlier run placed is as missing as
  // one that is gone.
  const rows = await currentRunRecordsOf(input.changeRequestId);
  const accepted = rows.filter(
    (row) =>
      ids.has(row.id) &&
      row.phaseId === input.phaseId &&
      row.status !== 'running' &&
      row.status !== 'pending' &&
      (row.completedAt !== null || receipts.has(row.id)),
  );
  if ([...ids].some((id) => !rows.some((row) => row.id === id)))
    throw new Error('Accepted gate history record is missing');
  return Promise.all(
    accepted.map(async (record) => ({
      record,
      documents: await getProducedDocumentRepository().byRecord(input.changeRequestId, record.id),
    })),
  );
}

export class GateHistoryBuilder implements ICrHistoryBuilder {
  // The ledger asks still running, for a spec and for shutdown.
  private readonly ledgers = new Set<Promise<void>>();

  constructor(
    private readonly definitionOf: (
      changeRequestId: string,
    ) => Promise<DefinitionSnapshot | null> = readGateDefinition,
  ) {}

  async build(input: CrHistoryInput): Promise<CrHistory> {
    const base: CrHistory = {
      text: baseCrHistoryText(input.crDocsDirRel),
      reviewCommentsFromCycle: null,
    };
    let position: GatePosition | null;
    try {
      position = gatePositionOf(
        input.stepKey,
        input.activityType,
        await this.definitionOf(input.changeRequestId),
      );
    } catch (error) {
      getLogger().warn(
        { stepKey: input.stepKey, err: error },
        'gate_history.definition_unavailable',
      );
      return base;
    }
    if (position === null) return base;
    const asked = this.startLedger(input, position);
    // A gate's reviewers are told this round's verification — the phase gate's and the final
    // gate's alike (model-step-tools 2.5) — so they open with the section from cycle 1; every
    // other run only from cycle 2. A design or plan gate runs no verifier, so it tells none.
    const verifiers = verifiersToTell(position);
    // A code gate: a phase's, or the final gate, whose verifier runs the whole change.
    const codeGate = input.phaseId !== null || verifiers.length > 0;
    if (position.cycle <= 1 && verifiers.length === 0) return base;

    let folders: StepFolder[];
    try {
      folders = await readGateTrail(input, position, verifiers.length > 0);
    } catch (error) {
      getLogger().warn({ stepKey: input.stepKey, err: error }, 'gate_history.unavailable');
      return base;
    }
    const trail = buildGateTrail(position, folders);
    const reviewCommentsCarryNewest = input.reviewComments.length > 0;
    const stillOpen = await stillOpenFor(input, position, asked);
    const text = renderGateHistory({
      position,
      gateBudget: gateBudgetFor(position, input.stepParameters),
      trail,
      crDocsDirRel: input.crDocsDirRel,
      reviewCommentsCarryNewest,
      now: codeGate ? await gateNow(input) : null,
      docsNow: codeGate ? null : await docsNow(input, position, trail),
      verification: roundVerification(position, folders, verifiers),
      ...(stillOpen !== null && { stillOpen }),
    });
    if (text === null) return base;
    // Round 1 carries no earlier round, so it narrows no review comments.
    return { text, reviewCommentsFromCycle: position.cycle > 1 ? position.cycle - 1 : null };
  }

  // The "Now" blocks alone (`renderNowBlocks`), as `build` renders them from round 2 on: the
  // phase's uncommitted files, or the producer's documents since its last delivery — what a
  // revise keeps of the gate history (verified-review-cycle 5.3: checkpoint N's tree, the work it
  // edits). Read only when asked — for a revise — so `build` reads and returns what it did. Null
  // outside a gate, in round 1, or when nothing could be read (each read logs as `build`'s does).
  async nowBlocks(input: CrHistoryInput): Promise<string | null> {
    let position: GatePosition | null;
    try {
      position = gatePositionOf(
        input.stepKey,
        input.activityType,
        await this.definitionOf(input.changeRequestId),
      );
    } catch (error) {
      getLogger().warn(
        { stepKey: input.stepKey, err: error },
        'gate_history.definition_unavailable',
      );
      return null;
    }
    if (position === null || position.cycle <= 1) return null;
    const blocks =
      input.phaseId === null
        ? renderNowBlocks({ now: null, docsNow: await this.docsNowOf(input, position) })
        : renderNowBlocks({ now: await gateNow(input) });
    return blocks.length === 0 ? null : blocks.join('\n\n');
  }

  private async docsNowOf(input: CrHistoryInput, position: GatePosition): Promise<DocsNow | null> {
    try {
      const trail = buildGateTrail(position, await readGateTrail(input, position));
      return await docsNow(input, position, trail);
    } catch (error) {
      getLogger().warn({ stepKey: input.stepKey, err: error }, 'gate_history.unavailable');
      return null;
    }
  }

  // Whatever the ledger is still asking, settled.
  async settled(): Promise<void> {
    while (this.ledgers.size > 0) await Promise.all(this.ledgers);
  }

  // A reviewer from round 2 on: the ledger, started behind the build. Returns at once; nothing in
  // it can reach the build's result unless the ledger acts (7.3). Its model's route is checked
  // first, and with none the ledger reads nothing at all. What it returns settles once the ask is
  // started (its plan) or known never to start (null).
  private startLedger(input: CrHistoryInput, position: GatePosition): Promise<LedgerAsk | null> {
    if (position.role !== 'reviewer' || position.cycle < 2 || !ledgerOn()) {
      return Promise.resolve(null);
    }
    const started: { settle?: (ask: LedgerAsk | null) => void } = {};
    const asked = new Promise<LedgerAsk | null>((resolve) => {
      started.settle = resolve;
    });
    const onStarted = (ask: LedgerAsk | null): void => {
      started.settle?.(ask);
    };
    const task = ledgerRouted()
      .then((routed) => (routed ? askGateLedger(input, position, onStarted) : undefined))
      .catch((error: unknown) => {
        getLogger().warn({ stepKey: input.stepKey, err: error }, 'gate_ledger.failed');
      })
      .finally(() => {
        onStarted(null);
      });
    this.ledgers.add(task);
    void task.finally(() => this.ledgers.delete(task));
    return asked;
  }
}

// The items still open, read back once the ledger acts (7.3); null — the switch off, a producer, or
// round 1 — renders today's section.
async function stillOpenFor(
  input: CrHistoryInput,
  position: GatePosition,
  asked: Promise<LedgerAsk | null>,
): Promise<StillOpenItem[] | null> {
  if (position.role !== 'reviewer' || position.cycle < 2 || !ledgerActs()) return null;
  return stillOpenWithin(asked, { changeRequestId: input.changeRequestId, phaseId: input.phaseId });
}

// The ledger for one reviewer's run: the gate's folders through the round in
// flight (the delivery it reviews), the items of every earlier round, the
// delivery's reads, then the batch — one row per (item, delivery), shared with
// the round's other reviewers by the claim.
async function askGateLedger(
  input: CrHistoryInput,
  position: GatePosition,
  onStarted: (ask: LedgerAsk) => void,
): Promise<void> {
  const folders = await readGateTrail(input, position, true);
  const plan = ledgerPlan(position, folders);
  if (plan === null) return;
  const reads = await ledgerReads(input, position, plan, folders);
  const run = startLedger({
    at: { changeRequestId: input.changeRequestId, phaseId: input.phaseId },
    position,
    plan,
    reads,
    scope: await scopeOf(input),
  });
  onStarted({ plan, answered: run.results });
  const results = await run.results;
  getLogger().debug(
    {
      stepKey: input.stepKey,
      items: plan.items.length,
      answered: results.filter((r) => r.status === 'answered').length,
    },
    'gate_ledger.asked',
  );
}

// What the delivery is judged by beside its payload: the design and plan
// gates' documents since the delivery before, or the phase gate's uncommitted
// files and the diff of each file an item cites. Each read is best-effort.
async function ledgerReads(
  input: CrHistoryInput,
  position: GatePosition,
  plan: LedgerPlan,
  folders: StepFolder[],
): Promise<DeliveryReads> {
  if (input.phaseId === null) {
    const trail = buildGateTrail(position, folders);
    return {
      docsNow: await docsNow(input, position, trail, 'gate_ledger.reads_unavailable'),
      now: null,
      diffs: [],
    };
  }
  return {
    docsNow: null,
    now: await gateNow(input, 'gate_ledger.reads_unavailable'),
    diffs: await citedDiffs(input, plan),
  };
}

// At most this many cited files are diffed for one delivery.
const CITED_FILES = 12;

// Each cited file once, as a repo path (`./src/a.ts` and `src/a.ts` are one file); a citation
// that names no file in the repository (an absolute path, a `..` escape, the root) is not diffed.
async function citedDiffs(input: CrHistoryInput, plan: LedgerPlan): Promise<CitedDiff[]> {
  const files = [
    ...new Set(
      plan.items.flatMap((item) => {
        const file = item.file === null ? null : normalizeRepoPath(item.file);
        return file === null || file === '' ? [] : [file];
      }),
    ),
  ].slice(0, CITED_FILES);
  if (files.length === 0) return [];
  try {
    const git = getGitService();
    const head = await git.headSha(input.repositoryId, input.changeRequestBranch);
    if (head === null) return [];
    const diffs: CitedDiff[] = [];
    for (const file of files) {
      const { diff } = await git.fileDiff(
        input.repositoryId,
        input.changeRequestId,
        head,
        null,
        file,
      );
      if (diff.trim() !== '') diffs.push({ path: file, diff });
    }
    return diffs;
  } catch (error) {
    getLogger().warn({ stepKey: input.stepKey, err: error }, 'gate_ledger.reads_unavailable');
    return [];
  }
}

// Whom the rows are for; what cannot be resolved stays null.
async function scopeOf(input: CrHistoryInput): Promise<DecisionScope> {
  const known: DecisionScope = {
    repositoryId: input.repositoryId,
    changeRequestId: input.changeRequestId,
  };
  try {
    const scope = await getScopeContextResolver().resolve(input.changeRequestId);
    return { ...known, clientId: scope.clientId, customerId: scope.customerId };
  } catch (error: unknown) {
    // The rows are still written, for the ids that are known (run-logging 5.4).
    getLogger().warn({ stepKey: input.stepKey, err: error }, 'gate_ledger.scope_unresolved');
    return known;
  }
}

// What this round's verifiers delivered before the run started; null when
// none has (a history from before `verify-before-review`, where they ran
// beside the reviewers).
function roundVerification(
  position: GatePosition,
  folders: readonly StepFolder[],
  verifiers: readonly string[],
): RoundVerification | null {
  if (verifiers.length === 0) return null;
  const entries = roundInFlight(position, folders, verifiers);
  return entries.length === 0 ? null : { cycle: position.cycle, entries };
}

function findingRecord(record: ActivityRecordRow) {
  const { id, activityType, inputData, outputData } = record;
  if (record.deliveryError != null || readDeliveryRunPart(outputData).findingProtocol !== 2)
    return {};
  return { record: { id, activityType, inputData, outputData } };
}

// The step folders this gate run can have written: the step that opened the
// gate, and every folder under the gate's own step id — the rounds before the
// one in flight, and with `withRoundInFlight` that round too (its verifiers
// deliver before a reviewer starts). Which of them count is the core's
// decision (`buildGateTrail`, `roundInFlight`); this only reads.
export async function readGateTrail(
  input: Pick<CrHistoryInput, 'changeRequestId' | 'phaseId' | 'crDocsDirRel'>,
  position: GatePosition,
  withRoundInFlight = false,
): Promise<StepFolder[]> {
  const last = withRoundInFlight ? position.cycle : position.cycle - 1;
  const folders = new Map<string, StepFolder>();
  const retained = await retainedDeliveries(input, position);
  const deliveries = retained.toSorted(deliveryOrder);
  for (const { record, documents } of deliveries) {
    for (const doc of documents.toSorted((a, b) => a.sequence - b.sequence)) {
      if (!doc.path.startsWith(`${input.crDocsDirRel}/${STEPS_DIR}/`)) continue;
      const parsed = parseStepPath(doc.path);
      if (
        parsed === null ||
        parsed.cycle > last ||
        !(
          parsed.stepId === position.openingStepId ||
          parsed.stepId.startsWith(`${position.gateStepId}--`)
        ) ||
        !new Set<string>(TRAIL_FILES).has(parsed.file) ||
        (record.deliveryError != null && !new Set<string>(MARKER_FILES).has(parsed.file))
      )
        continue;
      const key = parsed.stepKey;
      const folder = folders.get(key) ?? { stepId: parsed.stepId, cycle: parsed.cycle, files: [] };
      const file: StepFolderFile = {
        ...findingRecord(record),
        name: parsed.file,
        content: doc.content,
        committedAt:
          record.completedAt === null ? null : Math.floor(record.completedAt.getTime() / 1000),
        ...(record.deliveredSha != null && { commitSha: record.deliveredSha }),
      };
      folder.files = [...folder.files.filter((prior) => prior.name !== file.name), file];
      folders.set(key, folder);
    }
  }
  return [...folders.values()];
}

// Every file this phase changed and has not committed — the branch head
// against the worktree, the rule `/changes` uses for the running phase.
async function gateNow(
  input: CrHistoryInput,
  unavailable = 'gate_history.now_unavailable',
): Promise<GateNow | null> {
  try {
    const git = getGitService();
    // A phase gate's files are its uncommitted work, from the phase's start; the final gate's are
    // the whole change, from its base (model-step-tools 2.5) — the scopes `cr-changes.ts` owns.
    const range = await scopeRangeOf(input.phaseId === null ? 'cr' : 'phase', {
      base: () => crBaseOf(input),
      phaseStart: () => branchHeadOf(input),
      reviewedTree: () => Promise.resolve(null),
      targetTip: () => Promise.resolve(null),
    });
    const rows = await git.changedFiles(
      input.repositoryId,
      input.changeRequestId,
      range.from,
      range.to,
    );
    return gateNowOf(
      rows,
      input.crDocsDirRel,
      await exportProvenanceOf(input),
      input.phaseId === null ? 'cr' : 'phase',
    );
  } catch (error) {
    getLogger().warn({ stepKey: input.stepKey, err: error }, unavailable);
    return null;
  }
}

async function branchHeadOf(input: CrHistoryInput): Promise<string> {
  const head = await getGitService().headSha(input.repositoryId, input.changeRequestBranch);
  if (head === null) throw new Error(`branch ${input.changeRequestBranch} has no head`);
  return head;
}

// The change request's base (`changeBaseOf`): where the final gate's "Now" is measured from.
async function crBaseOf(input: CrHistoryInput): Promise<string> {
  const cr = await getChangeRequestService().findById(input.changeRequestId);
  if (cr === null) throw new Error(`change request ${input.changeRequestId} not found`);
  return await changeBaseOf(cr, getGitService());
}

// The design and plan gates: fold only accepted producer revisions through
// each delivery, comparing immutable contents with the previous delivery.
async function docsNow(
  input: CrHistoryInput,
  position: GatePosition,
  trail: GateTrail,
  unavailable = 'gate_history.now_unavailable',
): Promise<DocsNow | null> {
  const documents = producerDocuments(position.producer);
  const base = docsBaseOf(position, trail);
  if (documents === null || base === null) return null;
  try {
    const prefix = `${input.crDocsDirRel}/`;
    const currentCycle = reviewedDeliveryCycle(position);
    const retained = await retainedDeliveries(input, position);
    const accepted = retained
      .filter(
        ({ record }) => record.activityType === position.producer && record.deliveryError == null,
      )
      .map((delivery) => ({ ...delivery, cycle: deliveryCycle(delivery, position, prefix) }))
      .filter(
        (delivery): delivery is typeof delivery & { cycle: number } =>
          delivery.cycle !== null && delivery.cycle <= currentCycle,
      )
      .toSorted((a, b) => a.cycle - b.cycle || deliveryOrder(a, b));
    const before = new Map<string, string>();
    const current = new Map<string, string>();
    for (const delivery of accepted) {
      for (const doc of delivery.documents.toSorted((a, b) => a.sequence - b.sequence)) {
        if (!doc.path.startsWith(prefix)) continue;
        const relative = doc.path.slice(prefix.length);
        if (
          !matchesDocument(documents, relative) ||
          isOtherProducersDocument(position.producer, relative)
        )
          continue;
        current.set(relative, doc.content);
        if (delivery.cycle <= base.cycle) before.set(relative, doc.content);
      }
    }
    if (current.size === 0) return null;
    const present = [...current.keys()];
    const changed = new Set(
      present.filter((document) => before.get(document) !== current.get(document)),
    );
    return docsNowOf(base.cycle, present, changed);
  } catch (error) {
    getLogger().warn({ stepKey: input.stepKey, err: error }, unavailable);
    return null;
  }
}

function matchesDocument(roots: readonly string[], relative: string): boolean {
  return roots.some((root) => (root.endsWith('/') ? relative.startsWith(root) : relative === root));
}

function deliveryCycle(
  delivery: RetainedDelivery,
  position: GatePosition,
  prefix: string,
): number | null {
  const cycles = delivery.documents.flatMap((doc) => {
    const parsed = parseStepPath(doc.path);
    return parsed !== null &&
      doc.path.startsWith(`${prefix}${STEPS_DIR}/`) &&
      (parsed.stepId === position.openingStepId ||
        parsed.stepId.startsWith(`${position.gateStepId}--`))
      ? [parsed.cycle]
      : [];
  });
  return cycles.length === 0 ? null : Math.max(...cycles);
}

function reviewedDeliveryCycle(position: GatePosition): number {
  return position.role === 'reviewer' ? position.cycle : position.cycle - 1;
}
