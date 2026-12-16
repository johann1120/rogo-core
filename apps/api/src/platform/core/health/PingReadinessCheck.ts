import { errorMessage } from '@rogo/api-schemas/primitives';
import type { ReadinessOutcome } from '../domain/system-status.js';
import type { IReadinessCheck } from '../ports/ReadinessCheck.port.js';

// "Is this service answering?" — the shape `core/health/checks.ts` used to
// hard-code for db, redis and temporal, now one registered check per service.
//
// It holds no service: the composition root binds it to a port getter
// (`() => getDb().ping()`), so `core` still knows nothing about an adapter.
//
// NON-BLOCKING by default, and that is the point: the probe budget is one
// second, and a system that refuses new work because Redis took 1100 ms is
// worse than the failure it guards. Promote one to blocking only with a reason
// written into `_plans/system-processing-status.md`.
const PROBE_TIMEOUT_MS = 1000;

export class PingReadinessCheck implements IReadinessCheck {
  readonly blocking = false;

  constructor(
    readonly id: string,
    readonly title: string,
    private readonly ping: () => Promise<{ ok: true; latencyMs: number }>,
  ) {}

  async run(): Promise<ReadinessOutcome> {
    let timer: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        this.ping(),
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(() => {
            reject(new Error(`timeout after ${String(PROBE_TIMEOUT_MS)}ms`));
          }, PROBE_TIMEOUT_MS);
        }),
      ]);
      return { passed: true };
    } catch (error) {
      return {
        passed: false,
        detail: errorMessage(error, 'unknown error'),
      };
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
}
