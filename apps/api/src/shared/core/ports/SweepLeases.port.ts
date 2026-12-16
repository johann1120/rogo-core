// Single-holder sweep coordination only. Session/slot leases keep their own domain contracts.
export interface ISweepLeases {
  // A fixed TTL per acquisition; the same holder may re-enter. False leaves existing claims
  // unchanged, including the legacy claim during the expand/contract transition.
  acquire(key: string, holder: string, ttlMs: number): Promise<boolean>;
  release(key: string, holder: string): Promise<void>;
}
