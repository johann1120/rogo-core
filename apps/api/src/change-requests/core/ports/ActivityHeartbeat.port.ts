// The "I am still alive" signal an agent sends while a long model run is in
// progress. The executor runs inside a Temporal activity with a heartbeat
// timeout (P7-D8); the agent has no business knowing that, so it beats
// through this port and the temporal adapter decides what a beat means.
// Outside an activity (the api process, tests) the registered impl no-ops.

export interface IActivityHeartbeat {
  beat(details?: unknown): void;
}

let _impl: IActivityHeartbeat | undefined;

export function registerActivityHeartbeat(impl: IActivityHeartbeat): void {
  _impl = impl;
}

export function getActivityHeartbeat(): IActivityHeartbeat {
  if (!_impl) {
    throw new Error('IActivityHeartbeat not wired. Call wireInfrastructurePorts() first.');
  }
  return _impl;
}

export function resetActivityHeartbeat(): void {
  _impl = undefined;
}
