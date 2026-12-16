// H2 — CR Capsule format core: canonical (diffable) serialization + content
// hashing. The whole point is that the same logical state serializes
// byte-identically regardless of key order, so two capsules `git diff` cleanly.

import { describe, expect, it } from 'vitest';

import {
  type CapsuleManifest,
  canonicalize,
  capsuleEventDraft,
  capsuleEventOrder,
  contentHash,
  manifestEntry,
  remapClientId,
  verifyCapsuleIntegrity,
} from '../../../src/platform/infrastructure/observability/crCapsule.js';

describe('CR capsule format (H2)', () => {
  it('serializes byte-identically regardless of key order', () => {
    const a = canonicalize({ b: 1, a: { d: 4, c: 3 }, list: [{ y: 2, x: 1 }] });
    const b = canonicalize({ list: [{ x: 1, y: 2 }], a: { c: 3, d: 4 }, b: 1 });
    expect(a).toBe(b);
  });

  it('preserves values and array order', () => {
    expect(canonicalize({ k: [3, 1, 2] })).toBe('{\n  "k": [\n    3,\n    1,\n    2\n  ]\n}');
  });

  it('hashes content stably', () => {
    expect(contentHash('x')).toBe(contentHash('x'));
    expect(contentHash('x')).not.toBe(contentHash('y'));
    expect(contentHash('x')).toMatch(/^sha256:[0-9a-f]{64}$/);
  });

  it('builds a manifest entry with hash + byte length', () => {
    const entry = manifestEntry('db.json', 'hello');
    expect(entry.path).toBe('db.json');
    expect(entry.bytes).toBe(5);
    expect(entry.hash).toBe(contentHash('hello'));
  });

  it('verifies integrity and flags tamper/missing (H3)', () => {
    const manifest: CapsuleManifest = {
      version: 1,
      changeRequestId: 'cr-1',
      crNumber: 1,
      workflowId: null,
      exportedAt: 'T',
      entries: [
        manifestEntry('db.json', 'rows'),
        manifestEntry('redis-events.json', 'events'),
        { path: 'worktree.bundle', hash: 'binary', bytes: 9 },
      ],
    };
    const store = new Map([
      ['db.json', 'rows'],
      ['redis-events.json', 'TAMPERED'],
    ]);
    const results = verifyCapsuleIntegrity(manifest, (p) => store.get(p) ?? null);
    expect(results.find((r) => r.path === 'db.json')?.ok).toBe(true);
    expect(results.find((r) => r.path === 'redis-events.json')).toMatchObject({
      ok: false,
      reason: 'hash mismatch',
    });
    // binary entries are skipped (no content hash), not failed.
    expect(results.find((r) => r.path === 'worktree.bundle')?.ok).toBe(true);
  });

  it('remaps the captured tenant onto a sandbox client (H3/G7)', () => {
    const captured = {
      id: 'cr-1',
      repository: { project: { product: { customer: { id: 'c-1', clientId: 'PROD-CLIENT' } } } },
    };
    const remapped = remapClientId(captured, 'SANDBOX') as typeof captured;
    expect(remapped.repository.project.product.customer.clientId).toBe('SANDBOX');
    // input untouched
    expect(captured.repository.project.product.customer.clientId).toBe('PROD-CLIENT');
  });
});

describe('capsule event restore mapping', () => {
  const event = {
    id: '00000000-0000-4000-8000-000000000001',
    eventId: 'original:event:7',
    eventType: 'cr.state.changed',
    changeRequestId: '00000000-0000-4000-8000-000000000002',
    entityType: 'change_request',
    entityId: '00000000-0000-4000-8000-000000000002',
    correlationId: 'original-correlation',
    userId: 'original-person',
    createdAt: '2026-10-24T10:00:00.000Z',
    eventData: { seq: 7, before: null, nested: { value: 'Ω' } },
    stream: 'cr/original',
    seq: 3,
  };
  it('preserves row identity, event identity, provenance and payload without publishing a restore', () => {
    const restored = capsuleEventDraft(event);
    expect(restored).toEqual({
      id: event.id,
      eventId: event.eventId,
      eventType: event.eventType,
      changeRequestId: event.changeRequestId,
      entityType: event.entityType,
      entityId: event.entityId,
      correlationId: event.correlationId,
      userId: event.userId,
      occurredAt: new Date(event.createdAt),
      eventData: event.eventData,
    });
    expect(restored).not.toHaveProperty('envelope');
    expect(restored).not.toHaveProperty('seq');
  });
  it('retains legacy null event identity and payload under the fixed row id', () => {
    expect(capsuleEventDraft({ ...event, eventId: null, eventData: null })).toMatchObject({
      id: event.id,
      eventId: null,
      eventData: null,
    });
  });
  it('restores captured stream order before timestamp ties and uses a stable legacy order', () => {
    const second = { ...event, id: 'a', seq: 4, createdAt: '2026-10-23T10:00:00.000Z' };
    expect([second, event].toSorted(capsuleEventOrder)).toEqual([event, second]);
    const legacyA = { ...event, stream: undefined, seq: undefined, id: 'a' };
    const legacyB = { ...legacyA, id: 'b' };
    expect([legacyB, legacyA].toSorted(capsuleEventOrder)).toEqual([legacyA, legacyB]);
  });
  it('refuses missing identities and malformed timestamps rather than inventing provenance', () => {
    expect(() => capsuleEventDraft({ ...event, eventId: null, id: '' })).toThrow('no id');
    expect(() => capsuleEventDraft({ ...event, createdAt: 'bad time' })).toThrow('invalid time');
  });
});
