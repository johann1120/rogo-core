// Where a run sits in a gate cycle, read back from the step key it runs under
// (_plans/gate-cycle-history.md, Phase 1). Pure: the key and the code-owned
// step tables are the whole input.
//
// The gate is found by its STEP ID, not guessed from the activity type: a
// validator type can sit in more than one gate (the concern reviewers), and
// the step key already names the gate exactly — `<gateStepId>--<type>/cycle-<n>`
// (`core/deliverables/layout.ts`).

import {
  type CrGateBudgetSummary,
  type CrGateValidatorRole,
  crGateBudgetSummarySchema,
} from '@rogo/api-schemas';
import {
  activityStepId,
  parseMemberStepId,
  parsePhaseStepId,
  parseStepKey,
  phaseStepId,
} from '../deliverables/layout.js';
import type { DefinitionSnapshot } from '../domain/definition-snapshot.js';
import { validatorRoleOf } from '../domain/gate-validator-role.js';
import type { GateCycleStepConfig, WorkflowStepRow } from '../domain/workflow.js';
import { buildDefaultDefinition } from '../pipeline/CodeWorkflowDefinitionService.js';
import { l1MaxCyclesOf } from '../pipeline/gate-settings.js';
import { retiredGateValidators, type StepTableKind } from '../pipeline/step-tables.js';

// The retired L3 killer stage's activity type. It ran inside the gate, under
// the gate's step id, after the reviewers of a round, until the old review
// flow was removed (obligation-list-review-and-scoped-revision 5.5). No gate
// runs it now; a past CR's refutation records are still read by it.
export const REFUTER_ACTIVITY_TYPE = 'refutation';

export type GateRole = 'producer' | 'reviewer';

export interface GatePosition {
  // The run's own role in the gate.
  role: GateRole;
  activityType: string;
  // The round in flight (1-based), as the step key records it.
  cycle: number;
  // The gate's step id as the folders carry it — phase-prefixed at the phase
  // gate (`phase-1--default-phase-2`).
  gateStepId: string;
  stepIndex: number;
  approvalPolicy: GateCycleStepConfig['approvalPolicy'];
  producer: string;
  // Every validator the gate can run, at ANY level — escalation re-resolves
  // the set every cycle, so a later round may run a different one. Includes
  // the validators the gate has retired, whose past rounds still read here.
  validators: readonly string[];
  validatorRoles?: Readonly<Record<string, CrGateValidatorRole>>;
  // The step id (activity-suffixed, as its folder is named) of the producer's
  // delivery that OPENED the gate: the `activity` step directly before it.
  // Null when the table has no such step.
  openingStepId: string | null;
  maxCycles: number;
  l1MaxCycles?: number;
  // Whether the L1 discount can shorten the budget (`maxCycles` is then only
  // known once the level is).
  discountable: boolean;
  label: string | null;
}

// The position of a run, or null when it is not a producer or validator of a
// gate that can cycle. A merge gate (`max_cycles: 1`) never has an earlier
// round, and the refuter is not given the history. A panel member's step id
// (`…--<type>~m1`) is read without its suffix: a member sits where a single
// reviewer of its type sits, so it gets the same history
// (_plans/review-panels.md, 3.9).
export function gatePositionOf(
  stepKey: string,
  activityType: string,
  definition?: DefinitionSnapshot | null,
): GatePosition | null {
  // Undefined is a standalone pure caller's code definition; null is an unavailable CR
  // authority and must never fall back to the definition a new CR would run.
  if (definition === null) return null;
  const key = parseStepKey(stepKey);
  if (key === null) return null;
  const stepId = parseMemberStepId(key.stepId)?.stepId ?? key.stepId;
  const suffix = `--${activityType}`;
  if (!stepId.endsWith(suffix)) return null;
  const gateStepId = stepId.slice(0, -suffix.length);
  const phase = parsePhaseStepId(gateStepId);
  const bareId = phase === null ? gateStepId : phase.stepId;
  const kind: StepTableKind = phase === null ? 'cr' : 'phase';

  const recorded = kind === 'cr' ? definition?.cr : definition?.phase;
  const steps = (definition === undefined ? buildDefaultDefinition(kind) : recorded)?.steps;
  if (steps === undefined) return null;
  const gate = steps.find((s) => s.id === bareId);
  if (gate?.kind !== 'gate_cycle') return null;
  const cfg = gate.config;
  const validators = validatorsOf(cfg);
  const role = roleIn(activityType, cfg.producerActivityType, validators);
  if (role === null) return null;

  const opening = openingStepOf(steps, gate.stepIndex, cfg.producerActivityType);
  return {
    role,
    activityType,
    cycle: key.cycle,
    gateStepId,
    stepIndex: gate.stepIndex,
    approvalPolicy: cfg.approvalPolicy,
    producer: cfg.producerActivityType,
    validators,
    validatorRoles: Object.fromEntries(
      validators.map((type) => [type, validatorRoleOf(cfg, type)]),
    ),
    openingStepId:
      opening === null
        ? null
        : activityStepId(inPhase(opening, phase?.phaseNumber ?? null), cfg.producerActivityType),
    maxCycles: cfg.maxCycles,
    l1MaxCycles: l1MaxCyclesOf(cfg),
    discountable: cfg.discountable === true,
    label: cfg.label ?? null,
  };
}

// Every producer and validator of a gate that can cycle — the activity types
// the gate history is registered for (`infrastructure/wiring.ts`).
export function gateActivityTypes(): string[] {
  const out = new Set<string>();
  for (const kind of ['cr', 'phase'] as const) {
    for (const step of buildDefaultDefinition(kind).steps) {
      if (step.kind !== 'gate_cycle') continue;
      out.add(step.config.producerActivityType);
      for (const v of validatorsOf(step.config)) out.add(v);
    }
  }
  return [...out].toSorted((a, b) => a.localeCompare(b));
}

// Captured dispatch parameters are the authority for this attempt's budget, including grants.
// Missing historical evidence stays unknown instead of borrowing today's settings.
export function maxCyclesFor(
  position: GatePosition,
  stepParameters: Readonly<Record<string, unknown>>,
): number | null {
  return gateBudgetFor(position, stepParameters)?.roundAllowance ?? null;
}

export function gateBudgetFor(
  position: Pick<GatePosition, 'cycle'>,
  stepParameters: Readonly<Record<string, unknown>>,
): CrGateBudgetSummary | null {
  const parsed = crGateBudgetSummarySchema.safeParse(stepParameters['gateBudget']);
  return parsed.success && parsed.data.physicalCycle === position.cycle ? parsed.data : null;
}

// A phase gate's step ids carry the phase in front (`phaseStepId`).
function inPhase(stepId: string, phaseNumber: number | null): string {
  return phaseNumber === null ? stepId : phaseStepId(phaseNumber, stepId);
}

function roleIn(
  activityType: string,
  producer: string,
  validators: readonly string[],
): GateRole | null {
  if (activityType === producer) return 'producer';
  return validators.includes(activityType) ? 'reviewer' : null;
}

// Every validator a gate config can run, at any level, in its order — and
// every validator it ran once and has retired (`retiredGateValidators`), each
// after its level's own, so a past or in-flight round of a retired reviewer
// keeps its gate position, its role and its place in the trail.
export function validatorsOf(cfg: GateCycleStepConfig): string[] {
  const out: string[] = [];
  const add = (types: readonly string[]): void => {
    for (const t of types) if (!out.includes(t)) out.push(t);
  };
  const byLevel = cfg.validatorsByLevel;
  const retired = (level: 1 | 2 | 3): readonly string[] => retiredGateValidators(cfg, level);
  if (byLevel !== undefined) {
    add(byLevel[1]);
    add(retired(1));
    add(byLevel[2]);
    add(retired(2));
    add(byLevel[3]);
    add(retired(3));
  }
  add(cfg.validatorActivityTypes);
  for (const level of [1, 2, 3] as const) add(retired(level));
  return out;
}

function openingStepOf(
  steps: readonly WorkflowStepRow[],
  gateIndex: number,
  producer: string,
): string | null {
  const before = steps.find((s) => s.stepIndex === gateIndex - 1);
  return before?.kind === 'activity' && before.activityType === producer ? before.id : null;
}
