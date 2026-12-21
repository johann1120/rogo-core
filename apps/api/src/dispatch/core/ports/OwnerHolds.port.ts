export interface OwnerHold {
  readonly workItemId: string;
  readonly requestId: string;
  readonly heldBy: string;
  readonly heldAt: string;
}

export interface OwnerHolds {
  heldOf(customerId: string, workItemIds: readonly string[]): Promise<Map<string, OwnerHold>>;
}

const NO_HOLDS: OwnerHolds = { heldOf: () => Promise.resolve(new Map()) };

let implementation: OwnerHolds | undefined;
export function registerOwnerHolds(port: OwnerHolds): void {
  implementation = port;
}
export function getOwnerHolds(): OwnerHolds {
  return implementation ?? NO_HOLDS;
}
export function resetOwnerHolds(): void {
  implementation = undefined;
}
