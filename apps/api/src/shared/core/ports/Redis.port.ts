export interface IRedis {
  ping(): Promise<{ ok: true; latencyMs: number }>;
}

let _impl: IRedis | undefined;

export function registerRedis(impl: IRedis): void {
  _impl = impl;
}

export function getRedis(): IRedis {
  if (!_impl) {
    throw new Error('Redis not wired. Call wireInfrastructurePorts() before serving requests.');
  }
  return _impl;
}

export function resetRedis(): void {
  _impl = undefined;
}
