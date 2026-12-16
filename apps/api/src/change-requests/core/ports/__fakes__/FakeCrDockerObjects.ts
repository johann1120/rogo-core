// Docker objects in memory, for the leftover reaper's specs and the
// CrDockerObjects contract's fake run. `add` puts one in; `available`,
// `failRemove` and `beforeRemove` let a spec take the daemon away, make a
// removal refuse, or hold one in flight; `removed` is every removal, in order.

import type { CrDockerKind, CrDockerObject, CrDockerObjects } from '../CrDockerObjects.port.js';

function key(kind: CrDockerKind, id: string): string {
  return `${kind}\u0000${id}`;
}

export class FakeCrDockerObjects implements CrDockerObjects {
  readonly objects = new Map<string, CrDockerObject>();
  readonly removed: CrDockerObject[] = [];
  daemonUp = true;
  // Ids whose removal Docker refuses.
  readonly failRemove = new Set<string>();
  // Awaited before each removal (a slow daemon, a removal a spec holds open).
  beforeRemove: ((object: Pick<CrDockerObject, 'kind' | 'id'>) => Promise<void>) | null = null;
  private seq = 0;

  add(
    kind: CrDockerKind,
    labels: Record<string, string>,
    fields: Partial<Pick<CrDockerObject, 'id' | 'name' | 'createdAt'>> = {},
  ): CrDockerObject {
    this.seq += 1;
    const id = fields.id ?? `${kind}-${String(this.seq)}`;
    const object: CrDockerObject = {
      kind,
      id,
      name: fields.name ?? id,
      labels: { ...labels },
      createdAt: fields.createdAt ?? new Date('2026-10-01T00:00:00.000Z'),
    };
    this.objects.set(key(kind, id), object);
    return object;
  }

  has(kind: CrDockerKind, id: string): boolean {
    return this.objects.has(key(kind, id));
  }

  available(): Promise<boolean> {
    return Promise.resolve(this.daemonUp);
  }

  list(kind: CrDockerKind, labels: Readonly<Record<string, string>>): Promise<CrDockerObject[]> {
    if (!this.daemonUp) return Promise.reject(new Error('Cannot connect to the Docker daemon'));
    const wanted = Object.entries(labels);
    return Promise.resolve(
      [...this.objects.values()].filter(
        (o) =>
          o.kind === kind &&
          wanted.every(([k, v]) => new Map(Object.entries(o.labels)).get(k) === v),
      ),
    );
  }

  async remove(object: Pick<CrDockerObject, 'kind' | 'id' | 'name'>): Promise<void> {
    await this.beforeRemove?.(object);
    if (!this.daemonUp) throw new Error('Cannot connect to the Docker daemon');
    if (this.failRemove.has(object.id)) throw new Error(`docker refused to remove ${object.id}`);
    const existing = this.objects.get(key(object.kind, object.id));
    if (existing === undefined) return;
    this.objects.delete(key(object.kind, object.id));
    this.removed.push(existing);
  }
}
