import {
  changedPolicy,
  manualPolicy,
  modeOf,
  type ProductWorkPolicy,
  type WorkPolicy,
  type WorkPolicyChange,
  type WorkPolicyMode,
  type WorkPolicyWrite,
} from '../ProductWorkPolicy.port.js';

const keyOf = (customerId: string, productId: string) => `${customerId}:${productId}`;

export class FakeProductWorkPolicy implements ProductWorkPolicy {
  private readonly rows = new Map<string, WorkPolicy>();

  of(customerId: string, productId: string): Promise<WorkPolicy> {
    const row = this.rows.get(keyOf(customerId, productId));
    return Promise.resolve(
      row === undefined ? manualPolicy(customerId, productId) : structuredClone(row),
    );
  }

  withAuto(mode: WorkPolicyMode): Promise<WorkPolicy[]> {
    return Promise.resolve(
      [...this.rows.values()]
        .filter((row) => modeOf(row, mode) === 'auto')
        .toSorted((a, b) => a.productId.localeCompare(b.productId))
        .map((row) => structuredClone(row)),
    );
  }

  async set(change: WorkPolicyChange): Promise<WorkPolicyWrite> {
    const current = await this.of(change.customerId, change.productId);
    if (current.version !== change.version) return { outcome: 'stale', policy: current };
    const next = changedPolicy(current, change);
    this.rows.set(keyOf(change.customerId, change.productId), structuredClone(next));
    return { outcome: 'written', policy: next };
  }
}
