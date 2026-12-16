import type { Redis } from 'ioredis';

import type { IRedis } from '../../../core/ports/Redis.port.js';

export class IoRedisAdapter implements IRedis {
  constructor(private readonly client: Redis) {}

  async ping(): Promise<{ ok: true; latencyMs: number }> {
    const start = Date.now();
    await this.client.ping();
    return { ok: true, latencyMs: Date.now() - start };
  }
}
