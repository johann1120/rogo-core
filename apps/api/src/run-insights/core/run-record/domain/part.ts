// A part of a run record (_plans/cr-retro/run-analysis-service.md, "The run record"): stored
// once, by the SHA-256 of its bytes, and shared by every record that holds it. A `json` part
// stays queryable; a `gzip` part (a transcript, a git bundle, a workflow history, log lines) is
// compressed bytes. The digest is always over the UNCOMPRESSED bytes, so the same content is the
// same part whatever the compressor did.

import { gunzipSync, gzipSync } from 'node:zlib';

import { canonicalJson, sha256 } from '../../../../shared/core/domain/content-digest.js';

export { canonicalJson, sha256 } from '../../../../shared/core/domain/content-digest.js';

export type PartEncoding = 'json' | 'gzip';

// A part as written: its digest, kind and body.
export interface NewPart {
  digest: string;
  kind: string;
  encoding: PartEncoding;
  // The uncompressed size.
  bytes: number;
  // `json` parts.
  json?: unknown;
  // `gzip` parts: the compressed bytes.
  blob?: Uint8Array;
}

// A part as read back. A purged part keeps its digest, kind and size; its body is gone.
export interface StoredPart {
  digest: string;
  kind: string;
  encoding: PartEncoding;
  bytes: number;
  createdAt: Date;
  json: unknown;
  blob: Uint8Array | null;
  purged: { at: Date; reason: string } | null;
}

export function jsonPart(kind: string, value: unknown): NewPart {
  const text = canonicalJson(value);
  return {
    digest: sha256(text),
    kind,
    encoding: 'json',
    bytes: Buffer.byteLength(text, 'utf8'),
    json: JSON.parse(text) as unknown,
  };
}

export function blobPart(kind: string, content: Uint8Array): NewPart {
  return {
    digest: sha256(content),
    kind,
    encoding: 'gzip',
    bytes: content.byteLength,
    blob: gzipSync(content),
  };
}

// The uncompressed bytes of a `gzip` part; null for a `json` part or a purged one.
export function contentOf(part: Pick<StoredPart, 'encoding' | 'blob'>): Buffer | null {
  if (part.encoding !== 'gzip' || part.blob === null) return null;
  return gunzipSync(part.blob);
}
