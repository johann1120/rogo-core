import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { ICrVerificationLeases } from '../../../src/change-requests/core/ports/CrStore.port.js';
import type {
  VerificationRunLease,
  VerificationRunOwner,
} from '../../../src/change-requests/core/ports/VerificationRunLease.port.js';
import {
  DockerVerificationRunLease,
  type DockerVerificationRunLeaseOptions,
  VERIFICATION_PORT_BLOCKS,
  type VerificationDockerCommand,
} from '../../../src/change-requests/infrastructure/docker/DockerVerificationRunLease.js';
import { FakeCrStore } from '../../../src/shared/core/ports/__fakes__/FakeCrStore.js';
import { createInMemoryStore } from '../../../src/shared/core/ports/__fakes__/store.js';

// A stack's own CR store leases (each stack has its own database).
function newOwners(): () => ICrVerificationLeases {
  const leases = new FakeCrStore(createInMemoryStore()).leases.verification;
  return () => leases;
}

type Kind = 'container' | 'network' | 'volume' | 'image';
interface ObjectRow {
  id: string;
  kind: Kind;
  name: string;
  labels: Record<string, string>;
}
const OWNER: VerificationRunOwner = {
  repositoryId: 'repo',
  changeRequestId: 'cr',
  activityRecordId: 'attempt',
};
class Daemon {
  objects = new Map<string, ObjectRow>();
  calls: { args: readonly string[]; timeoutMs: number }[] = [];
  removed: string[] = [];
  failRemoval: string | undefined;
  foreignInLists = false;
  beforeInspect: ((row: ObjectRow) => void) | undefined;
  afterCreate: (() => void) | undefined;
  beforeCommand: (() => void) | undefined;
  add(kind: Kind, name: string, labels: Record<string, string>): string {
    const id = kind === 'volume' ? name : `id-${randomUUID()}`;
    this.objects.set(id, { id, kind, name, labels: { ...labels } });
    return id;
  }
  command: VerificationDockerCommand = (args, options) => {
    this.calls.push({ args, timeoutMs: options.timeoutMs });
    this.beforeCommand?.();
    const kind = args[0] as Kind;
    const verb = args[1];
    if (verb === 'create') return this.create(kind, args);
    if (verb === 'inspect') {
      const wanted = args[2];
      const row = [...this.objects.values()].find(
        (row) => row.kind === kind && (row.id === wanted || row.name === wanted),
      );
      if (row === undefined) return Promise.reject(new Error(`No such ${kind}`));
      this.beforeInspect?.(row);
      return Promise.resolve(
        JSON.stringify([
          kind === 'container' || kind === 'image'
            ? { Id: row.id, Name: `/${row.name}`, Config: { Labels: row.labels } }
            : { Id: row.id, Name: row.name, Labels: row.labels },
        ]),
      );
    }
    if (verb === 'ls') {
      const filters = args
        .filter((_, index) => args[index - 1] === '--filter')
        .map((value) => value.replace(/^label=/, '').split('='));
      const rows = [...this.objects.values()].filter(
        (row) =>
          row.kind === kind &&
          (this.foreignInLists ||
            filters.every(
              ([key, value]) => key !== undefined && Reflect.get(row.labels, key) === value,
            )),
      );
      return Promise.resolve(rows.map((row) => row.id).join('\n'));
    }
    if (verb === 'rm') {
      const id = args.at(-1) ?? '';
      if (this.failRemoval === id) return Promise.reject(new Error('resource in use'));
      this.objects.delete(id);
      this.removed.push(id);
      return Promise.resolve('');
    }
    return Promise.reject(new Error(`Unexpected docker command ${args.join(' ')}`));
  };
  private create(kind: Kind, args: readonly string[]): Promise<string> {
    const name = args[args.indexOf('--name') + 1] ?? '';
    if ([...this.objects.values()].some((row) => row.kind === kind && row.name === name)) {
      return Promise.reject(new Error('Conflict. The container name is already in use'));
    }
    const labels: Record<string, string> = {};
    for (let i = 0; i < args.length; i++) {
      if (args.at(i) === '--label') {
        const [key, ...value] = (args[i + 1] ?? '').split('=');
        if (key !== undefined) Reflect.set(labels, key, value.join('='));
      }
    }
    const id = this.add(kind, name, labels);
    this.afterCreate?.();
    return Promise.resolve(id);
  }
  labels(lease: VerificationRunLease): Record<string, string> {
    const claim = this.objects.get(lease.leaseContainerId);
    if (claim === undefined) throw new Error('missing claim');
    const labels = { ...claim.labels };
    delete labels['rogo.verify-lease'];
    delete labels['rogo.verify-port-base'];
    return labels;
  }
}
function setup(options: Partial<DockerVerificationRunLeaseOptions> = {}) {
  const daemon = new Daemon();
  const owners = options.owners ?? newOwners();
  const port = new DockerVerificationRunLease({
    owners,
    stack: 'test-stack',
    attemptState: () => Promise.resolve('inactive'),
    command: daemon.command,
    ...options,
  });
  return { daemon, port, owners: owners() };
}

describe('DockerVerificationRunLease', () => {
  it('atomically leases different daemon-wide slots to competing runs across stacks', async () => {
    const { daemon, port } = setup();
    const other = new DockerVerificationRunLease({
      owners: newOwners(),
      stack: 'other-stack',
      attemptState: () => Promise.resolve('inactive'),
      command: daemon.command,
    });
    const [first, second] = await Promise.all([port.acquire(OWNER), other.acquire(OWNER)]);
    expect([first.portBase, second.portBase].toSorted((a, b) => a - b)).toEqual([28_000, 28_032]);
    expect(first.project).toBe(`rogo-v-${first.runId.replaceAll('-', '')}`);
    expect(first.project).toHaveLength(39);
    const create = daemon.calls.find((call) => call.args.includes('--name'))?.args;
    expect(create).toEqual(
      expect.arrayContaining([
        '--pull=never',
        '--read-only',
        'none',
        'type=tmpfs,destination=/data',
        '/bin/true',
        'redis:8-alpine',
      ]),
    );
    expect(daemon.calls.some((call) => call.args.includes('start'))).toBe(false);
  });

  // Formerly verification-run-lease.contract.e2e on the real daemon (plan 3.3): two callers of
  // one stack at once, and a release that cleans only its own run.
  it('leases different blocks to two runs of one stack; a release cleans its run alone, its state while its claim stands', async () => {
    const cleaned: string[] = [];
    const daemon = new Daemon();
    const port = new DockerVerificationRunLease({
      owners: newOwners(),
      stack: 'test-stack',
      attemptState: () => Promise.resolve('inactive'),
      cleanupState: (lease) => {
        expect(daemon.objects.has(lease.leaseContainerId)).toBe(true);
        cleaned.push(lease.runId);
        return Promise.resolve();
      },
      command: daemon.command,
    });
    const [first, second] = await Promise.all([port.acquire(OWNER), port.acquire(OWNER)]);
    expect(first.portBase).not.toBe(second.portBase);
    const labels = daemon.labels(first);
    const owned = [
      daemon.add('container', 'api', labels),
      daemon.add('network', `${first.project}-net`, labels),
      daemon.add('volume', `${first.project}-data`, labels),
      daemon.add('image', 'api-image', labels),
    ];
    const theirs = daemon.add('container', 'api-2', daemon.labels(second));

    await port.release(first);

    for (const id of owned) expect(daemon.objects.has(id), id).toBe(false);
    expect(cleaned).toEqual([first.runId]);
    expect(daemon.objects.has(first.leaseContainerId)).toBe(false);
    expect(daemon.objects.has(second.leaseContainerId)).toBe(true);
    expect(daemon.objects.has(theirs)).toBe(true);
    await port.release(second);
    expect(daemon.objects.size).toBe(0);
  });

  it('removes inspected owned containers, networks and volumes before the claim, preserving foreign objects', async () => {
    const { daemon, port } = setup();
    const lease = await port.acquire(OWNER);
    const labels = daemon.labels(lease);
    const ids = [
      daemon.add('container', 'api', labels),
      daemon.add('network', 'net', labels),
      daemon.add('volume', 'data', labels),
    ];
    const foreign = daemon.add('container', 'foreign', {
      ...labels,
      'rogo.activity-record-id': 'another-attempt',
    });
    daemon.foreignInLists = true; // A filter is only a narrowing hint; inspect is authoritative.
    await port.release(lease);
    expect(daemon.removed).toEqual([...ids, lease.leaseContainerId]);
    expect(daemon.objects.has(foreign)).toBe(true);
    await port.release(lease); // Already gone is idempotent and cannot remove a replacement.
  });

  it('re-inspects immediately before mutation and refuses ownership that changed after listing', async () => {
    const { daemon, port } = setup();
    const lease = await port.acquire(OWNER);
    const resource = daemon.add('container', 'api', daemon.labels(lease));
    let inspections = 0;
    daemon.beforeInspect = (row) => {
      if (row.id === resource && ++inspections === 2) row.labels['rogo.cr-id'] = 'foreign';
    };
    await expect(port.release(lease)).rejects.toThrow('Refusing foreign verification resource');
    expect(daemon.removed).toEqual([]);
    expect(daemon.objects.has(lease.leaseContainerId)).toBe(true);
  });

  it('retains the claim after cleanup failure and releases it only after a successful retry', async () => {
    const { daemon, port } = setup();
    const lease = await port.acquire(OWNER);
    const volume = daemon.add('volume', 'data', daemon.labels(lease));
    daemon.failRemoval = volume;
    await expect(port.release(lease)).rejects.toThrow('resource in use');
    expect(daemon.objects.has(lease.leaseContainerId)).toBe(true);
    daemon.failRemoval = undefined;
    await port.release(lease);
    expect(daemon.objects.size).toBe(0);
  });

  it('refuses a foreign claim before making any mutation', async () => {
    const { daemon, port } = setup();
    const lease = await port.acquire(OWNER);
    const claim = daemon.objects.get(lease.leaseContainerId);
    if (claim !== undefined) claim.labels['rogo.stack'] = 'other-stack';
    await expect(port.release(lease)).rejects.toThrow('Refusing foreign verification claim');
    expect(daemon.removed).toEqual([]);
  });

  it.each([
    'active',
    'unknown',
    'error',
  ] as const)('retains %s attempts during reconciliation', async (state) => {
    let cleanups = 0;
    const { daemon, port } = setup({
      cleanupState: () => {
        cleanups++;
        return Promise.resolve();
      },
      attemptState: () =>
        state === 'error' ? Promise.reject(new Error('DB unavailable')) : Promise.resolve(state),
    });
    const lease = await port.acquire(OWNER);
    await port.reconcile();
    expect(daemon.objects.has(lease.leaseContainerId)).toBe(true);
    expect(daemon.removed).toEqual([]);
    expect(cleanups).toBe(0);
  });

  it('reclaims positively inactive attempts only from its own stack, retaining malformed claims', async () => {
    const { daemon, port } = setup();
    const inactive = await port.acquire(OWNER);
    const other = new DockerVerificationRunLease({
      owners: newOwners(),
      stack: 'other-stack',
      attemptState: () => Promise.resolve('inactive'),
      command: daemon.command,
    });
    const foreign = await other.acquire(OWNER);
    const malformed = daemon.add('container', 'malformed', {
      'rogo.stack': 'test-stack',
      'rogo.verify-lease': 'true',
    });
    await port.reconcile();
    expect(daemon.objects.has(inactive.leaseContainerId)).toBe(false);
    expect(daemon.objects.has(foreign.leaseContainerId)).toBe(true);
    expect(daemon.objects.has(malformed)).toBe(true);
  });

  it('bounds acquisition when all slots are occupied and aborts polling promptly', async () => {
    let now = 0;
    const controller = new AbortController();
    const { daemon, port } = setup({
      now: () => now,
      acquireTimeoutMs: 10,
      wait: (ms) => {
        now += ms;
        return Promise.resolve();
      },
    });
    for (let slot = 0; slot < VERIFICATION_PORT_BLOCKS; slot++)
      daemon.add('container', `rogo-verification-port-${String(slot)}`, {});
    await expect(port.acquire(OWNER)).rejects.toThrow('deadline exceeded');
    controller.abort();
    await expect(port.acquire(OWNER, controller.signal)).rejects.toMatchObject({
      name: 'AbortError',
    });
  });

  it('cleans a claim if cancellation lands immediately after Docker creates it', async () => {
    const controller = new AbortController();
    const { daemon, port } = setup();
    daemon.afterCreate = () => {
      controller.abort();
    };
    await expect(port.acquire(OWNER, controller.signal)).rejects.toMatchObject({
      name: 'AbortError',
    });
    expect(daemon.objects.size).toBe(0);
  });

  it('uses one cleanup deadline across all commands and retains the claim when it expires', async () => {
    let now = 0;
    const { daemon, port } = setup({ now: () => now, cleanupTimeoutMs: 10 });
    const lease = await port.acquire(OWNER);
    daemon.add('container', 'api', daemon.labels(lease));
    const start = daemon.calls.length;
    daemon.beforeCommand = () => {
      now += 3;
    };
    await expect(port.release(lease)).rejects.toThrow('deadline exceeded');
    expect(daemon.objects.has(lease.leaseContainerId)).toBe(true);
    expect(daemon.calls.slice(start).map((call) => call.timeoutMs)).toEqual([10, 7, 4, 1]);
  });

  it('rejects invalid identities before invoking Docker and propagates daemon failures', async () => {
    const { daemon, port } = setup();
    await expect(port.acquire({ ...OWNER, activityRecordId: '' })).rejects.toThrow(
      'Invalid verification owner',
    );
    expect(daemon.calls).toEqual([]);
    const bad = setup({ command: () => Promise.reject(new Error('daemon unavailable')) });
    await expect(bad.port.acquire(OWNER)).rejects.toThrow('daemon unavailable');
  });
  it('cancels while waiting for an occupied pool without touching its claims', async () => {
    const controller = new AbortController();
    const { daemon, port } = setup({
      wait: () => {
        controller.abort();
        return Promise.resolve();
      },
    });
    for (let slot = 0; slot < VERIFICATION_PORT_BLOCKS; slot++)
      daemon.add('container', `rogo-verification-port-${String(slot)}`, {});
    await expect(port.acquire(OWNER, controller.signal)).rejects.toMatchObject({
      name: 'AbortError',
    });
    expect(daemon.objects.size).toBe(VERIFICATION_PORT_BLOCKS);
    expect(daemon.removed).toEqual([]);
  });

  it('recovers its own claim after cancellation with an uncertain Docker create response', async () => {
    const daemon = new Daemon();
    const controller = new AbortController();
    const port = new DockerVerificationRunLease({
      owners: newOwners(),
      stack: 'test-stack',
      attemptState: () => Promise.resolve('inactive'),
      command: async (args, options) => {
        const output = await daemon.command(args, options);
        if (args[1] === 'create') {
          controller.abort();
          throw new Error('create response interrupted');
        }
        return output;
      },
    });
    await expect(port.acquire(OWNER, controller.signal)).rejects.toMatchObject({
      name: 'AbortError',
    });
    expect(daemon.objects.size).toBe(0);
  });

  it('bounds a stuck attempt-state lookup and retains the claim', async () => {
    const { daemon, port } = setup({
      cleanupTimeoutMs: 10,
      attemptState: () =>
        new Promise(() => {
          /* Deliberately never settles: deadline must bound this reader. */
        }),
    });
    const lease = await port.acquire(OWNER);
    await expect(port.reconcile()).rejects.toThrow('deadline exceeded');
    expect(daemon.objects.has(lease.leaseContainerId)).toBe(true);
  });
  it('removes run-labelled images by inspected ID without force, preserving shared and foreign images', async () => {
    const { daemon, port } = setup();
    const lease = await port.acquire(OWNER);
    const labels = daemon.labels(lease);
    const container = daemon.add('container', 'api', labels);
    const image = daemon.add('image', 'api-image', labels);
    const foreign = daemon.add('image', 'foreign', { ...labels, 'rogo.verify-run': randomUUID() });
    const shared = daemon.add('image', 'redis', {});
    daemon.foreignInLists = true;
    await port.release(lease);
    expect(daemon.removed).toEqual([container, image, lease.leaseContainerId]);
    expect(daemon.objects.has(foreign)).toBe(true);
    expect(daemon.objects.has(shared)).toBe(true);
    expect(
      daemon.calls.find((call) => call.args[0] === 'image' && call.args[1] === 'rm')?.args,
    ).toEqual(['image', 'rm', image]);
  });

  it('retains the claim when owned image removal fails', async () => {
    const { daemon, port } = setup();
    const lease = await port.acquire(OWNER);
    const image = daemon.add('image', 'api-image', daemon.labels(lease));
    daemon.failRemoval = image;
    await expect(port.release(lease)).rejects.toThrow('resource in use');
    expect(daemon.objects.has(lease.leaseContainerId)).toBe(true);
    daemon.failRemoval = undefined;
    await port.release(lease);
    expect(daemon.objects.size).toBe(0);
  });

  it('cleans inactive run state after Docker resources and before removing its claim', async () => {
    const order: string[] = [];
    const { daemon, port } = setup({
      cleanupState: (lease) => {
        checkState();
        order.push(lease.runId);
        return Promise.resolve();
      },
    });
    const lease = await port.acquire(OWNER);
    const resource = daemon.add('volume', 'data', daemon.labels(lease));
    const checkState = () => {
      expect(daemon.objects.has(resource)).toBe(false);
      expect(daemon.objects.has(lease.leaseContainerId)).toBe(true);
    };
    await port.reconcile();
    expect(order).toEqual([lease.runId]);
    expect(daemon.removed.at(-1)).toBe(lease.leaseContainerId);
  });

  it('retains the claim when host state cleanup fails, then retries it on reconciliation', async () => {
    let fails = true;
    let cleanups = 0;
    const { daemon, port } = setup({
      cleanupState: () => {
        cleanups++;
        return fails ? Promise.reject(new Error('state directory busy')) : Promise.resolve();
      },
    });
    const lease = await port.acquire(OWNER);
    await expect(port.release(lease)).rejects.toThrow('state directory busy');
    expect(daemon.objects.has(lease.leaseContainerId)).toBe(true);
    fails = false;
    await port.reconcile();
    expect(cleanups).toBe(2);
    expect(daemon.objects.has(lease.leaseContainerId)).toBe(false);
  });

  it('bounds a hung host state cleanup and retains the claim', async () => {
    const { daemon, port } = setup({
      cleanupTimeoutMs: 10,
      cleanupState: () =>
        new Promise(() => {
          /* Deliberately never settles; a retained claim prevents port reuse. */
        }),
    });
    const lease = await port.acquire(OWNER);
    await expect(port.release(lease)).rejects.toThrow('deadline exceeded');
    expect(daemon.objects.has(lease.leaseContainerId)).toBe(true);
  });

  it('refuses acquisition and skips reconciliation when stack identity is unknown', async () => {
    const { daemon, port } = setup({
      stack: 'unknown',
      cleanupState: () => Promise.reject(new Error('must not run')),
    });
    await expect(port.acquire(OWNER)).rejects.toThrow('requires a known stack');
    await port.reconcile();
    expect(daemon.calls).toEqual([]);
  });
  it('cleans its claim when cancellation lands during ownership inspection', async () => {
    const controller = new AbortController();
    const { daemon, port } = setup();
    daemon.beforeInspect = () => {
      controller.abort();
    };
    await expect(port.acquire(OWNER, controller.signal)).rejects.toMatchObject({
      name: 'AbortError',
    });
    expect(daemon.objects.size).toBe(0);
  });

  // one-cr-store 7.2: who owns a claim is the CR store's lease; the labels only find it.
  describe('ownership in the CR store', () => {
    it('records the owning attempt before the claim, holds it with the port block, and removes it with the claim', async () => {
      const { port, owners } = setup();
      const lease = await port.acquire(OWNER);
      expect(await owners.get(lease.runId)).toMatchObject({
        crId: OWNER.changeRequestId,
        attemptId: OWNER.activityRecordId,
        repositoryId: OWNER.repositoryId,
        project: lease.project,
        state: 'held',
        portBase: lease.portBase,
        claimId: lease.leaseContainerId,
      });
      await port.release(lease);
      expect(await owners.get(lease.runId)).toBeNull();
    });

    it('a failed acquisition leaves no owner behind', async () => {
      let now = 0;
      const { daemon, port, owners } = setup({
        now: () => now,
        acquireTimeoutMs: 1000,
        wait: () => {
          now += 600;
          return Promise.resolve();
        },
      });
      for (let slot = 0; slot < VERIFICATION_PORT_BLOCKS; slot++)
        daemon.add('container', `rogo-verification-port-${String(slot)}`, {});
      await expect(port.acquire(OWNER)).rejects.toThrow('deadline');
      expect(await owners.list()).toEqual([]);
    });

    it('reconcile asks the attempt the store names, never the labels', async () => {
      const asked: VerificationRunOwner[] = [];
      const { port, owners } = setup({
        attemptState: (owner) => {
          asked.push(owner);
          return Promise.resolve('active');
        },
      });
      const lease = await port.acquire(OWNER);
      await port.reconcile();
      expect(asked).toEqual([OWNER]);
      expect(await owners.get(lease.runId)).toMatchObject({ state: 'held' });
    });

    it('a claim whose labels disagree with the store’s owner is kept, never removed', async () => {
      const { daemon, port, owners } = setup();
      const lease = await port.acquire(OWNER);
      // The store says another attempt owns this run.
      await owners.release(lease.runId);
      await owners.open({
        crId: OWNER.changeRequestId,
        repositoryId: OWNER.repositoryId,
        attemptId: 'another-attempt',
        runId: lease.runId,
        project: lease.project,
        at: new Date(),
      });
      await port.reconcile();
      expect(daemon.objects.has(lease.leaseContainerId)).toBe(true);
    });

    it('a claim the store has no lease of (made before 7.2) is owned by its labels', async () => {
      const asked: VerificationRunOwner[] = [];
      const { daemon, port, owners } = setup({
        attemptState: (owner) => {
          asked.push(owner);
          return Promise.resolve('inactive');
        },
      });
      const lease = await port.acquire(OWNER);
      await owners.release(lease.runId);
      await port.reconcile();
      expect(asked).toEqual([
        expect.objectContaining({
          changeRequestId: OWNER.changeRequestId,
          activityRecordId: OWNER.activityRecordId,
        }),
      ]);
      expect(daemon.objects.has(lease.leaseContainerId)).toBe(false);
    });

    it('a recorded owner with no claim goes once its attempt is inactive; an active one is kept', async () => {
      const states = new Map<string, 'active' | 'inactive'>([
        ['gone', 'inactive'],
        ['running', 'active'],
      ]);
      const { port, owners } = setup({
        attemptState: (owner) => Promise.resolve(states.get(owner.activityRecordId) ?? 'unknown'),
      });
      for (const attemptId of ['gone', 'running']) {
        await owners.open({
          crId: OWNER.changeRequestId,
          repositoryId: OWNER.repositoryId,
          attemptId,
          runId: randomUUID(),
          project: 'rogo-v-x',
          at: new Date(),
        });
      }
      await port.reconcile();
      expect((await owners.list()).map((lease) => lease.attemptId)).toEqual(['running']);
    });
  });
});
