import type { ExecuteActivityInput } from '../../src/change-requests/core/domain/inputs.js';
import type { WorkflowStepRow } from '../../src/change-requests/core/domain/workflow.js';
import { buildDefaultDefinition } from '../../src/change-requests/core/pipeline/CodeWorkflowDefinitionService.js';
import { flowWiringFor } from '../../src/change-requests/core/pipeline/flow-wiring.js';
import { withGateSettings } from '../../src/change-requests/core/pipeline/gate-settings.js';
import type { ExecuteActivityOptions } from '../../src/change-requests/core/ports/ActivityExecutor.port.js';
import type { ExecuteActivityFnResult } from '../../src/change-requests/infrastructure/temporal/activities/index.js';
import { emptyGateCursorSlot } from '../../src/change-requests/infrastructure/temporal/workflows/gate-cursor.js';
import type {
  HumanStepResolver,
  PatchCheck,
} from '../../src/change-requests/infrastructure/temporal/workflows/shared-steps.js';
import { TEST_IDS } from '../integration/_setup.js';
import { DEVELOPER, type DeveloperFlowWorld } from './developer-flow-world.js';
import { runGateWithAccounting } from './gate-accounting.js';

export const CHECK = 'local_verification';
export const CHECK_OUTPUT = 'src/fixed-by-reviewer.ts: the related route is untested';

type GateStep = Extract<WorkflowStepRow, { kind: 'gate_cycle' }>;

export interface GateRunOptions {
  readonly checks?: readonly boolean[];
  readonly maxCycles?: number;
  readonly human?: Partial<HumanStepResolver>;
  readonly around?: (
    input: ExecuteActivityInput,
    execute: Execute,
  ) => Promise<ExecuteActivityFnResult>;
}

type Execute = (
  input: ExecuteActivityInput,
  options?: ExecuteActivityOptions,
) => Promise<ExecuteActivityFnResult>;

export interface GateCall {
  readonly input: ExecuteActivityInput;
  readonly recordId: string;
}

const PATCHED: PatchCheck = () => true;

function checked(passes: boolean, nth: number): ExecuteActivityFnResult {
  return {
    activityRecordId: `check-${String(nth)}`,
    result: {
      status: 'success',
      artifacts: [],
      outputData: {
        shape: 'system_result',
        summary: passes ? 'verification passed' : 'verification failed',
        decision: passes ? 'approved' : 'rejected',
        ...(!passes && { comments: CHECK_OUTPUT }),
      },
    },
  };
}

export class DeveloperGate {
  readonly calls: GateCall[] = [];
  delivered: string;
  private readonly state;

  constructor(
    private readonly world: DeveloperFlowWorld,
    delivered: string,
  ) {
    this.delivered = delivered;
    this.state = {
      correlationId: 'corr_developer_gate',
      changeRequestId: world.crId,
      currentPhaseId: world.phase,
      cyclesUsedByStep: new Map<number, number>(),
      convergence: {
        patched: () => true,
        checkpoints: () => Promise.resolve({ text: '' }),
      },
      stepResults: new Map([
        [
          0,
          {
            status: 'success' as const,
            outputData: { assuranceLevel: 1, assuranceLevelPinned: true },
            activityRecordIds: [],
          },
        ],
      ]),
      gateCursor: emptyGateCursorSlot(),
    };
  }

  async step(maxCycles?: number): Promise<GateStep> {
    const phase = buildDefaultDefinition('phase');
    const wiring = await flowWiringFor([phase], {
      repositoryId: TEST_IDS.repositoryId,
      changeRequestId: this.world.crId,
    });
    const step = withGateSettings(phase, null, wiring).steps.find(
      (row) => row.kind === 'gate_cycle' && row.config.producerActivityType === DEVELOPER,
    );
    if (step?.kind !== 'gate_cycle') throw new Error('no developer gate');
    return maxCycles === undefined ? step : { ...step, config: { ...step.config, maxCycles } };
  }

  private check(input: ExecuteActivityInput, checks: readonly boolean[]): ExecuteActivityFnResult {
    const nth = this.calls.filter((call) => call.input.activityType === CHECK).length;
    const answer = checked(checks.at(nth) ?? true, nth + 1);
    this.calls.push({ input: structuredClone(input), recordId: answer.activityRecordId });
    return answer;
  }

  private readonly execute: Execute = async (input, options) => {
    const ran = await this.world.execute(input, options);
    this.calls.push({ input: structuredClone(input), recordId: ran.activityRecordId });
    if (input.activityType === DEVELOPER && ran.result.status === 'success')
      this.delivered = ran.activityRecordId;
    return { activityRecordId: ran.activityRecordId, result: ran.result };
  };

  private dispatch(
    input: ExecuteActivityInput,
    { checks = [], around = (next, execute) => execute(next) }: GateRunOptions,
  ): Promise<ExecuteActivityFnResult> {
    if (input.activityType === CHECK) return Promise.resolve(this.check(input, checks));
    return around(
      input.activityType === DEVELOPER
        ? input
        : { ...input, reviewed: { level: DEVELOPER, recordId: this.delivered } },
      this.execute,
    );
  }

  async run(options: GateRunOptions = {}) {
    const step = await this.step(options.maxCycles);
    return runGateWithAccounting(
      this.state,
      step,
      (input) => this.dispatch(input, options),
      () => Promise.resolve(),
      {
        awaitVerdict: () => Promise.reject(new Error('unexpected human wait')),
        clearVerdicts: () => {
          /* no person reviews in this gate */
        },
        ...options.human,
      },
      PATCHED,
    );
  }

  trace(): string[] {
    const { activityRecords } = this.world.harness.store;
    return this.calls.map(({ input, recordId }) => {
      if (input.activityType === CHECK) return `check @${String(input.cycle)}`;
      const agentId = activityRecords.get(recordId)?.agentId ?? 'nobody';
      const role = input.flowTurn?.role ?? 'handoff';
      return `${input.activityType} ${role} @${String(input.cycle)} by ${this.world.nameOf(agentId)}`;
    });
  }
}
