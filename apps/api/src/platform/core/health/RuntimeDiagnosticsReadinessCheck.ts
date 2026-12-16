import type { ReadinessOutcome } from '../domain/system-status.js';
import type { IReadinessCheck } from '../ports/ReadinessCheck.port.js';
import type { DatabaseSample } from '../runtime-diagnostics/DatabaseDiagnostics.js';
import {
  IDLE_TRANSACTION_WARNING_MS,
  RUNTIME_STALL_THRESHOLD_MS,
} from '../runtime-diagnostics/defaults.js';
import type { RuntimeSample } from '../runtime-diagnostics/RuntimeDiagnostics.js';
import type { DiagnosticSnapshot } from '../runtime-diagnostics/snapshots.js';

export class RuntimeDiagnosticsReadinessCheck implements IReadinessCheck {
  readonly blocking = false;
  constructor(
    readonly id: 'runtime.node' | 'runtime.transactions',
    readonly title: string,
    private readonly read: () => DiagnosticSnapshot<RuntimeSample | DatabaseSample>,
  ) {}
  run(): Promise<ReadinessOutcome> {
    return Promise.resolve(this.outcome());
  }
  private outcome(): ReadinessOutcome {
    const snapshot = this.read();
    if (snapshot.status !== 'fresh')
      return { passed: false, detail: `Observation is ${snapshot.status}.` };
    const value = snapshot.value;
    if (value !== null && 'node' in value) {
      const lag = value.node.eventLoopMaxMs;
      return {
        passed: lag < RUNTIME_STALL_THRESHOLD_MS,
        detail: `Last sample: maximum event-loop delay ${String(Math.round(lag))} ms.`,
      };
    }
    if (value !== null && 'transactions' in value) {
      const age = value.transactions.oldestIdleMs;
      return {
        passed: age < IDLE_TRANSACTION_WARNING_MS,
        detail: `Last sample: ${String(value.transactions.idleCount)} idle transactions; oldest ${String(Math.round(age))} ms.`,
      };
    }
    return { passed: false, detail: 'Observation is missing.' };
  }
}
