// The Run Recorder on fakes (_plans/cr-retro/run-analysis-service.md, phase 4): idempotence,
// gaps, dedup by digest, capture-ready, snapshots that never write a capture, seals that wait for
// a closing workflow, a deleted CR sealed from its identity, the sweeper catching a lost event,
// and the outbox delivering after a crash between seal and publish.

import pino from 'pino';
import { beforeEach, describe, expect, it } from 'vitest';

import type { WorkflowEvent } from '../../../src/change-requests/core/domain/workflow.js';
import { RUN_RECORD_LOG_RETENTION_HOURS } from '../../../src/platform/core/domain/settings/run-record.js';
import { expectedGap } from '../../../src/run-insights/core/run-record/assemble/assembler.js';
import { defaultAssemblers } from '../../../src/run-insights/core/run-record/assemble/index.js';
import { contentOf } from '../../../src/run-insights/core/run-record/domain/part.js';
import type {
  AttemptKey,
  AttemptRows,
  CrRows,
  JsonRow,
  ReviewRows,
  WorkflowEventRows,
} from '../../../src/run-insights/core/run-record/domain/sources.js';
import { FakeRunRecordWork } from '../../../src/run-insights/core/run-record/ports/__fakes__/FakeRunRecordWork.js';
import { InMemoryRunRecordStore } from '../../../src/run-insights/core/run-record/ports/__fakes__/InMemoryRunRecordStore.js';
import type {
  TranscriptRead,
  TranscriptSource,
} from '../../../src/run-insights/core/run-record/ports/HarnessTranscripts.port.js';
import type { BundleRange } from '../../../src/run-insights/core/run-record/ports/RunCodeArchive.port.js';
import type {
  RunLogQuery,
  RunLogs,
} from '../../../src/run-insights/core/run-record/ports/RunLogSource.port.js';
import type {
  HistoryRun,
  WorkflowHistory,
} from '../../../src/run-insights/core/run-record/ports/WorkflowHistorySource.port.js';
import {
  MAX_CAPTURE_TRIES,
  RunRecorder,
  SEAL_WAIT_MS,
} from '../../../src/run-insights/core/run-record/RunRecorder.js';
import { relayOutbox, sweepOnce } from '../../../src/run-insights/core/run-record/sweep.js';
import { RunRecorderConsumer } from '../../../src/run-insights/infrastructure/events/run-record/RunRecorderConsumer.js';

const CR = '00000000-0000-4000-8000-0000000000c1';
const REPO = '00000000-0000-4000-8000-0000000000e1';
const SINCE = new Date('2026-10-01T00:00:00.000Z');
const STARTED = new Date('2026-10-02T00:00:00.000Z');
// A credential's shape, not a credential.
const TOKEN_SHAPED = `ghs_${'A'.repeat(36)}`;
// Every line the recorder logs, parsed: `run_record.sealed` names its gaps (6.6).
const logged: Record<string, unknown>[] = [];
const logger = pino(
  { level: 'info' },
  {
    write: (line: string) => {
      logged.push(JSON.parse(line) as Record<string, unknown>);
    },
  },
);

class Clock {
  at = new Date('2026-10-03T00:00:00.000Z');
  now = (): Date => this.at;
  advance(ms: number): void {
    this.at = new Date(this.at.getTime() + ms);
  }
}

// Rogo's rows, as a test sets them.
class Sources {
  readonly attempts = new Map<string, AttemptRows>();
  cr: CrRows | null = crRows('completed');
  events: WorkflowEventRows = { rows: [{ eventType: 'cr.workflow.completed' }], hasTerminal: true };

  attempt(id: string): Promise<AttemptRows | null> {
    return Promise.resolve(this.attempts.get(id) ?? null);
  }
  attemptsOf(): Promise<AttemptKey[]> {
    return Promise.resolve(
      [...this.attempts.values()].map((a) => ({
        activityRecordId: a.activityRecordId,
        attemptNumber: a.attemptNumber,
        captureReady: a.captureReadyAt !== null,
      })),
    );
  }
  changeRequest(): Promise<CrRows | null> {
    return Promise.resolve(this.cr);
  }
  phases(): Promise<JsonRow[]> {
    return Promise.resolve([{ phaseNumber: 1 }]);
  }
  redoRequests(): Promise<JsonRow[]> {
    return Promise.resolve([]);
  }
  eventsOf = (): Promise<WorkflowEventRows> => Promise.resolve(this.events);
  intakeOf(): Promise<JsonRow | null> {
    return Promise.resolve(null);
  }
  workOf(): Promise<JsonRow> {
    return Promise.resolve({ links: [] });
  }
  askedDuring(): Promise<JsonRow[]> {
    return Promise.resolve([]);
  }
  reviews: ReviewRows = { threads: [], followUps: [] };
  reviewsOf(): Promise<ReviewRows> {
    return Promise.resolve(this.reviews);
  }
}

class Transcripts {
  readonly files = new Map<string, string>();
  readonly asked: TranscriptSource[] = [];
  read(source: TranscriptSource): Promise<TranscriptRead> {
    this.asked.push(source);
    const { path } = source;
    const text = this.files.get(path);
    if (text === undefined) return Promise.resolve({ found: false });
    return Promise.resolve({
      found: true,
      files: [{ path, relative: path.split('/').at(-1) ?? path, content: Buffer.from(text) }],
      tooLarge: [],
    });
  }
}

class Archive {
  failures = 0;
  readonly bundled: BundleRange[] = [];
  bundle(_repo: string, range: BundleRange): Promise<Uint8Array | 'empty'> {
    if (this.failures > 0) {
      this.failures -= 1;
      return Promise.reject(new Error('git: the clone is busy'));
    }
    this.bundled.push(range);
    return Promise.resolve(Buffer.from(`bundle ${range.from ?? ''}..${range.to}`));
  }
  redoHeads(): Promise<{ ref: string; sha: string }[]> {
    return Promise.resolve([]);
  }
  readFile(): Promise<string | null> {
    return Promise.resolve('# requirements\n');
  }
}

class History {
  state: WorkflowHistory = { state: 'closed', json: Buffer.from('{"events":[]}') };
  readonly runs: HistoryRun[] = [];
  history(_changeRequestId: string, run: HistoryRun): Promise<WorkflowHistory> {
    this.runs.push(run);
    return Promise.resolve(this.state);
  }
}

class Logs {
  readonly queries: RunLogQuery[] = [];
  warnAndErrorLines(query: RunLogQuery): Promise<RunLogs> {
    this.queries.push(query);
    return Promise.resolve({ available: true, lines: ['{"level":"warn"}'], truncated: false });
  }
}

// `run-record.logRetentionHours` as the setting would answer it; a spec sets the stack's value.
class LogRetention {
  hours = RUN_RECORD_LOG_RETENTION_HOURS.default;
  ms = (): Promise<number> => Promise.resolve(this.hours * 3_600_000);
}

function crRows(
  status: string,
  endedAt: Date | null = new Date('2026-10-02T12:00:00.000Z'),
): CrRows {
  return {
    changeRequestId: CR,
    crNumber: 12,
    repositoryId: REPO,
    customerId: '00000000-0000-4000-8000-0000000000a1',
    status,
    startedAt: STARTED,
    endedAt: status === 'completed' ? endedAt : null,
    baseSha: 'base',
    prUrl: null,
    targetBranch: 'main',
    requirementsPath: 'docs/cr-12/requirements.md',
    row: { id: CR, status },
    org: { name: 'repo' },
  };
}

function attemptRows(id: string, over: Partial<AttemptRows> = {}): AttemptRows {
  return {
    activityRecordId: id,
    attemptNumber: 1,
    changeRequestId: CR,
    activityType: 'developer',
    status: 'success',
    mode: 'headless',
    captureReadyAt: new Date('2026-10-02T01:00:00.000Z'),
    headAtStart: 'h0',
    deliveredSha: 'h1',
    deploySha: 'sha-1',
    correlationId: `corr-${id}`,
    startedAt: new Date('2026-10-02T00:30:00.000Z'),
    repositoryId: REPO,
    crNumber: 12,
    crStartedAt: STARTED,
    targetBranch: 'main',
    record: { id },
    sessions: [
      {
        id: `s-${id}`,
        harness: 'claude_code',
        providerSessionId: `sdk-${id}`,
        transcriptFiles: [`/h/${id}.jsonl`],
        row: { id: `s-${id}` },
      },
    ],
    modelRequests: [],
    turns: [],
    comments: [],
    tickets: [],
    ...over,
  };
}

describe('the Run Recorder', () => {
  let store: InMemoryRunRecordStore;
  let sources: Sources;
  let transcripts: Transcripts;
  let archive: Archive;
  let history: History;
  let logs: Logs;
  let retention: LogRetention;
  let clock: Clock;
  let recorder: RunRecorder;
  let ids = 0;

  beforeEach(() => {
    logged.length = 0;
    clock = new Clock();
    store = new InMemoryRunRecordStore(SINCE, clock.now);
    sources = new Sources();
    transcripts = new Transcripts();
    archive = new Archive();
    history = new History();
    logs = new Logs();
    retention = new LogRetention();
    const asEvents = { events: sources.eventsOf };
    recorder = new RunRecorder({
      writer: store,
      ledger: store,
      attempts: sources,
      changeRequests: sources,
      assemblers: defaultAssemblers({
        transcripts,
        code: archive,
        changeRequests: sources,
        events: asEvents,
        intake: sources,
        work: sources,
        asked: sources,
        reviews: sources,
        history,
        logs,
        logRetentionMs: retention.ms,
        now: clock.now,
      }),
      logger,
      now: clock.now,
      newId: () => {
        ids += 1;
        return `00000000-0000-4000-8000-${String(ids).padStart(12, '0')}`;
      },
    });
  });

  // 6.6 (_plans/failure-logging-and-diagnosis.md): the sealed line names at most 20 gaps and
  // counts the rest, so one record with many gaps cannot make an unbounded log line.
  it('run_record.sealed names the first 20 gaps and counts the rest', async () => {
    const many = Array.from({ length: 23 }, (_, i) =>
      expectedGap(`role-${String(i)}`, 'many', 'missing', 'detail is not logged'),
    );
    const capped = new RunRecorder({
      writer: store,
      ledger: store,
      attempts: sources,
      changeRequests: sources,
      assemblers: defaultAssemblers({
        transcripts,
        code: archive,
        changeRequests: sources,
        events: { events: sources.eventsOf },
        intake: sources,
        work: sources,
        asked: sources,
        reviews: sources,
        history,
        logs,
        logRetentionMs: retention.ms,
        now: clock.now,
      }).registerCr({
        kind: 'many',
        assemble: () => Promise.resolve({ parts: [], gaps: many }),
      }),
      logger,
      now: clock.now,
      newId: () => {
        ids += 1;
        return `00000000-0000-4000-8000-${String(ids).padStart(12, '0')}`;
      },
    });
    sources.attempts.set('a1', attemptRows('a1'));
    transcripts.files.set('/h/a1.jsonl', '{}');
    const sealed = await capped.seal(CR);
    const gaps = sealed.status === 'sealed' ? sealed.gaps : [];
    expect(gaps).toHaveLength(23);
    const line = logged.find((l) => l['msg'] === 'run_record.sealed');
    expect(line).toMatchObject({ changeRequestId: CR, gaps: 23, gapsNotListed: 3 });
    // The manifest's first 20, in its order; role, kind and reason only (no detail, no expected).
    expect(line?.['gapList']).toEqual(
      gaps.slice(0, 20).map(({ role, kind, reason }) => ({ role, kind, reason })),
    );
  });

  it('run_record.sealed with no gaps: an empty list, nothing left unlisted', async () => {
    expect(await sealedGaps()).toEqual([]);
    const line = logged.find((l) => l['msg'] === 'run_record.sealed');
    expect(line).toMatchObject({ gaps: 0, gapList: [] });
    expect(line).not.toHaveProperty('gapsNotListed');
  });

  // Seals the CR with one ready attempt and returns the record's gaps.
  async function sealedGaps(): Promise<unknown[]> {
    sources.attempts.set('a1', attemptRows('a1'));
    transcripts.files.set('/h/a1.jsonl', '{}');
    const sealed = await recorder.seal(CR);
    expect(sealed.status).toBe('sealed');
    return sealed.status === 'sealed' ? sealed.gaps : [];
  }

  describe('captureAttempt', () => {
    it('captures the rows, the scrubbed transcript and the code bundle, once', async () => {
      sources.attempts.set('a1', attemptRows('a1'));
      transcripts.files.set('/h/a1.jsonl', JSON.stringify({ text: `token ${TOKEN_SHAPED}` }));
      expect(await recorder.captureAttempt('a1')).toBe('captured');
      const capture = await store.captureOf('a1', 1);
      expect(capture?.state).toBe('final');
      expect(capture?.parts.map((p) => p.role).toSorted((a, b) => a.localeCompare(b))).toEqual([
        'attempts/a1#1',
        'code/a1#1',
        'transcripts/a1#1/s-a1/a1.jsonl',
      ]);
      const transcript = capture?.parts.find((p) => p.kind === 'transcript');
      const stored = transcript === undefined ? null : await store.part(transcript.digest);
      const text = stored === null ? '' : (contentOf(stored)?.toString('utf8') ?? '');
      expect(text).toContain('[REDACTED]');
      expect(text).not.toContain(TOKEN_SHAPED);
      expect(archive.bundled).toEqual([{ from: 'h0', to: 'h1', exclude: ['main'] }]);
      // Idempotent: a second call changes nothing.
      expect(await recorder.captureAttempt('a1')).toBe('already');
      expect(archive.bundled).toHaveLength(1);
    });

    it('stores a part two attempts share once', async () => {
      sources.attempts.set('a1', attemptRows('a1', { deliveredSha: 'h0' }));
      transcripts.files.set('/h/a1.jsonl', '{"same":true}');
      await recorder.captureAttempt('a1');
      const before = store.storedParts.size;
      // Another record with the same rows and transcript: the same bytes, the same digests.
      sources.attempts.set('a3', {
        ...attemptRows('a1', { deliveredSha: 'h0' }),
        activityRecordId: 'a3',
      });
      expect(await recorder.captureAttempt('a3')).toBe('captured');
      expect(store.storedParts.size).toBe(before);
      expect((await store.captureOf('a3', 1))?.parts.map((p) => p.digest)).toEqual(
        (await store.captureOf('a1', 1))?.parts.map((p) => p.digest),
      );
    });

    it('captures nothing before the attempt is capture-ready', async () => {
      sources.attempts.set('a1', attemptRows('a1', { captureReadyAt: null, deliveredSha: null }));
      expect(await recorder.captureAttempt('a1')).toBe('not_ready');
      expect(await store.captureOf('a1', 1)).toBeNull();
      // Delivery lands; the executor stamps it ready; the next capture has it all.
      sources.attempts.set('a1', attemptRows('a1'));
      transcripts.files.set('/h/a1.jsonl', '{}');
      expect(await recorder.captureAttempt('a1')).toBe('captured');
      expect((await store.captureOf('a1', 1))?.parts.some((p) => p.kind === 'code')).toBe(true);
    });

    it('records nothing for a CR started before the cutoff', async () => {
      sources.attempts.set(
        'a1',
        attemptRows('a1', { crStartedAt: new Date('2026-09-01T00:00:00.000Z') }),
      );
      expect(await recorder.captureAttempt('a1')).toBe('before_cutoff');
      expect(store.captures.size).toBe(0);
    });

    it('retries a transient failure, then writes it final with its gap', async () => {
      sources.attempts.set('a1', attemptRows('a1'));
      transcripts.files.set('/h/a1.jsonl', '{}');
      archive.failures = MAX_CAPTURE_TRIES;
      for (let i = 1; i < MAX_CAPTURE_TRIES; i++) {
        expect(await recorder.captureAttempt('a1')).toBe('incomplete');
      }
      expect(await recorder.captureAttempt('a1')).toBe('captured');
      const capture = await store.captureOf('a1', 1);
      expect(capture).toMatchObject({ state: 'final', tries: MAX_CAPTURE_TRIES });
      expect(capture?.gaps).toEqual([
        expect.objectContaining({ role: 'code/a1#1', reason: 'unbundled', expected: false }),
      ]);
    });

    it('names the expected gap of a step a person ran in their own editor', async () => {
      sources.attempts.set(
        'a1',
        attemptRows('a1', { sessions: [], mode: 'user_session', deliveredSha: null }),
      );
      await recorder.captureAttempt('a1');
      expect((await store.captureOf('a1', 1))?.gaps).toEqual([
        expect.objectContaining({ reason: 'user_session', expected: true }),
      ]);
    });
  });

  describe('snapshot', () => {
    it('never writes a capture, and the attempt is still captured when it ends', async () => {
      sources.cr = crRows('implementation');
      sources.attempts.set('a1', attemptRows('a1', { captureReadyAt: null, deliveredSha: null }));
      transcripts.files.set('/h/a1.jsonl', '{"partial":true}');
      const snap = await recorder.snapshot(CR);
      expect(snap).not.toBeNull();
      expect(store.captures.size).toBe(0);
      expect((await store.latestSnapshotOf(CR))?.id).toBe(snap?.recordId);
      expect(
        store.records.get(snap?.recordId ?? '')?.refs.some((r) => r.role === 'attempts/a1#1'),
      ).toBe(true);
      // The attempt ends.
      sources.attempts.set('a1', attemptRows('a1'));
      transcripts.files.set('/h/a1.jsonl', '{"partial":true}\n{"done":true}');
      expect(await recorder.captureAttempt('a1')).toBe('captured');
    });

    it('reuses a final capture', async () => {
      sources.cr = crRows('implementation');
      sources.attempts.set('a1', attemptRows('a1'));
      transcripts.files.set('/h/a1.jsonl', '{}');
      await recorder.captureAttempt('a1');
      const captured = await store.captureOf('a1', 1);
      const snap = await recorder.snapshot(CR);
      const refs = store.records.get(snap?.recordId ?? '')?.refs ?? [];
      for (const part of captured?.parts ?? []) expect(refs).toContainEqual(part);
    });
  });

  describe('seal', () => {
    it('waits for a CR to end', async () => {
      sources.cr = crRows('implementation');
      expect(await recorder.seal(CR)).toEqual({ status: 'not_ended' });
    });

    it('captures every ready attempt and writes the final record with its outbox row', async () => {
      sources.attempts.set('a1', attemptRows('a1'));
      transcripts.files.set('/h/a1.jsonl', '{}');
      const sealed = await recorder.seal(CR);
      expect(sealed.status).toBe('sealed');
      const recordId = sealed.status === 'sealed' ? sealed.recordId : '';
      const record = await store.record(recordId);
      expect(
        record?.manifest.parts.map((p) => p.role).toSorted((a, b) => a.localeCompare(b)),
      ).toEqual([
        'attempts/a1#1',
        'code/a1#1',
        'cr',
        'events',
        'logs',
        'phases',
        'redos',
        'review-threads',
        'transcripts/a1#1/s-a1/a1.jsonl',
        'work',
        'workflow_history',
      ]);
      expect(record?.manifest.gaps).toEqual([]);
      expect(record?.manifest.rogoShas).toEqual([{ activityRecordId: 'a1', deploySha: 'sha-1' }]);
      expect(record?.manifest.codeRefs).toMatchObject({ base: 'base', finalHead: 'h1' });
      expect((await store.undelivered(10)).map((n) => n.recordId)).toEqual([recordId]);
      expect(await recorder.seal(CR)).toEqual({ status: 'already', recordId });
    });

    // _plans/one-redo-always-available.md 1.8: a redone CR ends more than once; each run it ends
    // gets its own final record, its history read from that run, and the latest is its own.
    it('seals a final record per run a redone CR ends, each with its own run history', async () => {
      sources.attempts.set('a1', attemptRows('a1'));
      transcripts.files.set('/h/a1.jsonl', '{}');
      sources.cr = { ...crRows('failed'), generation: 0 };
      const first = await recorder.seal(CR, { generation: 0, runId: 'run-a', outcome: 'failed' });
      expect(first.status).toBe('sealed');
      const firstId = first.status === 'sealed' ? first.recordId : '';

      // Redone: generation 1 runs and completes.
      sources.cr = { ...crRows('completed'), generation: 1 };
      const second = await recorder.seal(CR, {
        generation: 1,
        runId: 'run-b',
        outcome: 'completed',
      });
      expect(second.status).toBe('sealed');
      const secondId = second.status === 'sealed' ? second.recordId : '';
      expect(secondId).not.toBe(firstId);

      expect(history.runs).toEqual([
        { generation: 0, runId: 'run-a' },
        { generation: 1, runId: 'run-b' },
      ]);
      expect(await store.finalRecordOf(CR, 0)).toBe(firstId);
      expect(await store.finalRecordOf(CR, 1)).toBe(secondId);
      // Without a generation: the latest run's.
      expect(await store.finalRecordOf(CR)).toBe(secondId);
      // A repeat of either seal changes nothing.
      expect(await recorder.seal(CR, { generation: 0 })).toEqual({
        status: 'already',
        recordId: firstId,
      });
      expect(await recorder.seal(CR, { generation: 1 })).toEqual({
        status: 'already',
        recordId: secondId,
      });
    });

    it('does not seal a generation that has not run yet', async () => {
      sources.cr = { ...crRows('completed'), generation: 0 };
      expect(await recorder.seal(CR, { generation: 1 })).toEqual({ status: 'not_ended' });
    });

    it('waits for the workflow to close, then records the gap', async () => {
      sources.attempts.set('a1', attemptRows('a1', { deliveredSha: null }));
      transcripts.files.set('/h/a1.jsonl', '{}');
      history.state = { state: 'open' };
      clock.at = new Date('2026-10-02T12:05:00.000Z');
      expect(await recorder.seal(CR)).toEqual({
        status: 'not_ready',
        reason: 'the workflow is not closed yet',
      });
      clock.advance(SEAL_WAIT_MS);
      const sealed = await recorder.seal(CR);
      expect(sealed.status === 'sealed' ? sealed.gaps : []).toEqual([
        expect.objectContaining({
          role: 'workflow_history',
          reason: 'still_open',
          expected: false,
        }),
      ]);
    });

    it('waits for the archiver to pass the terminal event', async () => {
      sources.events = { rows: [], hasTerminal: false };
      clock.at = new Date('2026-10-02T12:01:00.000Z');
      expect((await recorder.seal(CR)).status).toBe('not_ready');
    });

    it('seals a deleted CR from its identity and its captures', async () => {
      sources.cr = crRows('implementation');
      await recorder.noteIdentity(CR);
      sources.attempts.set('a1', attemptRows('a1'));
      transcripts.files.set('/h/a1.jsonl', '{}');
      await recorder.captureAttempt('a1');
      // The CR is deleted: its rows go, the trigger keeps its trail.
      sources.cr = null;
      sources.attempts.clear();
      const identity = await store.identityOf(CR);
      if (identity === null) throw new Error('identity not noted');
      store.noteDeleted({ ...identity, row: { id: CR, title: 'gone' } });
      const sealed = await recorder.seal(CR);
      expect(sealed.status).toBe('sealed');
      const record = await store.record(sealed.status === 'sealed' ? sealed.recordId : '');
      expect(record?.crNumber).toBe(12);
      expect(record?.manifest.parts.some((p) => p.role === 'attempts/a1#1')).toBe(true);
      expect(record?.manifest.gaps).toContainEqual(
        expect.objectContaining({ reason: 'cr_deleted' }),
      );
    });

    describe("the logs part, inside the stack's Loki retention (box-disk-maintenance 6.5)", () => {
      // The attempt started 2026-10-02T00:30; four days later its first lines are past 72 h.
      const FOUR_DAYS_LATER = new Date('2026-10-06T00:30:00.000Z');

      it('marks the retention gap with the window it has, the setting at 72 h', async () => {
        retention.hours = 72;
        clock.at = FOUR_DAYS_LATER;
        expect(await sealedGaps()).toEqual([
          {
            role: 'logs',
            kind: 'logs',
            reason: 'retention',
            expected: true,
            detail: 'lines older than 3 days are gone',
          },
        ]);
        // Loki is asked only for what it still holds.
        expect(logs.queries.at(-1)?.from).toEqual(new Date('2026-10-03T00:30:00.000Z'));
        // 6.1: the CR id is asked for beside the attempts' correlation ids.
        expect(logs.queries.at(-1)?.changeRequestId).toBe(CR);
        // 6.6: the sealed line names each gap's role, kind and reason, not only their count.
        expect(logged.filter((l) => l['msg'] === 'run_record.sealed')).toEqual([
          expect.objectContaining({
            changeRequestId: CR,
            gaps: 1,
            gapList: [{ role: 'logs', kind: 'logs', reason: 'retention' }],
          }),
        ]);
      });

      it('marks no gap for the same run under the default 30 days', async () => {
        expect(retention.hours).toBe(720);
        clock.at = FOUR_DAYS_LATER;
        expect(await sealedGaps()).toEqual([]);
        expect(logs.queries.at(-1)?.from).toEqual(new Date('2026-10-02T00:30:00.000Z'));
      });

      it('says a window that is not whole days in hours', async () => {
        retention.hours = 36;
        clock.at = FOUR_DAYS_LATER;
        expect(await sealedGaps()).toContainEqual(
          expect.objectContaining({
            reason: 'retention',
            detail: 'lines older than 36 hours are gone',
          }),
        );
      });
    });

    it('never seals a CR it has no trace of', async () => {
      sources.cr = null;
      expect(await recorder.seal(CR)).toEqual({ status: 'unknown' });
    });
  });

  describe('the sweeper and the outbox', () => {
    it('captures and seals what the consumer missed, and relays the notice', async () => {
      sources.attempts.set('a1', attemptRows('a1'));
      transcripts.files.set('/h/a1.jsonl', '{}');
      const work = new FakeRunRecordWork();
      work.identities = [CR];
      work.attempts = [{ activityRecordId: 'a1', attemptNumber: 1, changeRequestId: CR }];
      work.seals = [CR];
      const published: WorkflowEvent[] = [];
      const report = await sweepOnce({
        work,
        recorder,
        outbox: store,
        publish: (event) => {
          published.push(event);
          return Promise.resolve();
        },
        logger,
      });
      expect(report).toEqual({ identities: 1, captured: 1, sealed: 1, relayed: 1 });
      expect(published).toEqual([
        expect.objectContaining({ type: 'cr.run_record.sealed', changeRequestId: CR }),
      ]);
      expect(await store.undelivered(10)).toEqual([]);
    });

    it('delivers a notice a crash left behind, and keeps a failed one for the next pass', async () => {
      sources.attempts.set('a1', attemptRows('a1'));
      transcripts.files.set('/h/a1.jsonl', '{}');
      await recorder.seal(CR);
      const failing = {
        outbox: store,
        logger,
        publish: () => Promise.reject(new Error('redis down')),
      };
      expect(await relayOutbox(failing)).toBe(0);
      expect(await store.undelivered(10)).toHaveLength(1);
      const sent: WorkflowEvent[] = [];
      const ok = {
        outbox: store,
        logger,
        publish: (event: WorkflowEvent) => {
          sent.push(event);
          return Promise.resolve();
        },
      };
      expect(await relayOutbox(ok)).toBe(1);
      expect(sent[0]?.eventId).toMatch(/^run-record:/);
    });
  });

  describe('the consumer', () => {
    it('captures on completion, seals on the workflow end, and never throws', async () => {
      sources.attempts.set('a1', attemptRows('a1'));
      transcripts.files.set('/h/a1.jsonl', '{}');
      const sent: WorkflowEvent[] = [];
      const consumer = new RunRecorderConsumer(recorder, {
        outbox: store,
        logger,
        publish: (event) => {
          sent.push(event);
          return Promise.resolve();
        },
      });
      const base = {
        correlationId: 'c',
        changeRequestId: CR,
        occurredAt: clock.now().toISOString(),
      };
      await consumer.consume({
        ...base,
        type: 'cr.activity.completed',
        data: { activityRecordId: 'a1', status: 'success' },
      });
      expect((await store.captureOf('a1', 1))?.state).toBe('final');
      await consumer.consume({ ...base, type: 'cr.workflow.completed', data: {} });
      expect(await store.finalRecordOf(CR)).not.toBeNull();
      expect(sent.map((e) => e.type)).toEqual(['cr.run_record.sealed']);
      // A failing recorder is logged, never thrown: the sweeper makes it complete.
      const broken = new RunRecorderConsumer(
        {
          captureAttempt: () => Promise.reject(new Error('db down')),
          seal: () => Promise.reject(new Error('db down')),
          noteIdentity: () => Promise.reject(new Error('db down')),
        },
        { outbox: store, logger, publish: () => Promise.resolve() },
      );
      await expect(
        broken.consume({
          ...base,
          type: 'cr.activity.completed',
          data: { activityRecordId: 'a1', status: 'failed' },
        }),
      ).resolves.toBeUndefined();
    });
  });
});
