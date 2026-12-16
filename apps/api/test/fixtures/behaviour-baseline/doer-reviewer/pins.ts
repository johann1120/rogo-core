// What today's api readers answer over the captured records (plan-review-on-the-shared-doer-
// reviewer-base 0.4), one function per family, each the value a pinned file under `pinned/` holds.
// `behaviour-baseline.spec.ts` pins the workflow's reads, `cr:timing`, the run audit and the
// bench; `stored-review-records-baseline.spec.ts` the review protocol, the failed list and
// convergence; `code-review-stored-legacy.spec.ts` the code reviews. Each reader is called as its
// caller calls it, on the record as stored.

import { storedCodeReviewSchema } from '@rogo/api-schemas';

import { getDeliverableSpec } from '../../../../src/change-requests/core/deliverables/index.js';
import {
  hoistedAssuranceLevel,
  hoistedAssurancePinned,
  hoistedTouchedAreas,
  resolveAssurance,
  toldAssuranceLevel,
} from '../../../../src/change-requests/core/domain/assurance-level.js';
import type { DefinitionSnapshot } from '../../../../src/change-requests/core/domain/definition-snapshot.js';
import type { CrWorkflowInput } from '../../../../src/change-requests/core/domain/inputs.js';
import {
  projectReviseOutputs,
  projectStepOutput,
} from '../../../../src/change-requests/core/domain/step-output-projection.js';
import type { WorkflowStepRow } from '../../../../src/change-requests/core/domain/workflow.js';
import {
  buildGateTrail,
  gatePositionOf,
  renderGateHistory,
  type StepFolder,
} from '../../../../src/change-requests/core/gate-history/index.js';
import {
  claimsOf,
  type ReviewerProtocolAdapter,
} from '../../../../src/change-requests/core/review-protocol/adapter.js';
import {
  convergenceDecisionOf,
  fixesOfDelivery,
  renderConvergenceQuestion,
  roundProgressOf,
} from '../../../../src/change-requests/core/review-protocol/convergence.js';
import {
  type FailedEntry,
  failedEntryIds,
  failedListOfRound,
  personFailedEntries,
  type RoundVerdict,
  renderFailedList,
  verifierFailedEntry,
} from '../../../../src/change-requests/core/review-protocol/failed-list.js';
import { protocolContractLookup } from '../../../../src/change-requests/core/structured-contract/protocol-lookup.js';
import { getStructuredContract } from '../../../../src/change-requests/core/structured-contract/registry.js';
import { reviewProtocolReads } from '../../../../src/change-requests/core/structured-contract/review-protocol-reads.js';
import { buildTimingReport } from '../../../../src/change-requests/core/timing/timing-report.js';
import { gateState } from '../../../../src/change-requests/infrastructure/temporal/workflows/state-gate.js';
import {
  type EvidenceActivities,
  StateRuntime,
} from '../../../../src/change-requests/infrastructure/temporal/workflows/state-runtime.js';
import type { AnyMeasurer } from '../../../../src/run-insights/core/bench/framework/ports.js';
import { designExecutionMeasurer } from '../../../../src/run-insights/core/bench/measurers/design-execution.js';
import { designInputMeasurer } from '../../../../src/run-insights/core/bench/measurers/design-input.js';
import { designLevelsMeasurer } from '../../../../src/run-insights/core/bench/measurers/design-levels.js';
import { designPricingMeasurer } from '../../../../src/run-insights/core/bench/measurers/design-pricing.js';
import { designTimingMeasurer } from '../../../../src/run-insights/core/bench/measurers/design-timing.js';
import { doerClaims } from '../../../../src/run-insights/core/run-audit/checks/doer-claims.js';
import { findingsOffList } from '../../../../src/run-insights/core/run-audit/checks/findings-off-list.js';
import { obligationLedger } from '../../../../src/run-insights/core/run-audit/checks/obligation-ledger.js';
import {
  answersOf,
  attestedLedgersOf,
  byPerson,
  carriedConfirmsOf,
  changedPathsOf,
  classifiedAreasOf,
  deliveredScopesOf,
  doerListOf,
  obligationAttestationsOf,
  primaryAreaOf,
  refusalCodesOf,
  reviewFindingsOf,
  touchedAreasOf,
} from '../../../../src/run-insights/core/run-audit/checks/obligation-reads.js';
import { obligationsDisputed } from '../../../../src/run-insights/core/run-audit/checks/obligations-disputed.js';
import { obligationsLedgerMismatch } from '../../../../src/run-insights/core/run-audit/checks/obligations-ledger-mismatch.js';
import { obligationsUnanswered } from '../../../../src/run-insights/core/run-audit/checks/obligations-unanswered.js';
import {
  obligationsUnattested,
  obligationsUnattestedCarried,
} from '../../../../src/run-insights/core/run-audit/checks/obligations-unattested.js';
import {
  reviewCycleOf,
  reviewGatesOf,
} from '../../../../src/run-insights/core/run-audit/checks/review-cycle.js';
import { runObligationLedger } from '../../../../src/run-insights/core/run-audit/checks/run-obligation-ledger.js';
import { memoryProgress } from '../../../_helpers/memory-progress.js';
import type { CapturedCr, CapturedRecord } from './records.js';
import { attemptViewOf, benchRecordsOf, plain, recordViewOf, timingSourceOf } from './views.js';

type Json = Record<string, unknown>;

function isPanelMember(record: CapturedRecord): boolean {
  const panel = record.inputData?.['panel'];
  return panel !== null && typeof panel === 'object' && Reflect.get(panel, 'role') === 'member';
}

function parametersOf(record: CapturedRecord): Json {
  const parameters = record.inputData?.['parameters'];
  return parameters !== null && typeof parameters === 'object' && !Array.isArray(parameters)
    ? (parameters as Json)
    : {};
}

// ── the workflow's reads ────────────────────────────────────────────────────

/** Per record: what crosses into the workflow, the level it was told, the assurance it hoists. */
export function doerReviewerWorkflowReadsOf(cr: CapturedCr): Json {
  return Object.fromEntries(
    cr.records.map((record) => [
      record.name,
      {
        projectStepOutput: projectStepOutput(record.outputData),
        toldAssuranceLevel: toldAssuranceLevel(parametersOf(record)),
        hoistedAssuranceLevel: hoistedAssuranceLevel(record.outputData),
        hoistedAssurancePinned: hoistedAssurancePinned(record.outputData),
        hoistedTouchedAreas: hoistedTouchedAreas(record.outputData),
      },
    ]),
  );
}

// A one-gate run in the workflow's state (as `cr-state-gate.spec.ts` builds it): the gate's write
// is where `hoistOutput` runs, over the revise outputs the gate keeps.
function gateRuntime(): {
  runtime: StateRuntime;
  row: Extract<WorkflowStepRow, { kind: 'gate_cycle' }>;
} {
  const row: Extract<WorkflowStepRow, { kind: 'gate_cycle' }> = {
    id: 'gate',
    stepIndex: 2,
    nextStepIndex: null,
    kind: 'gate_cycle',
    activityType: null,
    config: {
      producerActivityType: 'producer',
      validatorActivityTypes: ['reviewer'],
      maxCycles: 3,
      approvalPolicy: 'all',
      onBlock: 'notify_human',
      statusOnEntry: 'design_review',
    },
  };
  const definition = {
    id: 'def',
    name: 'baseline',
    kind: 'cr' as const,
    version: 1,
    scopeLevel: 'global' as const,
    scopeId: null,
    steps: [row],
  };
  const input: CrWorkflowInput = {
    changeRequestId: 'cr',
    correlationId: 'corr',
    definition,
    phaseDefinition: { ...definition, id: 'phase', kind: 'phase', steps: [] },
    scopeContext: {
      changeRequestId: 'cr',
      repositoryId: 'repo',
      repositoryName: 'repo',
      projectId: 'p',
      projectName: 'p',
      productId: 'p',
      productName: 'p',
      customerId: 'c',
      customerName: 'c',
      clientId: 'c',
      clientName: 'c',
    },
  };
  const evidence = new Map<string, Json>();
  const activities: EvidenceActivities = {
    ...memoryProgress(),
    saveCrEvidenceFn: ({ key, payload }) => {
      evidence.set(key, structuredClone(payload));
      return Promise.resolve({ id: key });
    },
    loadCrEvidenceFn: ({ id }) => Promise.resolve(structuredClone(evidence.get(id) ?? {})),
    loadStepOutputsFn: () => Promise.resolve([]),
    loadCrInputFn: () => Promise.resolve({ data: {}, disposition: 'pending', receipt: null }),
    markCrInputAppliedFn: () => Promise.resolve(),
  };
  return { runtime: new StateRuntime(input, activities), row };
}

// What the gate's step holds after a write that keeps `outputs` as its revise outputs.
async function hoistedBy(outputs: readonly (Json | null)[]): Promise<Json> {
  const { runtime, row } = gateRuntime();
  runtime.change((state) => {
    state.position = {
      crStepKey: 'cr/gate',
      crStepIndex: row.stepIndex,
      phaseId: null,
      phaseIndex: -1,
      phaseStepKey: null,
      phaseStepIndex: -1,
      activityType: null,
      cycle: 1,
      gateAt: null,
    };
    const step = state.steps['cr/gate'];
    if (step !== undefined) {
      step.status = 'running';
      step.cycle = 1;
    }
  });
  await gateState(runtime, row, 'cr/gate').write({
    phaseId: null,
    stepIndex: row.stepIndex,
    stepId: row.id,
    at: 'validators',
    cycle: 1,
    decided: new Map(),
    memory: {
      accumulated: [],
      recordIds: [],
      failedList: [],
      reviseOutputs: [...outputs],
      escalationPublished: false,
      mustFixOutstanding: false,
      noVerdictOutstanding: null,
      producerPanel: { last: { memberRecordIds: [], panelKeys: [] } },
    },
  });
  const step = runtime.state.steps['cr/gate'];
  return {
    assuranceLevel: step?.assuranceLevel ?? null,
    oneWayDoor: step?.oneWayDoor ?? null,
  };
}

/**
 * Per doer record, and per doer type's chain (a gate's revise outputs, members left out): what
 * `hoistOutput` leaves on the gate's step, what `projectReviseOutputs` keeps, and the CR's
 * `resolveAssurance` over every record.
 */
export async function doerReviewerHoistsOf(cr: CapturedCr): Promise<Json> {
  const doers = cr.records.filter(
    (record) =>
      ['solution_architect', 'detailed_design', 'release_planner', 'developer'].includes(
        record.activityType,
      ) && !isPanelMember(record),
  );
  const perRecord: Json = {};
  for (const record of doers) perRecord[record.name] = await hoistedBy([record.outputData]);
  const chains = new Map<string, Json>();
  for (const type of new Set(doers.map((record) => record.activityType))) {
    const outputs = doers
      .filter((record) => record.activityType === type)
      .map((record) => record.outputData);
    const kept = projectReviseOutputs(outputs);
    chains.set(type, {
      hoistOutput: await hoistedBy(outputs),
      // Every earlier output projected; the latest kept whole — the same object, not a copy.
      projectReviseOutputs: {
        earlier: kept.slice(0, -1),
        latestWhole: kept.at(-1) === outputs.at(-1),
      },
    });
  }
  return {
    hoistOutput: perRecord,
    chains: Object.fromEntries(chains),
    resolveAssurance: resolveAssurance(cr.records.map((record) => record.outputData)),
  };
}

// ── cr:timing ───────────────────────────────────────────────────────────────

/** `buildTimingReport`'s per-activity rows over the records alone (no turns, sessions, requests). */
export function doerReviewerTimingOf(cr: CapturedCr): unknown {
  return plain(buildTimingReport(timingSourceOf(cr)).rows);
}

// ── the run audit ───────────────────────────────────────────────────────────

// An attempt as its key, a run as its record: a reader's answer holds the whole attempt it came
// from, and the pinned file names it instead of copying its output again.
function compact(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((item) => compact(item));
  if (value instanceof Map) {
    return new Map([...value.entries()].map(([key, item]) => [key, compact(item)]));
  }
  if (value instanceof Set) return new Set([...value].map((item) => compact(item)));
  if (value === null || typeof value !== 'object') return value;
  const fields = value as Json;
  if (typeof fields['key'] === 'string' && 'outputData' in fields && 'activityRecordId' in fields) {
    return { attempt: fields['key'] };
  }
  if (typeof fields['activityRecordId'] === 'string' && 'last' in fields && 'attempts' in fields) {
    return { run: fields['activityRecordId'], activityType: fields['activityType'] };
  }
  return Object.fromEntries(Object.entries(fields).map(([key, item]) => [key, compact(item)]));
}

const AUDIT_CHECKS = [
  obligationsUnanswered,
  obligationsUnattested,
  obligationsUnattestedCarried,
  obligationsDisputed,
  obligationsLedgerMismatch,
  findingsOffList,
  runObligationLedger,
  doerClaims,
];

/**
 * The run audit over the CR's records: the obligation ledger, each attempt's obligation reads, the
 * review gates and their cycle (through the registered contracts' reads), and each check's result.
 */
export function doerReviewerAuditOf(cr: CapturedCr): unknown {
  const view = recordViewOf(cr);
  const reads = Object.fromEntries(
    cr.records.map((record) => {
      const attempt = attemptViewOf(record);
      return [
        record.name,
        {
          doerList: doerListOf(attempt),
          answers: answersOf(attempt),
          obligationAttestations: obligationAttestationsOf(attempt),
          carriedConfirms: carriedConfirmsOf(attempt),
          attestedLedgers: attestedLedgersOf(attempt),
          reviewFindings: reviewFindingsOf(attempt),
          refusalCodes: refusalCodesOf(attempt),
          byPerson: byPerson(attempt),
          touchedAreas: touchedAreasOf(attempt),
          changedPaths: changedPathsOf(attempt),
          deliveredScopes: deliveredScopesOf(attempt),
        },
      ];
    }),
  );
  const ledger = obligationLedger(view);
  return plain(
    compact({
      obligationLedger: {
        ...ledger,
        // Each entry names its producer record; the producers are listed once, above it.
        entries: ledger.entries.map((entry) => ({
          ...entry,
          producer: entry.producer.run.activityRecordId,
        })),
      },
      reads,
      classifiedAreas: classifiedAreasOf(view),
      primaryArea: primaryAreaOf(view),
      reviewGates: reviewGatesOf(view),
      reviewCycle: reviewCycleOf(view, reviewProtocolReads),
      checks: Object.fromEntries(AUDIT_CHECKS.map((check) => [check.id, check.run(view)])),
    }),
  );
}

// ── the bench ───────────────────────────────────────────────────────────────

const DESIGN_MEASURERS: readonly AnyMeasurer[] = [
  designInputMeasurer,
  designTimingMeasurer,
  designPricingMeasurer,
  designLevelsMeasurer,
  designExecutionMeasurer,
];

/** Each design measurer's numbers over the CR, as the bench reads its timing report and records. */
export function doerReviewerBenchOf(cr: CapturedCr): unknown {
  const input = {
    scenario: { scenario: `copy-of-prod/cr-${String(cr.crNumber)}`, expectedDepth: 'full' },
    timing: buildTimingReport(timingSourceOf(cr)),
    records: benchRecordsOf(cr),
    targetSha: null,
  };
  return plain(
    Object.fromEntries(DESIGN_MEASURERS.map((measurer) => [measurer.id, measurer.measure(input)])),
  );
}

// ── the review protocol ─────────────────────────────────────────────────────

// What a reviewer's adapter and its ledger read of a stored payload.
function reviewerReads(
  contractId: string,
  adapter: ReviewerProtocolAdapter<unknown, unknown>,
  read: unknown,
): Json {
  const ledger = getStructuredContract(contractId).attestsObligations;
  return {
    contractId,
    side: adapter.side,
    read: true,
    findings: adapter.findingsOf(read),
    attestations: adapter.attestationsOf(read),
    questions: adapter.questionsOf(read),
    closedRows: adapter.closedRowsOf?.(read) ?? null,
    findingClaims: adapter.findingClaimsOf?.(read) ?? null,
    ledger:
      ledger === undefined
        ? null
        : { findings: ledger.findingsOf(read), verdict: ledger.verdictOf(read) },
  };
}

/**
 * Per record with a protocol contract: whether its stored schema reads the payload, and what its
 * adapter reads of it — a reviewer's findings, attestations, questions, closed rows and finding
 * claims, and the ledger's findings and verdict; a doer's decisions, claims and parts, and what
 * changed since the delivery before it of the same type and phase (members left out).
 */
export function doerReviewerProtocolOf(cr: CapturedCr): Json {
  const out: Json = {};
  const previous = new Map<string, unknown>();
  for (const record of cr.records) {
    const contractId = record.outputData?.['contractId'];
    if (typeof contractId !== 'string') continue;
    const lookup = protocolContractLookup(contractId);
    if (lookup === null) {
      out[record.name] = { contractId, protocol: null };
      continue;
    }
    const read = lookup.readPayload(record.outputData?.['payload']);
    const adapter = lookup.reviewProtocol;
    if (read === null) {
      out[record.name] = { contractId, side: adapter.side, read: false };
      continue;
    }
    if (adapter.side === 'reviewer') {
      out[record.name] = reviewerReads(contractId, adapter, read);
      continue;
    }
    const chain = `${record.activityType}\n${record.phaseId ?? ''}`;
    const before = isPanelMember(record) ? undefined : previous.get(chain);
    out[record.name] = {
      contractId,
      side: adapter.side,
      read: true,
      decisions: adapter.decisionsOf(read),
      claims: claimsOf(adapter, read),
      parts: adapter.partsOf?.(read) ?? null,
      whatChangedSinceBefore: before === undefined ? null : adapter.whatChanged(before, read),
    };
    if (!isPanelMember(record)) previous.set(chain, read);
  }
  return plain(out) as Json;
}

// ── the failed list and convergence ─────────────────────────────────────────

function verdictOf(record: CapturedRecord, byPerson = false): RoundVerdict {
  return {
    validator: record.activityType,
    recordId: record.id,
    outputData: record.outputData,
    ...(byPerson && { byPerson: true }),
  };
}

function isReviewer(record: CapturedRecord): boolean {
  return (
    /_l\d$/u.test(record.activityType) ||
    record.activityType === 'cr_reviewer' ||
    record.activityType === 'local_verification'
  );
}

function listed(entries: readonly FailedEntry[]): Json {
  return {
    entries,
    ids: failedEntryIds(entries),
    rendered: entries.length === 0 ? null : renderFailedList(entries),
  };
}

/**
 * Per review record, as if its round rejected: the round's failed list (an agent's stamp, a
 * verification's entry), the person's entries its structured verdict would give, and a
 * verification's own entry; and what the record handed to a doer (`inputData.failedList`) and
 * stamped on its revise (`reviseFailedList`) carry, as stored.
 */
export function doerReviewerFailedListsOf(cr: CapturedCr): Json {
  const out: Json = {};
  for (const record of cr.records) {
    if (isReviewer(record)) {
      out[record.name] = {
        round: listed(failedListOfRound([verdictOf(record)])),
        byPerson: listed(personFailedEntries(verdictOf(record, true))),
        ...(record.outputData?.['shape'] === 'system_result' && {
          verifier: verifierFailedEntry(verdictOf(record)),
        }),
      };
      continue;
    }
    const handed = record.inputData?.['failedList'];
    const stamped = record.outputData?.['reviseFailedList'];
    if (handed === undefined && stamped === undefined) continue;
    out[record.name] = {
      handed: Array.isArray(handed) ? listed(handed as FailedEntry[]) : null,
      reviseFailedList: Array.isArray(stamped) ? listed(stamped as FailedEntry[]) : null,
      fixes: fixesOfDelivery(record.outputData),
    };
  }
  return plain(out) as Json;
}

/** One real round of a gate, by the records' names: what the convergence rule reads of it. */
export interface ConvergenceRound {
  gate: string;
  round: number;
  // The rejected verdicts of the round before (what the revise was handed), none on round 1.
  handedBy: readonly string[];
  // The doer delivery this round judged (its `fixes`); null on round 1.
  revise: string | null;
  // This round's verdicts, and which of them rejected.
  verdicts: readonly string[];
  rejected: readonly string[];
}

/** `roundProgressOf` and `convergenceDecisionOf` over each round, and the question when it asks. */
export function doerReviewerConvergenceOf(
  cr: CapturedCr,
  rounds: readonly ConvergenceRound[],
  recordOf: (name: string) => CapturedRecord,
): Json {
  return plain(
    Object.fromEntries(
      rounds.map((round) => {
        const handed = failedListOfRound(round.handedBy.map((name) => verdictOf(recordOf(name))));
        const fixes =
          round.revise === null ? null : fixesOfDelivery(recordOf(round.revise).outputData);
        const raised = failedListOfRound(round.rejected.map((name) => verdictOf(recordOf(name))));
        const progress = roundProgressOf({
          round: round.round,
          handed,
          fixes,
          raised,
          verdicts: round.verdicts.map((name) => ({
            validator: recordOf(name).activityType,
            outputData: recordOf(name).outputData,
          })),
        });
        const decision = convergenceDecisionOf(progress);
        return [
          `${round.gate} round ${String(round.round)}`,
          {
            progress,
            decision,
            question:
              decision.kind === 'ask'
                ? renderConvergenceQuestion({
                    producer: cr.records.find((r) => r.name === round.revise)?.activityType ?? '',
                    progress,
                    decision,
                    fixes,
                    checkpoints: { unavailable: 'not part of the baseline' },
                  })
                : null,
          },
        ];
      }),
    ),
  ) as Json;
}

// ── the code reviews ────────────────────────────────────────────────────────

// A record's step folder as the committed tree holds it: its step id, its cycle, its `result.json`
// (the bare payload), committed at its completion.
function folderOf(record: CapturedRecord): StepFolder {
  const raw = record.inputData?.['stepKey'];
  const stepKey = typeof raw === 'string' ? raw : '';
  const match = /^(.*)\/cycle-(\d+)$/u.exec(stepKey);
  return {
    stepId: match?.[1] ?? stepKey,
    cycle: Number(match?.[2] ?? '1'),
    files: [
      {
        name: 'result.json',
        content: JSON.stringify(record.outputData?.['payload'] ?? null),
        committedAt: Date.parse(record.completedAt ?? record.createdAt),
      },
    ],
  };
}

// The gate history an activity is shown at the next cycle of a code gate, over its trail.
function historyFor(at: {
  gateStepId: string;
  cycle: number;
  trail: readonly StepFolder[];
  definition: DefinitionSnapshot | null;
  crNumber: number;
  activityType: string;
}): string | null {
  const position = gatePositionOf(
    `${at.gateStepId}--${at.activityType}/cycle-${String(at.cycle)}`,
    at.activityType,
    at.definition,
  );
  if (position === null) return null;
  return renderGateHistory({
    position,
    maxCycles: 5,
    trail: buildGateTrail(position, at.trail),
    crDocsDirRel: `_rogo/change-requests/CR-${String(at.crNumber)}`,
    reviewCommentsCarryNewest: at.activityType === 'developer',
    now: null,
  });
}

/**
 * Per code review record: its payload through the stored schema, the committed `result.json`'s
 * deliverable spec and the protocol's history lookup; and the gate history the next developer and
 * the next reviewer would be shown over the gate's captured trail (its developers and reviews).
 */
export function doerReviewerCodeReviewsOf(cr: CapturedCr): Json {
  const reviews = cr.records.filter((record) => record.activityType.startsWith('code_review_l'));
  const definition = cr.changeRequest.definitionSnapshot as DefinitionSnapshot | null;
  const out: Json = {};
  for (const review of reviews) {
    const payload = review.outputData?.['payload'];
    const stored = storedCodeReviewSchema.safeParse(payload);
    const validation = getDeliverableSpec(review.activityType).validate(JSON.stringify(payload));
    const lookup = protocolContractLookup('code_review@1')?.readPayload(payload) as
      | Json
      | null
      | undefined;
    const trail = cr.records
      .filter(
        (record) =>
          record.phaseId === review.phaseId &&
          (record.activityType === 'developer' || record.activityType === review.activityType) &&
          record.createdAt <= review.createdAt,
      )
      .map((record) => folderOf(record));
    const { stepId, cycle } = folderOf(review);
    const at = {
      gateStepId: stepId.slice(0, -`--${review.activityType}`.length),
      cycle: cycle + 1,
      trail,
      definition,
      crNumber: cr.crNumber,
    };
    out[review.name] = {
      storedSchema: stored.success
        ? {
            verdict: stored.data.verdict,
            findings: stored.data.findings.map((finding) => finding.id),
            summary: stored.data.summary,
          }
        : { refused: stored.error.issues.map((issue) => issue.path.join('.')) },
      deliverable: validation.ok
        ? {
            outcome: validation.result.outcome,
            verdict: validation.result.payload?.['verdict'] ?? null,
          }
        : { refused: true },
      lookupVerdict: lookup?.['verdict'] ?? null,
      historyForDeveloper: historyFor({ ...at, activityType: 'developer' }),
      historyForReviewer: historyFor({ ...at, activityType: review.activityType }),
    };
  }
  return plain(out) as Json;
}
