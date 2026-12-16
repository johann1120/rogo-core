// What `FakeRealtimeBroadcaster` collects — `api-test-kit`.

// Phase 6 — collected by FakeRealtimeBroadcaster.
export interface BroadcastedEvent {
  crId: string;
  name: string;
  payload: unknown;
}

// Phase 10 — user-keyed pushes (notifications) recorded by FakeRealtimeBroadcaster.
export interface UserBroadcastedEvent {
  userId: string;
  name: string;
  payload: unknown;
}

// The Dashboard's room, `in-flight:{customerId}` (stage 3, chunk 6c).
export interface CustomerBroadcastedEvent {
  customerId: string;
  name: string;
  payload: unknown;
}
