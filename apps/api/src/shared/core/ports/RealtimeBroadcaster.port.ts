// Thin abstraction in front of Socket.io. The fan-out consumer depends on
// this interface, never on `socket.io` (P6-D13). Adapter swaps (SSE, native
// WS) reduce to writing a new implementation.

export interface IRealtimeBroadcaster {
  broadcastToCr(crId: string, name: string, payload: unknown): void;
  // Phase 10 — notifications are user-keyed, not CR-keyed: deliver to the
  // `user:{userId}` room a socket auto-joins on connect (P10-D11).
  broadcastToUser(userId: string, name: string, payload: unknown): void;
  // The Dashboard's room, `in-flight:{customerId}` (stage 3, chunk 6c): what
  // changed for one customer.
  broadcastToCustomer(customerId: string, name: string, payload: unknown): void;
  roomMemberCount(crId: string): number;
}

let _impl: IRealtimeBroadcaster | undefined;

export function registerRealtimeBroadcaster(impl: IRealtimeBroadcaster): void {
  _impl = impl;
}

export function getRealtimeBroadcaster(): IRealtimeBroadcaster {
  if (!_impl) {
    throw new Error('IRealtimeBroadcaster not wired. Call wireInfrastructurePorts() first.');
  }
  return _impl;
}

export function resetRealtimeBroadcaster(): void {
  _impl = undefined;
}
