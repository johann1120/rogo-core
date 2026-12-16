// Gate trails in memory: the step folders a spec states per change request, cut by round the way
// `readGateTrail` cuts them (this gate's folders and the step that opened it, through the round
// before the position's, or through it). `beforeRead` lets a spec make the read slow or fail.

import type { GatePosition } from '../../../gate-history/gate.js';
import type { StepFolder } from '../../../gate-history/trail.js';
import type { IGateTrails } from '../GateTrails.port.js';

export class FakeGateTrails implements IGateTrails {
  readonly folders = new Map<string, StepFolder[]>();
  readonly reads: { changeRequestId: string; gateStepId: string; through: number }[] = [];
  beforeRead: (() => Promise<void>) | null = null;

  async read(
    changeRequestId: string,
    position: GatePosition,
    withRoundInFlight: boolean,
  ): Promise<StepFolder[]> {
    await this.beforeRead?.();
    const through = withRoundInFlight ? position.cycle : position.cycle - 1;
    this.reads.push({ changeRequestId, gateStepId: position.gateStepId, through });
    return (this.folders.get(changeRequestId) ?? []).filter(
      (f) =>
        f.cycle <= through &&
        (f.stepId === position.openingStepId || f.stepId.startsWith(`${position.gateStepId}--`)),
    );
  }
}
