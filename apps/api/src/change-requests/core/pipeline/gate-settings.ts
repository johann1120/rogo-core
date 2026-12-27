// Resolve code-defined gate limits before freezing the definition. The workflow and every
// reader receive the same concrete budgets; a later settings change cannot change a running CR.
import { type FrozenSettings, frozenValue } from '../../../platform/core/domain/settings/frozen.js';
import {
  DETAILED_DESIGN_REVIEW_EVIDENCE,
  FINAL_REVIEW_MAX_CYCLES,
  REVIEW_L1_MAX_CYCLES,
  REVIEW_MAX_CYCLES,
  VERIFICATION_MAX_FAILURES,
} from '../../../platform/core/domain/settings/review-limits.js';
import type { DoerFlowName, FlowGate, LevelSeats } from '../doer-flows/shared/flow.js';
import { FlowRefusedError } from '../doer-flows/shared/refused.js';
import { doerFlowOf } from '../doer-flows/shared/registry.js';
import { isGateCheck } from '../domain/gate-validator-role.js';
import type { GateCycleStepConfig, WorkflowDefinitionRow } from '../domain/workflow.js';
import { LEVELS } from '../levels/levels.js';

export interface FlowWiring {
  flowOf?: (levelId: string) => DoerFlowName | undefined;
  seatsOf?: (levelId: string) => readonly LevelSeats[] | undefined;
}

export function declaredFlowOf(levelId: string): DoerFlowName | undefined {
  return LEVELS.find((level) => level.id === levelId)?.flow;
}

export function flowGateOf(config: GateCycleStepConfig): FlowGate {
  return {
    producer: config.producerActivityType,
    reviewerGroups: (config.validatorsByLevel
      ? [config.validatorsByLevel[1], config.validatorsByLevel[2], config.validatorsByLevel[3]]
      : [config.validatorActivityTypes]
    ).map((group) => group.filter((type) => !isGateCheck(config, type))),
    retryProducer: config.retryProducer,
    onExhausted: config.onExhausted,
  };
}

export function l1MaxCyclesOf(config: Pick<GateCycleStepConfig, 'l1MaxCycles'>): number {
  return config.l1MaxCycles ?? REVIEW_L1_MAX_CYCLES.default;
}

export function withGateSettings(
  definition: WorkflowDefinitionRow,
  settings: FrozenSettings | null,
  wiring: FlowWiring = {},
): WorkflowDefinitionRow {
  return {
    ...definition,
    steps: definition.steps.map((step) => {
      if (step.kind !== 'gate_cycle') return step;
      const policy = step.config.cycleBudget;
      return {
        ...step,
        config: {
          ...step.config,
          ...flowSettings(step.config, settings, wiring),
          ...(policy !== undefined && {
            maxCycles: frozenValue(
              settings,
              policy === 'final_review' ? FINAL_REVIEW_MAX_CYCLES : REVIEW_MAX_CYCLES,
            ),
          }),
          l1MaxCycles: frozenValue(settings, REVIEW_L1_MAX_CYCLES),
          maxCheckFailures: frozenValue(settings, VERIFICATION_MAX_FAILURES),
        },
      };
    }),
  };
}

function personDoes(seats: readonly LevelSeats[] | undefined): boolean {
  const doers = (seats ?? []).flatMap((seat) => seat.designers).filter((agent) => agent !== null);
  return doers.length > 0 && doers.every((agent) => !agent.headless);
}

function flowSettings(
  config: GateCycleStepConfig,
  settings: FrozenSettings | null,
  wiring: FlowWiring,
): Pick<GateCycleStepConfig, 'doerFlow'> {
  const levelId = config.levelId;
  const name = levelId === undefined ? undefined : (wiring.flowOf ?? declaredFlowOf)(levelId);
  if (levelId === undefined || name === undefined || name === 'doer-reviewer') return {};
  const seats = wiring.seatsOf?.(levelId);
  const level = LEVELS.find((entry) => entry.id === levelId);
  if (level?.personDoerKeepsHandoff === true && personDoes(seats)) return {};
  const refusal = doerFlowOf({ name }).refusal(flowGateOf(config), seats);
  if (refusal !== null) throw new FlowRefusedError(config.producerActivityType, refusal);
  return {
    doerFlow: {
      name,
      ...(level?.reviewAndFix?.independentEvidence === true &&
        frozenValue(settings, DETAILED_DESIGN_REVIEW_EVIDENCE) && { evidence: true }),
    },
  };
}
