import type { Connection } from '@temporalio/client';

import type { ITemporalClient } from '../../core/ports/TemporalClient.port.js';

const WORKFLOW_SERVICE = 'temporal.api.workflowservice.v1.WorkflowService';

export class TemporalClientAdapter implements ITemporalClient {
  constructor(private readonly conn: Connection) {}

  async ping(): Promise<{ ok: true; latencyMs: number }> {
    const start = Date.now();
    // `ensureConnected()` is memoized after first success — not suitable as
    // a live probe. Use the gRPC health service for active liveness.
    await this.conn.healthService.check({ service: WORKFLOW_SERVICE });
    return { ok: true, latencyMs: Date.now() - start };
  }
}
