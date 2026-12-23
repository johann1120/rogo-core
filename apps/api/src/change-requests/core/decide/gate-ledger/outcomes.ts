// The ledger's outcome labels (_plans/jev/jev-pilots-implementation.md 5.3, source `outcome`):
// the gate's own verdict on the round an item was asked at, read where every reviewer's verdict
// is recorded whatever ran it — headless, a hosted session or a person's own editor — the gate's
// trail on the change request's branch (`IGateTrails`), each delivery read by its step's
// DeliverableSpec, the reader the reconciler uses:
//
//   - a round that passed — every reviewer approving under the gate's policy — labels each of
//     its rows `yes`;
//   - a rejection that repeats an item (the same key) labels that item's row `no`;
//   - any other rejection, a no-verdict, an override and a pass on exhaustion label nothing.
//
// When to look is read from the change request's events as the `rogo-decisions` consumer hands
// them in, never from a delivery: the workflow publishes them once a round's verdicts are all in,
// for every delivery mode alike.
//
//   cr.gate.cycle.iterated — round `data.cycle` of a gate was rejected (the gate named by the
//                            rejecting validators its `accumulated` lines carry);
//   cr.gate.max_cycles     — the gate's last round was rejected (named by `data.producer`);
//   cr.activity.started,
//   cr.phase.started       — the step after a gate started, so the gate is behind: its last round
//                            is read for a pass.
//
// A row that does not exist (a box with no route to the model writes none) is no label. Never
// throws.

import type { Logger } from 'pino';
import type { EventLogRow } from '../../../../shared/core/domain/event-log.js';
import { activityStepId, phaseStepId, stepKey } from '../../deliverables/layout.js';
import type { DefinitionSnapshot } from '../../domain/definition-snapshot.js';
import type { WorkflowEventType, WorkflowStepRow } from '../../domain/workflow.js';
import { readGateDefinition } from '../../gate-history/definition.js';
import { type GatePosition, gatePositionOf, validatorsOf } from '../../gate-history/gate.js';
import { buildGateTrail, type GateTrail } from '../../gate-history/trail.js';
import { buildDefaultDefinition } from '../../pipeline/CodeWorkflowDefinitionService.js';
import type { StepTableKind } from '../../pipeline/step-tables.js';
import { getPhaseService } from '../../ports/PhaseService.port.js';
import { labelDecision } from '../labels.js';
import { phasesStepIndex, stepIndexOfActivity } from '../park-triage/actions.js';
import { phaseOf } from '../park-triage/outcomes.js';
import { getGateTrails } from '../ports/GateTrails.port.js';

import { raisedIn, roundVerdict, trailFindings } from './items.js';
import { GATE_LEDGER_PURPOSE, ledgerPlanFromTrail, ledgerSubjects } from './ledger.js';
import { ADDRESSED } from './questions.js';

export const LEDGER_OUTCOME_EVENT_TYPES: readonly WorkflowEventType[] = [
  'cr.gate.cycle.iterated',
  'cr.gate.max_cycles',
  'cr.activity.started',
  'cr.phase.started',
];

type GateStep = Extract<WorkflowStepRow, { kind: 'gate_cycle' }>;

// The gate an event is about, the round to read and the verdict that labels it.
export interface LedgerOutcomeAt {
  readonly kind: StepTableKind;
  readonly phaseId: string | null;
  readonly gate: GateStep;
  // A round, or the gate's last reviewed round.
  readonly round: number | 'last';
  readonly verdict: 'approved' | 'rejected';
}

const ACCUMULATED_LINE = /^\[cycle \d+\]\[([^\]]+)\]/;

// The gates of a level that can go a second round: the only ones the ledger asks at.
function stepsAt(kind: StepTableKind, definition?: DefinitionSnapshot): WorkflowStepRow[] {
  if (definition === undefined) return buildDefaultDefinition(kind).steps;
  return kind === 'cr' ? definition.cr.steps : definition.phase.steps;
}

function cyclingGates(kind: StepTableKind, definition?: DefinitionSnapshot): GateStep[] {
  return stepsAt(kind, definition).filter(
    (s): s is GateStep => s.kind === 'gate_cycle' && s.config.maxCycles > 1,
  );
}

// The validators a `cr.gate.cycle.iterated` names: each rejecting one, and the ones that ran.
function validatorsNamed(data: Readonly<Record<string, unknown>>): Set<string> {
  const out = new Set<string>();
  const accumulated = data['accumulated'];
  if (Array.isArray(accumulated)) {
    for (const line of accumulated) {
      const named = typeof line === 'string' ? ACCUMULATED_LINE.exec(line)?.[1] : undefined;
      if (named !== undefined) out.add(named);
    }
  }
  const ran = data['validators'];
  if (Array.isArray(ran)) for (const v of ran) if (typeof v === 'string') out.add(v);
  return out;
}

// The cycling gate directly before a step, at one level.
function gateBefore(
  kind: StepTableKind,
  stepIndex: number | null,
  definition?: DefinitionSnapshot,
): GateStep | null {
  if (stepIndex === null) return null;
  const before = stepsAt(kind, definition)
    .filter((s) => s.stepIndex < stepIndex)
    .toSorted((a, b) => b.stepIndex - a.stepIndex)
    .at(0);
  return cyclingGates(kind, definition).find((g) => g.stepIndex === before?.stepIndex) ?? null;
}

type Level = Pick<LedgerOutcomeAt, 'kind' | 'phaseId'>;

// A round rejected: the gate whose validators the event names, or the level's only one. A
// retired validator (a design lens of an in-flight or past round) still names its gate:
// `validatorsOf` folds the gate's retired validators in.
function iteratedAt(
  level: Level,
  data: Readonly<Record<string, unknown>>,
  definition?: DefinitionSnapshot,
): LedgerOutcomeAt | null {
  const cycle = data['cycle'];
  if (typeof cycle !== 'number' || !Number.isInteger(cycle) || cycle < 1) return null;
  const named = validatorsNamed(data);
  const gates = cyclingGates(level.kind, definition);
  const gate =
    gates.find((g) => validatorsOf(g.config).some((v) => named.has(v))) ??
    (gates.length === 1 ? gates[0] : undefined);
  return gate === undefined ? null : { ...level, gate, round: cycle, verdict: 'rejected' };
}

// A gate out of cycles: the gate of its producer, its last round rejected.
function exhaustedAt(
  level: Level,
  data: Readonly<Record<string, unknown>>,
  definition?: DefinitionSnapshot,
): LedgerOutcomeAt | null {
  const gate = cyclingGates(level.kind, definition).find(
    (g) => g.config.producerActivityType === data['producer'],
  );
  return gate === undefined ? null : { ...level, gate, round: 'last', verdict: 'rejected' };
}

// The step after a gate started: the gate's last round is read for a pass.
function passedAt(
  level: Level,
  stepIndex: number | null,
  definition?: DefinitionSnapshot,
): LedgerOutcomeAt | null {
  const gate = gateBefore(level.kind, stepIndex, definition);
  return gate === null ? null : { ...level, gate, round: 'last', verdict: 'approved' };
}

// Where an event says to look, or null when it says nothing about a gate the ledger asks at.
export function ledgerOutcomeAt(
  event: EventLogRow,
  definition?: DefinitionSnapshot | null,
): LedgerOutcomeAt | null {
  if (definition === null) return null;
  const phaseId = phaseOf(event.changeRequestId, event);
  const level: Level = { kind: phaseId === null ? 'cr' : 'phase', phaseId };
  const data = event.eventData;
  switch (event.eventType) {
    case 'cr.gate.cycle.iterated': {
      return iteratedAt(level, data, definition);
    }
    case 'cr.gate.max_cycles': {
      return exhaustedAt(level, data, definition);
    }
    case 'cr.activity.started': {
      const activityType = data['activityType'];
      if (typeof activityType !== 'string') return null;
      const steps = stepsAt(level.kind, definition);
      return passedAt(level, stepIndexOfActivity(steps, activityType), definition);
    }
    case 'cr.phase.started': {
      const steps = stepsAt('cr', definition);
      return passedAt({ kind: 'cr', phaseId: null }, phasesStepIndex(steps), definition);
    }
    default: {
      return null;
    }
  }
}

// Read every existing round, including rounds a person granted beyond the initial allowance.
// This cursor is only a trail-read bound, never an execution allowance.
async function positionAt(
  at: LedgerOutcomeAt,
  definition: DefinitionSnapshot,
): Promise<GatePosition | null> {
  let gateStepId = at.gate.id;
  if (at.kind === 'phase') {
    if (at.phaseId === null) return null;
    const phase = await getPhaseService().findById(at.phaseId);
    if (phase === null) return null;
    gateStepId = phaseStepId(phase.phaseNumber, at.gate.id);
  }
  // The gate's first validator — its L1 reviewer, never a retired one: `validatorsOf` lists the
  // retired validators after their level's own.
  const validator = validatorsOf(at.gate.config).at(0);
  if (validator === undefined) return null;
  const position = gatePositionOf(
    stepKey(activityStepId(gateStepId, validator), 1),
    validator,
    definition,
  );
  return position === null ? null : { ...position, cycle: Number.MAX_SAFE_INTEGER };
}

function lastReviewedRound(trail: GateTrail): number | null {
  const reviewed = trail.rounds.filter((r) => r.reviewers.length > 0).map((r) => r.cycle);
  return reviewed.length === 0 ? null : Math.max(...reviewed);
}

export interface LedgerOutcomeSummary {
  readonly round: number;
  readonly verdict: 'approved' | 'rejected';
  // Labels written, and rows the label found none for (or kept a person's).
  readonly labelled: number;
  readonly unlabelled: number;
}

export interface GateLedgerOutcomesOptions {
  readonly logger: Logger;
}

function findingLabels(trail: GateTrail, round: number, repeated: ReadonlySet<string>) {
  const earlier = trail.rounds.filter((r) => r.cycle < round);
  const previous = new Map(trailFindings(earlier).map((row) => [row.id, row]));
  const history = trailFindings(trail.rounds.filter((r) => r.cycle <= round));
  const labels = new Map<string, boolean>();
  for (const row of history) {
    if (row.predecessor !== undefined && repeated.has(row.id)) labels.set(row.predecessor, false);
    const prior = previous.get(row.id);
    if (
      prior === undefined ||
      (prior.decisionRecordId === row.decisionRecordId &&
        prior.operator?.decision === row.operator?.decision)
    )
      continue;
    if (row.status === 'closed' || row.status === 'accepted_dispute') labels.set(row.id, true);
    if (row.status === 'not_closed' || row.status === 'require_fix') labels.set(row.id, false);
  }
  return labels;
}

export class GateLedgerOutcomes {
  constructor(private readonly options: GateLedgerOutcomesOptions) {}

  async observe(event: EventLogRow): Promise<LedgerOutcomeSummary | null> {
    if (!LEDGER_OUTCOME_EVENT_TYPES.includes(event.eventType)) return null;
    try {
      const definition = await readGateDefinition(event.changeRequestId);
      if (definition === null) return null;
      const at = ledgerOutcomeAt(event, definition);
      return at === null ? null : await this.label(event.changeRequestId, at, definition);
    } catch (error) {
      this.options.logger.warn(
        { changeRequestId: event.changeRequestId, eventType: event.eventType, err: error },
        'gate_ledger.outcome.failed',
      );
      return null;
    }
  }

  private async label(
    changeRequestId: string,
    at: LedgerOutcomeAt,
    definition: DefinitionSnapshot,
  ): Promise<LedgerOutcomeSummary | null> {
    const readPosition = await positionAt(at, definition);
    if (readPosition === null) return null;
    const folders = await getGateTrails().read(changeRequestId, readPosition, false);
    const lastCycle = folders.reduce((last, folder) => Math.max(last, folder.cycle), 0);
    const position = { ...readPosition, cycle: lastCycle + 1 };
    const trail = buildGateTrail(position, folders);
    const round = at.round === 'last' ? lastReviewedRound(trail) : at.round;
    const record = trail.rounds.find((r) => r.cycle === round);
    if (round === null || record === undefined) return null;
    const plan = ledgerPlanFromTrail(position, trail, round);
    if (plan === null) return null;
    // The trail is the record: an event whose round reads otherwise there labels nothing.
    if (roundVerdict(record, plan.gate.policy) !== at.verdict) return null;

    const repeated = new Set(raisedIn(record).map((r) => r.key));
    const findings = findingLabels(trail, round, repeated);
    const labels = ledgerSubjects({ changeRequestId, phaseId: at.phaseId }, plan).flatMap(
      ({ item, subject }) => {
        if (item.originId !== undefined) {
          const addressed = findings.get(item.originId);
          return addressed === undefined
            ? []
            : [
                {
                  subject,
                  addressed,
                  reason: addressed ? 'outcome:finding-settled' : 'outcome:finding-open',
                },
              ];
        }
        const addressed = at.verdict === 'approved';
        return addressed || repeated.has(item.key)
          ? [
              {
                subject,
                addressed,
                reason: addressed ? 'outcome:gate-passed' : 'outcome:item-repeated',
              },
            ]
          : [];
      },
    );
    let labelled = 0;
    for (const { subject, addressed, reason } of labels) {
      const written = await labelDecision(
        { purpose: GATE_LEDGER_PURPOSE, subject },
        ADDRESSED,
        addressed,
        'outcome',
        reason,
      );
      if (written.written) labelled += 1;
    }
    const summary = {
      round,
      verdict: at.verdict,
      labelled,
      unlabelled: labels.length - labelled,
    };
    this.options.logger.debug({ changeRequestId, ...summary }, 'gate_ledger.outcome.labelled');
    return summary;
  }
}
