export interface IDb {
  ping(): Promise<{ ok: true; latencyMs: number }>;
}

let _impl: IDb | undefined;

export function registerDb(impl: IDb): void {
  _impl = impl;
}

export function getDb(): IDb {
  if (!_impl) {
    throw new Error('Db not wired. Call wireInfrastructurePorts() before serving requests.');
  }
  return _impl;
}

export function resetDb(): void {
  _impl = undefined;
}
