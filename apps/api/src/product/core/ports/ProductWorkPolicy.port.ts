export const WORK_POLICY_MODES = ['accept', 'start', 'release'] as const;
export type WorkPolicyMode = (typeof WORK_POLICY_MODES)[number];
export type WorkMode = 'manual' | 'auto';

export interface WorkPolicy {
  readonly customerId: string;
  readonly productId: string;
  readonly accept: WorkMode;
  readonly start: WorkMode;
  readonly release: WorkMode;
  readonly acceptSetBy: string | null;
  readonly startSetBy: string | null;
  readonly releaseSetBy: string | null;
  readonly acceptSetAt: Date | null;
  readonly startSetAt: Date | null;
  readonly releaseSetAt: Date | null;
  readonly version: number;
  readonly updatedAt: Date | null;
}

export interface WorkPolicyChange {
  readonly customerId: string;
  readonly productId: string;
  readonly version: number;
  readonly accept: WorkMode;
  readonly start: WorkMode;
  readonly release: WorkMode;
  readonly by: string;
  readonly at: Date;
}

export type WorkPolicyWrite =
  | { readonly outcome: 'written'; readonly policy: WorkPolicy }
  | { readonly outcome: 'stale'; readonly policy: WorkPolicy };

export interface ProductWorkPolicy {
  of(customerId: string, productId: string): Promise<WorkPolicy>;
  withAuto(mode: WorkPolicyMode): Promise<WorkPolicy[]>;
  set(change: WorkPolicyChange): Promise<WorkPolicyWrite>;
}

export function manualPolicy(customerId: string, productId: string): WorkPolicy {
  return {
    customerId,
    productId,
    accept: 'manual',
    start: 'manual',
    release: 'manual',
    acceptSetBy: null,
    startSetBy: null,
    releaseSetBy: null,
    acceptSetAt: null,
    startSetAt: null,
    releaseSetAt: null,
    version: 0,
    updatedAt: null,
  };
}

export function modeOf(policy: WorkPolicy, mode: WorkPolicyMode): WorkMode {
  switch (mode) {
    case 'accept': {
      return policy.accept;
    }
    case 'start': {
      return policy.start;
    }
    case 'release': {
      return policy.release;
    }
  }
}

export function setterOf(policy: WorkPolicy, mode: WorkPolicyMode): string | null {
  switch (mode) {
    case 'accept': {
      return policy.acceptSetBy;
    }
    case 'start': {
      return policy.startSetBy;
    }
    case 'release': {
      return policy.releaseSetBy;
    }
  }
}

export function setAtOf(policy: WorkPolicy, mode: WorkPolicyMode): Date | null {
  switch (mode) {
    case 'accept': {
      return policy.acceptSetAt;
    }
    case 'start': {
      return policy.startSetAt;
    }
    case 'release': {
      return policy.releaseSetAt;
    }
  }
}

export function changedPolicy(current: WorkPolicy, change: WorkPolicyChange): WorkPolicy {
  const next = { ...current, accept: change.accept, start: change.start, release: change.release };
  const kept = (mode: WorkPolicyMode) => modeOf(current, mode) === modeOf(next, mode);
  const setter = (mode: WorkPolicyMode) => (kept(mode) ? setterOf(current, mode) : change.by);
  const setAt = (mode: WorkPolicyMode) => (kept(mode) ? setAtOf(current, mode) : change.at);
  return {
    customerId: current.customerId,
    productId: current.productId,
    accept: change.accept,
    start: change.start,
    release: change.release,
    acceptSetBy: setter('accept'),
    startSetBy: setter('start'),
    releaseSetBy: setter('release'),
    acceptSetAt: setAt('accept'),
    startSetAt: setAt('start'),
    releaseSetAt: setAt('release'),
    version: current.version + 1,
    updatedAt: change.at,
  };
}
