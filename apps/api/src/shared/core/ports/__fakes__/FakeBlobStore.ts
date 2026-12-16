import { canonicalJson, sha256 } from '../../domain/content-digest.js';
import type { BlobOwner, BlobStat, BlobValue, IBlobStore, StoredBlob } from '../BlobStore.port.js';

interface Ref {
  scope: string;
  owner: BlobOwner;
  role: string;
  digest: string;
}

export class FakeBlobTransaction {
  readonly pending = new Map<string, Ref>();
  readonly finished: Promise<void>;
  private finish!: () => void;

  constructor() {
    this.finished = new Promise<void>((resolve) => {
      this.finish = resolve;
    });
  }

  close(): void {
    this.finish();
  }
}

export class FakeBlobStore implements IBlobStore<FakeBlobTransaction> {
  private readonly blobs = new Map<string, StoredBlob>();
  private readonly refs = new Map<string, Ref>();
  private readonly transactions = new Set<FakeBlobTransaction>();

  put(scope: string, digest: string, value: BlobValue, kind: string): Promise<void> {
    const binary = value instanceof Uint8Array;
    const content = binary ? value : canonicalJson(value);
    if (sha256(content) !== digest)
      return Promise.reject(new Error('Blob digest does not match its content'));
    const key = blobKey(scope, digest);
    if (!this.blobs.has(key))
      this.blobs.set(key, {
        scope,
        digest,
        kind,
        encoding: binary ? 'gzip' : 'json',
        bytes: binary ? value.byteLength : Buffer.byteLength(content),
        createdAt: new Date(),
        value: copyValue(value),
      });
    return Promise.resolve();
  }

  get(scope: string, digest: string): Promise<StoredBlob | null> {
    const row = this.blobs.get(blobKey(scope, digest));
    return Promise.resolve(
      row === undefined
        ? null
        : { ...row, createdAt: new Date(row.createdAt), value: copyValue(row.value) },
    );
  }

  async stat(scope: string, digest: string): Promise<BlobStat | null> {
    const row = await this.get(scope, digest);
    if (row === null) return null;
    return {
      scope: row.scope,
      digest: row.digest,
      kind: row.kind,
      encoding: row.encoding,
      bytes: row.bytes,
      createdAt: row.createdAt,
    };
  }

  refIn(
    tx: FakeBlobTransaction,
    scope: string,
    owner: BlobOwner,
    role: string,
    digest: string,
  ): Promise<void> {
    if (!this.transactions.has(tx))
      return Promise.reject(new Error('Blob transaction is not active'));
    if (!this.blobs.has(blobKey(scope, digest)))
      return Promise.reject(new Error('Referenced blob does not exist'));
    const ref = { scope, owner: { ...owner }, role, digest };
    tx.pending.set(refKey(ref), ref);
    return Promise.resolve();
  }

  unref(scope: string, owner: BlobOwner, role?: string, digest?: string): Promise<void> {
    for (const [key, ref] of this.refs) {
      if (
        ref.scope === scope &&
        ref.owner.kind === owner.kind &&
        ref.owner.id === owner.id &&
        (role === undefined || ref.role === role) &&
        (digest === undefined || ref.digest === digest)
      )
        this.refs.delete(key);
    }
    return Promise.resolve();
  }

  async delete(scope: string, digest: string): Promise<boolean> {
    // Like the FK's row lock, an uncommitted reference keeps a delete waiting for its outcome.
    let pending = this.pendingReferences(scope, digest);
    // Do not yield on an empty set: a new reference must see the deletion immediately.
    while (pending.length > 0) {
      await Promise.all(pending.map((tx) => tx.finished));
      pending = this.pendingReferences(scope, digest);
    }
    if ([...this.refs.values()].some((ref) => ref.scope === scope && ref.digest === digest))
      return false;
    return this.blobs.delete(blobKey(scope, digest));
  }

  private pendingReferences(scope: string, digest: string): FakeBlobTransaction[] {
    return [...this.transactions].filter((tx) =>
      [...tx.pending.values()].some((ref) => ref.scope === scope && ref.digest === digest),
    );
  }

  // The harness commits staged refs only on success; a thrown owner write discards them.
  async transaction<T>(run: (tx: FakeBlobTransaction) => Promise<T>): Promise<T> {
    const tx = new FakeBlobTransaction();
    this.transactions.add(tx);
    try {
      const result = await run(tx);
      for (const [key, ref] of tx.pending) this.refs.set(key, ref);
      return result;
    } finally {
      this.transactions.delete(tx);
      tx.close();
    }
  }
}

function blobKey(scope: string, digest: string): string {
  return JSON.stringify([scope, digest]);
}
function refKey(ref: Ref): string {
  return JSON.stringify([ref.scope, ref.owner.kind, ref.owner.id, ref.role, ref.digest]);
}
function copyValue(value: BlobValue): BlobValue {
  return value instanceof Uint8Array
    ? new Uint8Array(value)
    : (JSON.parse(canonicalJson(value)) as BlobValue);
}
