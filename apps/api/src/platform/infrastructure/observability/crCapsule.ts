// H2 — CR Capsule: the diffable, content-addressed format for a change
// request's whole cross-store state (Postgres rows, Redis stream entries,
// Temporal history, the worktree git bundle, + H1 cassettes). The value is in
// being DIFFABLE: stable key-sorted JSON means `git diff` between two capsules
// of the same CR is human-readable. This module is the pure format core —
// canonical serialization, the manifest shape, and content hashing — so it is
// unit-testable; the `cr-capsule` script wires the live stores into it.

import { sha256 } from '../../../shared/core/domain/content-digest.js';
import type { EventLogDraft } from '../../../shared/core/ports/EventLog.port.js';

// Deterministic JSON: object keys sorted recursively so the same logical state
// always serializes byte-identically (the precondition for a meaningful diff).
export function canonicalize(value: unknown): string {
  return JSON.stringify(sortValue(value), null, 2);
}

function sortValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((v) => sortValue(v));
  if (value !== null && typeof value === 'object') {
    // Non-plain objects that define their own JSON form — Date, Prisma's
    // Decimal — must serialize through it. Recursing into their own-enumerable
    // entries instead yields `{}`, which silently drops every timestamp and
    // money column from the capsule.
    const toJson = (value as { toJSON?: unknown }).toJSON;
    if (typeof toJson === 'function') {
      return (toJson as () => unknown).call(value);
    }
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .toSorted(([a], [b]) => a.localeCompare(b))
        .map(([k, v]) => [k, sortValue(v)]),
    );
  }
  return value;
}

export function contentHash(content: string): string {
  return `sha256:${sha256(content)}`;
}

// One file in the capsule tree + the hash of its bytes.
export interface CapsuleEntry {
  path: string;
  hash: string;
  bytes: number;
}

export interface CapsuleManifest {
  version: 1;
  changeRequestId: string;
  crNumber: number | null;
  workflowId: string | null;
  exportedAt: string;
  entries: CapsuleEntry[];
}

export function manifestEntry(path: string, content: string): CapsuleEntry {
  return { path, hash: contentHash(content), bytes: Buffer.byteLength(content, 'utf8') };
}

// H3 — verify a capsule's text entries still hash to what the manifest recorded
// (tamper / corruption check before hydrating). Binary entries (the git bundle)
// carry no content hash, so they're reported as skipped. `readEntry` returns the
// file's bytes-as-utf8, or null if it's missing.
export interface IntegrityResult {
  path: string;
  ok: boolean;
  reason?: string;
}

export function verifyCapsuleIntegrity(
  manifest: CapsuleManifest,
  readEntry: (path: string) => string | null,
): IntegrityResult[] {
  return manifest.entries.map((entry) => {
    if (entry.hash === 'binary') return { path: entry.path, ok: true, reason: 'binary (skipped)' };
    const content = readEntry(entry.path);
    if (content === null) return { path: entry.path, ok: false, reason: 'missing' };
    const actual = contentHash(content);
    return actual === entry.hash
      ? { path: entry.path, ok: true }
      : { path: entry.path, ok: false, reason: 'hash mismatch' };
  });
}

// H3 + G7 — remap the captured CR's tenant onto a sandbox client so an imported
// prod capsule never bleeds a real tenant id into the dev/e2e stack. Pure: walks
// the captured changeRequest object and rewrites the clientId on its customer.
// Returns a new object; the input is untouched.
export function remapClientId(capturedCr: unknown, toClientId: string): unknown {
  if (capturedCr === null || typeof capturedCr !== 'object') return capturedCr;
  const cr = structuredClone(capturedCr) as Record<string, unknown>;
  const repository = cr['repository'] as Record<string, unknown> | undefined;
  const project = repository?.['project'] as Record<string, unknown> | undefined;
  const product = project?.['product'] as Record<string, unknown> | undefined;
  const customer = product?.['customer'] as Record<string, unknown> | undefined;
  if (customer) customer['clientId'] = toClientId;
  return cr;
}

// Preserve a captured event's immutable identity and provenance. Sequence is allocated by the
// destination log; callers append in the captured stream order rather than importing counters.
export function capsuleEventDraft(row: Record<string, unknown>): EventLogDraft {
  const required = (key: string): string => {
    const value = new Map(Object.entries(row)).get(key);
    if (typeof value !== 'string' || value === '') throw new Error(`capsule event has no ${key}`);
    return value;
  };
  const nullable = (key: string): string | null => {
    const value = new Map(Object.entries(row)).get(key);
    return typeof value === 'string' ? value : null;
  };
  const id = required('id');
  const eventId = nullable('eventId');
  const identity = eventId === null ? { id, eventId: null } : { id, eventId };
  const occurredAt = new Date(required('createdAt'));
  if (!Number.isFinite(occurredAt.getTime())) throw new Error('capsule event has an invalid time');
  const data = row['eventData'];
  if (data !== null && (typeof data !== 'object' || Array.isArray(data)))
    throw new Error('capsule event payload is not an object');
  return {
    ...identity,
    eventType: required('eventType'),
    entityType: nullable('entityType'),
    entityId: nullable('entityId'),
    changeRequestId: nullable('changeRequestId'),
    correlationId: nullable('correlationId'),
    userId: nullable('userId'),
    occurredAt,
    eventData: data as Record<string, unknown> | null,
  };
}

export function capsuleEventOrder(a: Record<string, unknown>, b: Record<string, unknown>): number {
  const streamA = typeof a['stream'] === 'string' ? a['stream'] : '';
  const streamB = typeof b['stream'] === 'string' ? b['stream'] : '';
  const streamOrder = streamA.localeCompare(streamB);
  if (streamOrder !== 0) return streamOrder;
  const seqA = typeof a['seq'] === 'number' ? a['seq'] : null;
  const seqB = typeof b['seq'] === 'number' ? b['seq'] : null;
  if (seqA !== null || seqB !== null) {
    const seqOrder = (seqA ?? -1) - (seqB ?? -1);
    if (seqOrder !== 0) return seqOrder;
  }
  const timeA = new Date(String(a['createdAt'])).getTime();
  const timeB = new Date(String(b['createdAt'])).getTime();
  return timeA - timeB || String(a['id']).localeCompare(String(b['id']));
}
