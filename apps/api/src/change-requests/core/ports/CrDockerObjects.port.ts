// The Docker objects a change request left behind, found and removed by their
// `rogo.*` labels (box-disk-maintenance 5.8). Every object a preview creates
// carries `rogo.stack`, `rogo.repo-id`, `rogo.cr-id` and `rogo.cr`; the
// leftover reaper (core/cleanup/leftover-reaper.ts) lists what carries this
// stack's label and removes what belongs to an eligible CR of this stack's
// database. Nothing here matches by name: a preview name
// (`rogo-preview-<slug>-<n>`) carries no stack and repeats across stacks.
//
// The concrete adapter is `infrastructure/docker/DockerCliCrObjects.ts` (the
// docker CLI, over the worker's socket); the fake is
// `__fakes__/FakeCrDockerObjects.ts`. Both meet
// test/port-contracts/CrDockerObjects.contract.ts.

// Removal order matters: a container holds its volumes, networks and image.
export const CR_DOCKER_KINDS = ['container', 'volume', 'network', 'image'] as const;
export type CrDockerKind = (typeof CR_DOCKER_KINDS)[number];

// The labels Rogo writes on what a CR creates.
export const ROGO_STACK_LABEL = 'rogo.stack';
export const ROGO_CR_ID_LABEL = 'rogo.cr-id';
export const ROGO_REPO_ID_LABEL = 'rogo.repo-id';
export const ROGO_CR_LABEL = 'rogo.cr';

export interface CrDockerObject {
  readonly kind: CrDockerKind;
  // What `remove` addresses: a container's, image's or network's full id; a
  // volume's name (volumes have no other id).
  readonly id: string;
  // For people and logs: a container's or network's name, an image's first
  // tag (or its id when untagged), a volume's name.
  readonly name: string;
  // Every label it carries, not only the ones it was listed by.
  readonly labels: Readonly<Record<string, string>>;
  // When Docker says it was created; null when Docker gives no time.
  readonly createdAt: Date | null;
}

// The stack and CR an object's labels name (undefined where a label is absent).
export function labelledOwner(object: Pick<CrDockerObject, 'labels'>): {
  stack: string | undefined;
  crId: string | undefined;
} {
  return { stack: object.labels['rogo.stack'], crId: object.labels['rogo.cr-id'] };
}

export interface CrDockerObjects {
  // Whether a Docker daemon answers. False (no socket, a daemon that is down):
  // nothing can be listed or removed, and a caller skips its pass.
  available(): Promise<boolean>;
  // Every object of `kind` carrying each of `labels` with exactly that value.
  // Throws when Docker cannot be asked.
  list(kind: CrDockerKind, labels: Readonly<Record<string, string>>): Promise<CrDockerObject[]>;
  // Removes one object. Idempotent: an object already gone is success. Throws
  // when Docker refuses (a volume still in use, an image a container holds).
  // A container goes with its anonymous volumes; an image by each of its tags,
  // never forced, so an image something else still uses stays.
  remove(object: Pick<CrDockerObject, 'kind' | 'id' | 'name'>): Promise<void>;
}

let _impl: CrDockerObjects | undefined;

export function registerCrDockerObjects(impl: CrDockerObjects): void {
  _impl = impl;
}

export function getCrDockerObjects(): CrDockerObjects {
  if (!_impl) {
    throw new Error('CrDockerObjects not wired. Call wireLeftoverReaper() first.');
  }
  return _impl;
}

export function resetCrDockerObjects(): void {
  _impl = undefined;
}
