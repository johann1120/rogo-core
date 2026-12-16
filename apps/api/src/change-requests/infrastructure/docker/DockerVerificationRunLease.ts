// A Docker container name is the daemon-wide compare-and-set for one port block.
// The claim is never started. Owned resources are removed by inspected labels,
// and the claim goes last: failed cleanup cannot make occupied ports reusable.
//
// Who owns a claim is the CR store's (_plans/one-cr-store.md 7.2): the run's lease in
// `change_requests.cr_leases` (kind `verification`) names its change request and attempt. It is
// recorded before any claim is made, marked held with the claim, and removed after the claim is
// gone. The labels still find the objects — the reconcile lists claims by them, the leftover reaper
// skips them — and must agree with the store's owner before anything is removed. A claim the store
// has no lease of was made before 7.2: its labels are the only owner there is (said once per pass).
// A lease with no claim (a worker that died between recording and claiming) is removed once its
// attempt is proved inactive.
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';
import { errorMessage, isRecord } from '@rogo/api-schemas/primitives';
import { getLogger } from '../../../logger.js';
import { observeProcessPromise } from '../../../platform/core/ports/RuntimeOperations.port.js';
import { withRunContext } from '../../../run-context.js';
import type { ICrVerificationLeases } from '../../core/ports/CrStore.port.js';
import type {
  IVerificationRunLease,
  VerificationRunLease,
  VerificationRunOwner,
} from '../../core/ports/VerificationRunLease.port.js';

const execFileAsync = promisify(execFile);
export const VERIFICATION_PORT_BASE = 28_000;
export const VERIFICATION_PORT_BLOCK_SIZE = 32;
export const VERIFICATION_PORT_BLOCKS = 64;
const DEADLINE_MS = 60_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SAFE_ID = /^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,255}$/;
const CONFLICT = /name.*already in use|already.*name|Conflict.*container name/i;
const GONE = /no such (container|network|volume|image|object)|not found/i;
const CLAIM = 'rogo.verify-lease';
const PORT = 'rogo.verify-port-base';
const RUN = 'rogo.verify-run';
const ATTEMPT = 'rogo.activity-record-id';
const PROJECT = 'rogo.verify-project';
type Kind = 'container' | 'network' | 'volume' | 'image';
const RESOURCE_KINDS: readonly Kind[] = ['container', 'network', 'volume', 'image'];
type Labels = Readonly<Record<string, string>>;
interface DockerObject {
  id: string;
  labels: Labels;
  name: string;
}
export interface VerificationDockerCommandOptions {
  timeoutMs: number;
  signal?: AbortSignal;
}
export type VerificationDockerCommand = (
  args: readonly string[],
  options: VerificationDockerCommandOptions,
) => Promise<string>;
export interface DockerVerificationRunLeaseOptions {
  stack: string;
  // The CR store's verification leases: who owns each run's claim.
  owners: () => ICrVerificationLeases;
  attemptState: (owner: VerificationRunOwner) => Promise<'active' | 'inactive' | 'unknown'>;
  // Removes the validated host state directory while the claim is still held.
  cleanupState?: (lease: VerificationRunLease) => Promise<void>;
  command?: VerificationDockerCommand;
  now?: () => number;
  newRunId?: () => string;
  wait?: (ms: number, signal?: AbortSignal) => Promise<void>;
  acquireTimeoutMs?: number;
  cleanupTimeoutMs?: number;
}

async function docker(
  args: readonly string[],
  options: VerificationDockerCommandOptions,
): Promise<string> {
  const { stdout } = await observeProcessPromise('docker.verification', () =>
    execFileAsync('docker', [...args], {
      timeout: options.timeoutMs,
      maxBuffer: 4 * 1024 * 1024,
      ...(options.signal !== undefined && { signal: options.signal }),
    }),
  );
  return stdout;
}
function errorText(error: unknown): string {
  if (error !== null && typeof error === 'object' && 'stderr' in error) {
    return `${String(error.stderr)} ${errorMessage(error, '')}`;
  }
  return errorMessage(error);
}
function safeId(value: unknown): value is string {
  return typeof value === 'string' && SAFE_ID.test(value);
}
function labelsMatch(actual: Labels, expected: Labels): boolean {
  const actualLabels = new Map(Object.entries(actual));
  return Object.entries(expected).every(([key, value]) => actualLabels.get(key) === value);
}
function record(value: unknown): Record<string, unknown> | null {
  return isRecord(value) ? value : null;
}
function inspected(kind: Kind, text: string): DockerObject | null {
  const parsed: unknown = JSON.parse(text);
  const first = Array.isArray(parsed) ? record(parsed[0]) : null;
  if (first === null) throw new Error('Docker returned malformed verification object');
  const rawLabels = record(
    kind === 'container' || kind === 'image'
      ? record(first['Config'])?.['Labels']
      : first['Labels'],
  );
  const id = kind === 'volume' ? first['Name'] : first['Id'];
  if (typeof id !== 'string' || !SAFE_ID.test(id) || rawLabels === null)
    throw new Error('Docker returned malformed verification object');
  const labels = Object.fromEntries(
    Object.entries(rawLabels).filter(
      (entry): entry is [string, string] => typeof entry[1] === 'string',
    ),
  );
  return {
    id,
    labels,
    name: typeof first['Name'] === 'string' ? first['Name'].replace(/^\//, '') : id,
  };
}

export class DockerVerificationRunLease implements IVerificationRunLease {
  private readonly command: VerificationDockerCommand;
  private readonly now: () => number;
  private readonly wait: (ms: number, signal?: AbortSignal) => Promise<void>;
  constructor(private readonly options: DockerVerificationRunLeaseOptions) {
    if (!safeId(options.stack) || options.stack.length > 40)
      throw new Error('Invalid verification stack');
    this.command = options.command ?? docker;
    this.now = options.now ?? Date.now;
    this.wait = options.wait ?? ((ms, signal) => sleep(ms, undefined, { signal }));
    for (const budget of [options.acquireTimeoutMs, options.cleanupTimeoutMs]) {
      if (
        budget !== undefined &&
        (!Number.isFinite(budget) || budget <= 0 || budget > DEADLINE_MS)
      ) {
        throw new Error('Verification lease deadline must be between 1 and 60000ms');
      }
    }
  }

  async acquire(owner: VerificationRunOwner, signal?: AbortSignal): Promise<VerificationRunLease> {
    if (this.options.stack === 'unknown') throw new Error('Verification requires a known stack');
    for (const value of [owner.repositoryId, owner.changeRequestId, owner.activityRecordId])
      if (!safeId(value)) throw new Error('Invalid verification owner');
    const runId = (this.options.newRunId ?? randomUUID)();
    if (!UUID.test(runId)) throw new Error('Invalid verification run UUID');
    const project = `rogo-v-${runId.replaceAll('-', '')}`;
    const startedAt = this.now();
    const deadline = startedAt + (this.options.acquireTimeoutMs ?? DEADLINE_MS);
    // The owner first: every claim this makes has its owner in the store before it exists.
    await this.options.owners().open({
      crId: owner.changeRequestId,
      repositoryId: owner.repositoryId,
      attemptId: owner.activityRecordId,
      runId,
      project,
      at: new Date(startedAt),
    });
    try {
      return await this.claimAny(owner, runId, project, startedAt, deadline, signal);
    } catch (error) {
      // No claim was made (or the one made was released): the owner goes with it.
      await this.options
        .owners()
        .release(runId)
        .catch((releaseError: unknown) => {
          getLogger().warn({ err: releaseError, runId }, 'verification.lease.owner_release_failed');
        });
      throw error;
    }
  }

  private async claimAny(
    owner: VerificationRunOwner,
    runId: string,
    project: string,
    startedAt: number,
    deadline: number,
    signal?: AbortSignal,
  ): Promise<VerificationRunLease> {
    let tries = 0;
    for (;;) {
      for (let slot = 0; slot < VERIFICATION_PORT_BLOCKS; slot++) {
        signal?.throwIfAborted();
        tries++;
        const lease = await this.claimSlot(owner, runId, project, slot, deadline, signal);
        if (lease !== null) {
          await this.held(lease);
          getLogger().info(
            { runId, portBase: lease.portBase, waitedMs: this.now() - startedAt, tries },
            'verification.lease.acquired',
          );
          return lease;
        }
        getLogger().debug({ runId, slot }, 'verification.lease.slot_taken');
      }
      const remaining = this.remaining(deadline);
      await this.wait(Math.min(250, remaining), signal);
    }
  }

  // The claim recorded on its owner's lease; a claim the store cannot record is given back.
  private async held(lease: VerificationRunLease): Promise<void> {
    try {
      await this.options.owners().hold(lease.runId, {
        portBase: lease.portBase,
        claimId: lease.leaseContainerId,
        at: new Date(this.now()),
      });
    } catch (error) {
      await this.release(lease);
      throw error;
    }
  }

  private async claimSlot(
    owner: VerificationRunOwner,
    runId: string,
    project: string,
    slot: number,
    deadline: number,
    signal?: AbortSignal,
  ): Promise<VerificationRunLease | null> {
    const lease = {
      ...owner,
      runId,
      project,
      portBase: VERIFICATION_PORT_BASE + slot * VERIFICATION_PORT_BLOCK_SIZE,
      leaseContainerId: '',
    };
    const name = `rogo-verification-port-${String(slot)}`;
    const labels = this.claimLabels(lease);
    let created: string;
    try {
      created = await this.run(
        [
          'container',
          'create',
          '--pull=never',
          '--name',
          name,
          '--network',
          'none',
          '--read-only',
          '--mount',
          'type=tmpfs,destination=/data',
          '--entrypoint',
          '/bin/true',
          ...labelArgs(labels),
          'redis:8-alpine',
        ],
        deadline,
        signal,
      );
    } catch (error) {
      if (signal?.aborted) {
        await this.cleanupCancelledClaim(name, labels);
        signal.throwIfAborted();
      }
      if (CONFLICT.test(errorText(error))) return null;
      throw error;
    }
    const id = created.trim();
    if (!SAFE_ID.test(id)) throw new Error('Docker returned an invalid verification claim id');
    lease.leaseContainerId = id;
    if (signal?.aborted) {
      await this.release(lease);
      signal.throwIfAborted();
    }
    // Docker's creation response alone is insufficient ownership evidence.
    const claim = await this.inspectClaim(lease, deadline, signal);
    if (claim === null || !labelsMatch(claim.labels, labels))
      throw new Error('Verification claim ownership changed');
    return lease;
  }

  private async inspectClaim(
    lease: VerificationRunLease,
    deadline: number,
    signal?: AbortSignal,
  ): Promise<DockerObject | null> {
    try {
      const claim = await this.inspect('container', lease.leaseContainerId, deadline, signal);
      signal?.throwIfAborted();
      return claim;
    } catch (error) {
      if (signal?.aborted) {
        await this.release(lease);
        signal.throwIfAborted();
      }
      throw error;
    }
  }

  async release(lease: VerificationRunLease): Promise<void> {
    const deadline = this.now() + (this.options.cleanupTimeoutMs ?? DEADLINE_MS);
    await this.releaseBefore(lease, deadline);
  }

  // The store's owner of a claim. Null: the store has no lease of the run — a claim made before the
  // owner was recorded (7.2), whose labels are its owner. `foreign`: the store names another owner
  // than the labels, so nothing of it is touched.
  private async ownerOf(
    lease: VerificationRunLease,
  ): Promise<VerificationRunOwner | 'foreign' | null> {
    const stored = await this.options.owners().get(lease.runId);
    if (stored === null) return null;
    if (
      stored.crId !== lease.changeRequestId ||
      stored.attemptId !== lease.activityRecordId ||
      stored.repositoryId !== lease.repositoryId
    ) {
      return 'foreign';
    }
    return {
      repositoryId: stored.repositoryId,
      changeRequestId: stored.crId,
      activityRecordId: stored.attemptId,
    };
  }

  // A lease's own frame: its change request and attempt, so a release a sweep makes carries them.
  private inLeaseFrame<T>(lease: VerificationRunLease, fn: () => Promise<T>): Promise<T> {
    return withRunContext(
      { changeRequestId: lease.changeRequestId, activityRecordId: lease.activityRecordId },
      fn,
    );
  }

  async reconcile(): Promise<void> {
    if (this.options.stack === 'unknown') return;
    const deadline = this.now() + (this.options.cleanupTimeoutMs ?? DEADLINE_MS);
    const claims = await this.list(
      'container',
      { 'rogo.stack': this.options.stack, [CLAIM]: 'true' },
      deadline,
    );
    let released = 0;
    let unrecorded = 0;
    const claimed = new Set<string>();
    for (const claim of claims) {
      const lease = this.leaseOf(claim);
      if (lease === null) continue;
      claimed.add(lease.runId);
      const done = await this.inLeaseFrame(lease, async () => {
        let owner: VerificationRunOwner | 'foreign' | null;
        try {
          owner = await this.beforeDeadline(() => this.ownerOf(lease), deadline);
        } catch (error) {
          // The owner cannot be read: the claim is kept, as an unknown attempt's is.
          getLogger().warn({ err: error, runId: lease.runId }, 'verification.lease.owner_unread');
          this.remaining(deadline);
          return false;
        }
        if (owner === 'foreign') {
          getLogger().warn(
            { runId: lease.runId, containerId: lease.leaseContainerId },
            'verification.lease.owner_mismatch',
          );
          return false;
        }
        if (owner === null) unrecorded++;
        let state: 'active' | 'inactive' | 'unknown';
        try {
          state = await this.beforeDeadline(
            () => this.options.attemptState(owner ?? lease),
            deadline,
          );
        } catch (error) {
          // The attempt's state is unknown: the claim is kept, as it always was.
          getLogger().warn(
            { err: error, runId: lease.runId },
            'verification.lease.reconcile_state_failed',
          );
          this.remaining(deadline);
          return false;
        }
        if (state !== 'inactive') return false;
        await this.releaseBefore(lease, deadline);
        return true;
      });
      if (done) released++;
    }
    if (unrecorded > 0) {
      getLogger().warn({ unrecorded }, 'verification.lease.owner_unrecorded');
    }
    const forgotten = await this.reconcileOwners(claimed, deadline);
    // Every tick reconciles; only one that released something is part of the story.
    if (released > 0 || forgotten > 0)
      getLogger().info(
        { claims: claims.length, released, forgotten },
        'verification.lease.reconciled',
      );
    else getLogger().debug({ claims: claims.length }, 'verification.lease.reconciled');
  }

  // The store's leases with no claim on this daemon: a worker that died between recording its owner
  // and claiming, or after the claim went and before its lease did. Each goes once its attempt is
  // proved inactive; an active or unknown one is kept (it may be claiming now).
  private async reconcileOwners(claimed: ReadonlySet<string>, deadline: number): Promise<number> {
    let forgotten = 0;
    for (const stored of await this.beforeDeadline(() => this.options.owners().list(), deadline)) {
      if (claimed.has(stored.runId)) continue;
      const owner = {
        repositoryId: stored.repositoryId,
        changeRequestId: stored.crId,
        activityRecordId: stored.attemptId,
      };
      const state = await this.beforeDeadline(
        () => this.options.attemptState(owner),
        deadline,
      ).catch((error: unknown) => {
        getLogger().warn(
          { err: error, runId: stored.runId },
          'verification.lease.reconcile_state_failed',
        );
        return 'unknown' as const;
      });
      if (state !== 'inactive') continue;
      if (await this.options.owners().release(stored.runId)) forgotten++;
    }
    return forgotten;
  }

  private async releaseBefore(lease: VerificationRunLease, deadline: number): Promise<void> {
    this.validateLease(lease);
    const startedAt = this.now();
    const expectedClaim = this.claimLabels(lease);
    const claim = await this.inspect('container', lease.leaseContainerId, deadline);
    if (claim === null) {
      // Already released; never address a replacement claim by its name. Its owner goes with it.
      await this.options.owners().release(lease.runId);
      getLogger().debug({ runId: lease.runId }, 'verification.lease.already_released');
      return;
    }
    if (!labelsMatch(claim.labels, expectedClaim))
      throw new Error('Refusing foreign verification claim');
    const labels = this.resourceLabels(lease);
    const removed = new Map<Kind, number>();
    for (const kind of RESOURCE_KINDS) {
      const resources = await this.list(kind, labels, deadline);
      for (const resource of resources) {
        if (kind === 'container' && resource.id === lease.leaseContainerId) continue;
        await this.removeOwned(kind, resource.id, labels, deadline);
        removed.set(kind, (removed.get(kind) ?? 0) + 1);
      }
    }
    for (const kind of RESOURCE_KINDS) {
      const remaining = await this.list(kind, labels, deadline);
      if (
        remaining.some((object) => kind !== 'container' || object.id !== lease.leaseContainerId)
      ) {
        throw new Error('Verification resources still exist; retaining port claim');
      }
    }
    await this.cleanupRunState(lease, expectedClaim, deadline);
    // Re-inspect immediately before the last mutation too. Any earlier failure kept this claim.
    await this.removeOwned('container', lease.leaseContainerId, expectedClaim, deadline);
    // The claim is gone: its owner goes too.
    await this.options.owners().release(lease.runId);
    getLogger().info(
      {
        runId: lease.runId,
        portBase: lease.portBase,
        removed: Object.fromEntries(removed),
        durationMs: this.now() - startedAt,
      },
      'verification.lease.released',
    );
  }

  private async cleanupRunState(
    lease: VerificationRunLease,
    expectedClaim: Labels,
    deadline: number,
  ): Promise<void> {
    if (this.options.cleanupState !== undefined) {
      // State cleanup has the same ownership proof and deadline as Docker cleanup.
      const held = await this.inspect('container', lease.leaseContainerId, deadline);
      if (held === null) return;
      if (!labelsMatch(held.labels, expectedClaim))
        throw new Error('Refusing foreign verification claim');
      const cleanupState = this.options.cleanupState;
      await this.beforeDeadline(() => cleanupState(lease), deadline);
    }
  }

  private async cleanupCancelledClaim(name: string, labels: Labels): Promise<void> {
    const deadline = this.now() + (this.options.cleanupTimeoutMs ?? DEADLINE_MS);
    const claim = await this.inspect('container', name, deadline);
    if (claim === null || !labelsMatch(claim.labels, labels)) return;
    const lease = this.leaseOf(claim);
    if (lease !== null) await this.releaseBefore(lease, deadline);
  }

  private validateLease(lease: VerificationRunLease): void {
    if (
      !UUID.test(lease.runId) ||
      lease.project !== `rogo-v-${lease.runId.replaceAll('-', '')}` ||
      !safeId(lease.leaseContainerId) ||
      !Number.isInteger(lease.portBase) ||
      lease.portBase < VERIFICATION_PORT_BASE ||
      lease.portBase >=
        VERIFICATION_PORT_BASE + VERIFICATION_PORT_BLOCKS * VERIFICATION_PORT_BLOCK_SIZE ||
      (lease.portBase - VERIFICATION_PORT_BASE) % VERIFICATION_PORT_BLOCK_SIZE !== 0 ||
      [lease.repositoryId, lease.changeRequestId, lease.activityRecordId].some(
        (value) => !safeId(value),
      )
    ) {
      throw new Error('Invalid verification lease');
    }
  }
  private resourceLabels(lease: VerificationRunLease): Labels {
    return {
      'rogo.stack': this.options.stack,
      'rogo.repo-id': lease.repositoryId,
      'rogo.cr-id': lease.changeRequestId,
      [RUN]: lease.runId,
      [ATTEMPT]: lease.activityRecordId,
      [PROJECT]: lease.project,
    };
  }
  private claimLabels(lease: VerificationRunLease): Labels {
    return { ...this.resourceLabels(lease), [CLAIM]: 'true', [PORT]: String(lease.portBase) };
  }
  private leaseOf(claim: DockerObject): VerificationRunLease | null {
    const labels = new Map(Object.entries(claim.labels));
    const lease = {
      repositoryId: labels.get('rogo.repo-id') ?? '',
      changeRequestId: labels.get('rogo.cr-id') ?? '',
      activityRecordId: labels.get(ATTEMPT) ?? '',
      runId: labels.get(RUN) ?? '',
      project: labels.get(PROJECT) ?? '',
      portBase: Number(labels.get(PORT)),
      leaseContainerId: claim.id,
    };
    try {
      this.validateLease(lease);
    } catch (error) {
      // Not a claim this stack can prove it owns: left alone, as it always was.
      getLogger().warn({ err: error, containerId: claim.id }, 'verification.lease.claim_malformed');
      return null;
    }
    if (labelsMatch(claim.labels, this.claimLabels(lease))) return lease;
    getLogger().warn({ containerId: claim.id }, 'verification.lease.claim_malformed');
    return null;
  }
  private async beforeDeadline<T>(work: () => Promise<T>, deadline: number): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const remaining = this.remaining(deadline);
    try {
      return await Promise.race([
        Promise.resolve().then(work),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            reject(new Error('Verification lease deadline exceeded'));
          }, remaining);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }
  private remaining(deadline: number): number {
    const remaining = deadline - this.now();
    if (remaining <= 0) throw new Error('Verification lease deadline exceeded');
    return remaining;
  }
  private run(args: readonly string[], deadline: number, signal?: AbortSignal): Promise<string> {
    return this.command(args, {
      timeoutMs: this.remaining(deadline),
      ...(signal !== undefined && { signal }),
    });
  }
  private async inspect(
    kind: Kind,
    id: string,
    deadline: number,
    signal?: AbortSignal,
  ): Promise<DockerObject | null> {
    try {
      return inspected(kind, await this.run([kind, 'inspect', id], deadline, signal));
    } catch (error) {
      if (GONE.test(errorText(error))) return null;
      throw error;
    }
  }
  private async list(kind: Kind, labels: Labels, deadline: number): Promise<DockerObject[]> {
    const list =
      kind === 'container'
        ? ['container', 'ls', '--all', '--quiet', '--no-trunc']
        : [kind, 'ls', '--quiet'];
    const text = await this.run(
      [
        ...list,
        ...Object.entries(labels).flatMap(([key, value]) => ['--filter', `label=${key}=${value}`]),
      ],
      deadline,
    );
    const objects: DockerObject[] = [];
    for (const id of new Set(
      text
        .trim()
        .split(/\s+/)
        .filter((id) => id !== ''),
    )) {
      if (!SAFE_ID.test(id)) throw new Error('Docker listed an invalid verification object id');
      const object = await this.inspect(kind, id, deadline);
      if (object !== null && labelsMatch(object.labels, labels)) objects.push(object);
    }
    return objects;
  }
  private async removeOwned(
    kind: Kind,
    id: string,
    labels: Labels,
    deadline: number,
  ): Promise<void> {
    const object = await this.inspect(kind, id, deadline);
    if (object === null) return;
    if (!labelsMatch(object.labels, labels))
      throw new Error('Refusing foreign verification resource');
    try {
      await this.run(
        [kind, 'rm', ...(kind === 'container' ? ['--force', '--volumes'] : []), id],
        deadline,
      );
    } catch (error) {
      if (!GONE.test(errorText(error))) throw error;
    }
  }
}
function labelArgs(labels: Labels): string[] {
  return Object.entries(labels).flatMap(([key, value]) => ['--label', `${key}=${value}`]);
}
