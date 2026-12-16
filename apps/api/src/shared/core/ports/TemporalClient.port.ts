export interface ITemporalClient {
  ping(): Promise<{ ok: true; latencyMs: number }>;
}

let _impl: ITemporalClient | undefined;

export function registerTemporalClient(impl: ITemporalClient): void {
  _impl = impl;
}

export function getTemporalClient(): ITemporalClient {
  if (!_impl) {
    throw new Error(
      'TemporalClient not wired. Call wireInfrastructurePorts() before serving requests.',
    );
  }
  return _impl;
}

export function resetTemporalClient(): void {
  _impl = undefined;
}
