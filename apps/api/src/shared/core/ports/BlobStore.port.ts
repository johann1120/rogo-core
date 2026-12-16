// Mutable content, addressed by its digest within its owning domain. A domain purge cannot
// remove another domain's bytes. Transactions are supplied only by infrastructure callers;
// the port never names a database client.
export type BlobJson = null | boolean | number | string | BlobJson[] | { [key: string]: BlobJson };
export type BlobValue = Uint8Array | BlobJson;

export interface BlobOwner {
  readonly kind: string;
  readonly id: string;
}

export interface BlobStat {
  readonly scope: string;
  readonly digest: string;
  readonly kind: string;
  readonly encoding: 'json' | 'gzip' | 'identity';
  readonly bytes: number;
  readonly createdAt: Date;
}

export interface StoredBlob extends BlobStat {
  // Bytes are returned uncompressed. Canonicalize JSON when its byte ordering matters.
  readonly value: BlobValue;
}

export interface IBlobStore<Transaction = unknown> {
  // The digest is SHA-256 of bytes, or of canonical JSON, before compression. A repeated put
  // preserves the original blob, including its kind and creation time; invalid digests fail.
  put(scope: string, digest: string, value: BlobValue, kind: string): Promise<void>;
  get(scope: string, digest: string): Promise<StoredBlob | null>;
  stat(scope: string, digest: string): Promise<BlobStat | null>;
  // A reference commits or rolls back with the owner's write. Several digests can belong to
  // one role (document revisions); retrying one exact reference is idempotent.
  refIn(
    tx: Transaction,
    scope: string,
    owner: BlobOwner,
    role: string,
    digest: string,
  ): Promise<void>;
  // Omitted role/digest removes every reference of that owner, for reset or deletion.
  unref(scope: string, owner: BlobOwner, role?: string, digest?: string): Promise<void>;
  // False when missing or still referenced, including a concurrent reference writer.
  delete(scope: string, digest: string): Promise<boolean>;
}
