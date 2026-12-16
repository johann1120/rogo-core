// A run record written straight into a store, for the Run Analysis Service's tests
// (_plans/cr-retro/run-analysis-service.md): a CR part, attempt parts, transcripts and events.

import { randomUUID } from 'node:crypto';

import {
  MANIFEST_SCHEMA_VERSION,
  type Manifest,
  manifestDigest,
  type PartRef,
} from '../../src/run-insights/core/run-record/domain/manifest.js';
import {
  blobPart,
  jsonPart,
  type NewPart,
} from '../../src/run-insights/core/run-record/domain/part.js';
import type { InMemoryRunRecordStore } from '../../src/run-insights/core/run-record/ports/__fakes__/InMemoryRunRecordStore.js';

export interface FixtureAttempt {
  id: string;
  activityType: string;
  status?: string;
  startedAt?: string;
  headAtStart?: string | null;
  deliveredSha?: string | null;
  sessionId?: string;
  transcript?: string;
  extra?: Record<string, unknown>;
  // The Rogo build that ran it (`activity_records.deploy_sha`); listed in the manifest's
  // `rogoShas` when given.
  deploySha?: string | null;
}

export interface FixtureRecord {
  crId?: string;
  crNumber?: number;
  customerId: string;
  repositoryId?: string | null;
  attempts?: FixtureAttempt[];
  events?: Record<string, unknown>[];
  base?: string | null;
  // A CR's final record (default) or a snapshot of it, and the CR's status it was made at.
  kind?: 'final' | 'snapshot';
  crStatus?: string;
  // More CR-level parts, as an assembler would add them (the `review-threads` part).
  parts?: { role: string; part: NewPart }[];
  // A record from before the manifest carried `rogoShas`: the field left out.
  withoutRogoShas?: boolean;
}

export async function writeFixtureRecord(
  store: InMemoryRunRecordStore,
  fixture: FixtureRecord,
): Promise<{ recordId: string; crId: string }> {
  const crId = fixture.crId ?? randomUUID();
  const parts: { role: string; part: NewPart }[] = [
    {
      role: 'cr',
      part: jsonPart('cr', {
        row: { id: crId, title: 'Add a probe', status: 'completed' },
        org: { name: 'repo' },
        requirements: '# r',
      }),
    },
    { role: 'events', part: jsonPart('events', { events: fixture.events ?? [] }) },
    ...(fixture.parts ?? []),
  ];
  for (const a of fixture.attempts ?? []) {
    const key = `${a.id}#1`;
    const sessionId = a.sessionId ?? `s-${a.id}`;
    parts.push({
      role: `attempts/${key}`,
      part: jsonPart('attempt', {
        record: {
          id: a.id,
          activityType: a.activityType,
          status: a.status ?? 'success',
          startedAt: a.startedAt ?? '2026-10-02T00:00:00.000Z',
          completedAt: '2026-10-02T00:10:00.000Z',
          headAtStart: a.headAtStart ?? null,
          deliveredSha: a.deliveredSha ?? null,
          ...(a.deploySha !== undefined && { deploySha: a.deploySha }),
          inputData: { stepKey: `${a.activityType}/cycle-1` },
          trigger: { trigger: 'first', cycle: 1 },
          timing: { contextMs: 1000, agentLoopMs: 500_000 },
          ...a.extra,
        },
        sessions: [
          {
            id: sessionId,
            model: 'claude-opus-5-5',
            harness: 'claude_code',
            tokensInput: 100,
            tokensOutput: 20,
            apiCostUsd: '0.5',
          },
        ],
        modelRequests: [],
        turns: [],
        comments: [],
        tickets: [],
      }),
    });
    if (a.transcript !== undefined) {
      parts.push({
        role: `transcripts/${key}/${sessionId}/t.jsonl`,
        part: blobPart('transcript', Buffer.from(a.transcript)),
      });
    }
  }
  await store.putParts(parts.map((p) => p.part));
  const refs: PartRef[] = parts.map((p) => ({
    role: p.role,
    kind: p.part.kind,
    digest: p.part.digest,
  }));
  const manifest: Manifest = {
    schemaVersion: MANIFEST_SCHEMA_VERSION,
    changeRequestId: crId,
    crNumber: fixture.crNumber ?? 12,
    customerId: fixture.customerId,
    repositoryId: fixture.repositoryId ?? null,
    kind: fixture.kind ?? 'final',
    asOf: '2026-10-03T00:00:00.000Z',
    crStatus: fixture.crStatus ?? 'completed',
    parts: refs,
    codeRefs: {
      base: fixture.base ?? null,
      attempts: (fixture.attempts ?? []).map((a) => ({
        activityRecordId: a.id,
        attemptNumber: 1,
        headAtStart: a.headAtStart ?? null,
        deliveredSha: a.deliveredSha ?? null,
      })),
      finalHead: null,
      redoHeads: [],
      prUrl: null,
    },
    rogoShas: (fixture.attempts ?? []).flatMap((a) =>
      a.deploySha === undefined ? [] : [{ activityRecordId: a.id, deploySha: a.deploySha }],
    ),
    gaps: [],
  };
  if (fixture.withoutRogoShas === true) {
    Reflect.deleteProperty(manifest, 'rogoShas');
  }
  const recordId = randomUUID();
  await store.putRecord(
    {
      id: recordId,
      changeRequestId: crId,
      crNumber: manifest.crNumber,
      customerId: fixture.customerId,
      repositoryId: manifest.repositoryId,
      kind: manifest.kind,
      asOf: new Date(manifest.asOf),
      crStatus: manifest.crStatus,
      manifest,
      manifestDigest: manifestDigest(manifest),
      gaps: [],
    },
    refs,
  );
  return { recordId, crId };
}
