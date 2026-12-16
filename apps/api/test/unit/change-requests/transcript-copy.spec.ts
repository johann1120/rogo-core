// one-cr-store 7.3: a run's harness transcript files go into the CR store when the run ends — every
// file of every path the harness reported, a missing path and a file over the cap recorded as such,
// a harness that keeps only its usage copied as usage — once; the sweep copies an ended attempt a
// dead worker left uncopied; and the run record reads the copy, never the harness's files again.

import { describe, expect, it, vi } from 'vitest';

import { sessionFilesOf } from '../../../src/agent-execution/core/domain/execution-profile.js';
import type { RecordedAgentSession } from '../../../src/agent-execution/core/ports/AgentTraceRepository.port.js';
import type {
  HarnessFilesRead,
  HarnessTranscriptFiles,
} from '../../../src/agent-execution/core/ports/HarnessTranscriptFiles.port.js';
import type { ActivityRecordRow } from '../../../src/change-requests/core/domain/activity-record.js';
import {
  copyAttemptTranscripts,
  sweepTranscripts,
  TRANSCRIPT_SWEEP_WINDOW_MS,
  type TranscriptCopyDeps,
} from '../../../src/change-requests/core/transcripts/copy-transcripts.js';
import {
  TRANSCRIPT_SWEEP_LEASE_KEY,
  transcriptSweepPass,
} from '../../../src/change-requests/core/transcripts/transcript-sweep.js';
import { CrStoreHarnessTranscripts } from '../../../src/run-insights/infrastructure/data/store/run-record/CrStoreHarnessTranscripts.js';
import type { ChangeRequest } from '../../../src/shared/core/domain/types.js';
import {
  createFakeCrDocument,
  FakeCrStore,
} from '../../../src/shared/core/ports/__fakes__/FakeCrStore.js';
import { FakeSweepLeases } from '../../../src/shared/core/ports/__fakes__/FakeSweepLeases.js';
import { createInMemoryStore } from '../../../src/shared/core/ports/__fakes__/store.js';

const CR = '00000000-0000-4000-8000-00000000c001';
const NOW = new Date('2026-11-10T12:00:00.000Z');
const ENDED = new Date('2026-11-10T11:00:00.000Z');
const CLAUDE_FILE = '/data/harness/claude_code/projects/-wt-cr-1/sess-1.jsonl';
const CLAUDE_DIR = '/data/harness/claude_code/projects/-wt-cr-1/sess-1';
const GROK_DIR = '/data/harness/grok/sessions/%2Fwt/sess-g';

// The harness's files on disk, as the reader answers them; every read counted.
class Disk implements HarnessTranscriptFiles {
  readonly reads: string[] = [];
  readonly answers = new Map<string, HarnessFilesRead>();
  read(path: string): Promise<HarnessFilesRead> {
    this.reads.push(path);
    return Promise.resolve(this.answers.get(path) ?? { found: false });
  }
}

const bytes = (text: string) => new Uint8Array(Buffer.from(text));

function world() {
  const memory = createInMemoryStore();
  memory.changeRequests.set(CR, { id: CR, repositoryId: 'repo' } as ChangeRequest);
  createFakeCrDocument(memory, CR, { generation: 0, status: 'implementing' });
  const store = new FakeCrStore(memory);
  const disk = new Disk();
  const logger = { info: vi.fn(), warn: vi.fn(), debug: vi.fn() };
  // An attempt of the change request and its session rows, as the executor leaves them.
  const attempt = (
    id: string,
    status: string,
    sessions: { id: string; harness: string; files: string[]; endedAt: Date | null }[],
  ) => {
    memory.activityRecords.set(id, {
      id,
      changeRequestId: CR,
      status,
      activityType: 'developer',
    } as unknown as ActivityRecordRow);
    for (const session of sessions) {
      memory.agentSessions.set(session.id, {
        id: session.id,
        activityRecordId: id,
        agentId: 'agent',
        status: session.endedAt === null ? 'active' : 'completed',
        tokensInput: 0,
        tokensOutput: 0,
        apiCostUsd: null,
        model: null,
        harness: session.harness,
        errorMessage: null,
        metadata: {},
        startedAt: new Date(ENDED.getTime() - 60_000),
        endedAt: session.endedAt,
        providerSessionId: session.id,
        transcriptFiles: session.files,
      });
    }
  };
  const deps: TranscriptCopyDeps = {
    store: () => store,
    sessions: (activityRecordId) =>
      Promise.resolve(
        [...memory.agentSessions.values()]
          .filter((row) => row.activityRecordId === activityRecordId)
          .map(
            (row): RecordedAgentSession => ({
              id: row.id,
              harness: row.harness ?? null,
              providerSessionId: row.providerSessionId ?? null,
              transcriptFiles: row.transcriptFiles ?? [],
              endedAt: row.endedAt,
            }),
          ),
      ),
    files: disk,
    kindOf: sessionFilesOf,
    logger,
  };
  return { memory, store, disk, deps, attempt, logger };
}

describe('copying a run’s transcript files into the CR store', () => {
  it('copies every file of every reported path, says what was missing or too large, once', async () => {
    const w = world();
    w.attempt('a1', 'completed', [
      {
        id: 's1',
        harness: 'claude_code',
        files: [CLAUDE_FILE, CLAUDE_DIR, '/gone'],
        endedAt: ENDED,
      },
    ]);
    w.disk.answers.set(CLAUDE_FILE, {
      found: true,
      files: [{ path: CLAUDE_FILE, relative: 'sess-1.jsonl', content: bytes('{"a":1}\n') }],
      tooLarge: [],
    });
    w.disk.answers.set(CLAUDE_DIR, {
      found: true,
      files: [
        {
          path: `${CLAUDE_DIR}/subagents/x.jsonl`,
          relative: 'subagents/x.jsonl',
          content: bytes('{"b":2}\n'),
        },
      ],
      tooLarge: [
        { path: `${CLAUDE_DIR}/tool-results/big.txt`, relative: 'tool-results/big.txt', bytes: 99 },
      ],
    });

    expect(await copyAttemptTranscripts(w.deps, CR, 'a1')).toEqual({ sessions: 1, files: 4 });
    const rows = await w.store.transcripts.list(CR, { activityRecordId: 'a1' });
    expect(
      rows.map(({ kind, state, sourcePath, relativePath, pathIndex, bytes: size }) => ({
        kind,
        state,
        sourcePath,
        relativePath,
        pathIndex,
        bytes: size,
      })),
    ).toEqual([
      {
        kind: 'transcript',
        state: 'copied',
        sourcePath: CLAUDE_FILE,
        relativePath: 'sess-1.jsonl',
        pathIndex: 0,
        bytes: 8,
      },
      {
        kind: 'transcript',
        state: 'copied',
        sourcePath: CLAUDE_DIR,
        relativePath: 'subagents/x.jsonl',
        pathIndex: 1,
        bytes: 8,
      },
      {
        kind: 'transcript',
        state: 'too_large',
        sourcePath: CLAUDE_DIR,
        relativePath: 'tool-results/big.txt',
        pathIndex: 1,
        bytes: 99,
      },
      {
        kind: 'transcript',
        state: 'missing',
        sourcePath: '/gone',
        relativePath: '',
        pathIndex: 2,
        bytes: 0,
      },
    ]);
    const main = rows[0];
    expect(main?.digest).not.toBeNull();
    expect(
      Buffer.from((await w.store.transcripts.content(CR, main?.digest ?? '')) ?? []).toString(),
    ).toBe('{"a":1}\n');
    // Again (the run's end and the sweep at once): nothing new is read or written.
    const reads = w.disk.reads.length;
    expect(await copyAttemptTranscripts(w.deps, CR, 'a1')).toEqual({ sessions: 0, files: 0 });
    expect(w.disk.reads).toHaveLength(reads);
    expect(await w.store.transcripts.list(CR)).toHaveLength(4);
  });

  it('a harness that keeps no session transcript has its files copied as usage', async () => {
    const w = world();
    w.attempt('a1', 'completed', [
      { id: 'sg', harness: 'grok', files: [GROK_DIR], endedAt: ENDED },
    ]);
    w.disk.answers.set(GROK_DIR, {
      found: true,
      files: [{ path: `${GROK_DIR}/usage.json`, relative: 'usage.json', content: bytes('{}') }],
      tooLarge: [],
    });
    await copyAttemptTranscripts(w.deps, CR, 'a1');
    expect((await w.store.transcripts.list(CR)).map((row) => [row.kind, row.relativePath])).toEqual(
      [['usage', 'usage.json']],
    );
  });

  it('a session still open is not copied: its files are still being written', async () => {
    const w = world();
    w.attempt('a1', 'in_progress', [
      { id: 's1', harness: 'codex', files: ['/r/rollout-1.jsonl'], endedAt: null },
    ]);
    expect(await copyAttemptTranscripts(w.deps, CR, 'a1')).toEqual({ sessions: 0, files: 0 });
    expect(w.disk.reads).toEqual([]);
  });
});

describe('the transcript sweep', () => {
  it('copies an ended attempt a dead worker left uncopied, and finds it no more', async () => {
    const w = world();
    // Ended, never copied: its worker died after the run, before the copy.
    w.attempt('crashed', 'failed', [
      { id: 's1', harness: 'codex', files: ['/r/rollout-1.jsonl'], endedAt: ENDED },
    ]);
    // Still running, and one that ended before the sweep's window: neither is the sweep's.
    w.attempt('running', 'in_progress', [
      { id: 's2', harness: 'codex', files: ['/r/rollout-2.jsonl'], endedAt: ENDED },
    ]);
    w.attempt('old', 'completed', [
      {
        id: 's3',
        harness: 'codex',
        files: ['/r/rollout-3.jsonl'],
        endedAt: new Date(NOW.getTime() - TRANSCRIPT_SWEEP_WINDOW_MS - 1),
      },
    ]);
    w.disk.answers.set('/r/rollout-1.jsonl', {
      found: true,
      files: [{ path: '/r/rollout-1.jsonl', relative: 'rollout-1.jsonl', content: bytes('{}') }],
      tooLarge: [],
    });
    const since = new Date(NOW.getTime() - TRANSCRIPT_SWEEP_WINDOW_MS);
    expect(await w.store.index.untranscribed(since, 10)).toEqual([
      { crId: CR, activityRecordId: 'crashed' },
    ]);

    expect(await sweepTranscripts(w.deps, NOW)).toEqual({ attempts: 1, failed: 0 });
    expect((await w.store.transcripts.list(CR)).map((row) => row.activityRecordId)).toEqual([
      'crashed',
    ]);
    expect(await w.store.index.untranscribed(since, 10)).toEqual([]);
    expect(await sweepTranscripts(w.deps, NOW)).toEqual({ attempts: 0, failed: 0 });
  });

  it('one attempt that cannot be copied is logged and the pass goes on', async () => {
    const w = world();
    w.attempt('a1', 'completed', [{ id: 's1', harness: 'codex', files: ['/r/1'], endedAt: ENDED }]);
    w.attempt('a2', 'completed', [{ id: 's2', harness: 'codex', files: ['/r/2'], endedAt: ENDED }]);
    w.disk.read = (path) =>
      path === '/r/1'
        ? Promise.reject(new Error('EACCES'))
        : Promise.resolve({
            found: true,
            files: [{ path, relative: '2', content: bytes('{}') }],
            tooLarge: [],
          });
    expect(await sweepTranscripts(w.deps, NOW)).toEqual({ attempts: 1, failed: 1 });
    expect(w.logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ activityRecordId: 'a1' }),
      'transcript.copy_failed',
    );
  });

  it('one process at a time, under the sweep lease', async () => {
    const w = world();
    const leases = new FakeSweepLeases(() => NOW.getTime());
    await leases.acquire(TRANSCRIPT_SWEEP_LEASE_KEY, 'other-api', 60_000);
    expect(
      await transcriptSweepPass({ copy: w.deps, leases, logger: w.logger, now: () => NOW }, 'me'),
    ).toBe(false);
    await leases.release(TRANSCRIPT_SWEEP_LEASE_KEY, 'other-api');
    expect(
      await transcriptSweepPass({ copy: w.deps, leases, logger: w.logger, now: () => NOW }, 'me'),
    ).toBe(true);
  });
});

describe('the run record reads the copy', () => {
  it('copies an attempt not copied yet, then reads the store; never the harness files once copied', async () => {
    const w = world();
    w.attempt('a1', 'completed', [
      { id: 's1', harness: 'claude_code', files: [CLAUDE_FILE, CLAUDE_DIR], endedAt: ENDED },
    ]);
    w.disk.answers.set(CLAUDE_FILE, {
      found: true,
      files: [{ path: CLAUDE_FILE, relative: 'sess-1.jsonl', content: bytes('{"a":1}') }],
      tooLarge: [],
    });
    const reader = new CrStoreHarnessTranscripts({
      store: () => w.store,
      copy: (crId, id) => copyAttemptTranscripts(w.deps, crId, id),
    });
    const source = { changeRequestId: CR, activityRecordId: 'a1', agentSessionId: 's1' };

    const main = await reader.read({ ...source, path: CLAUDE_FILE });
    expect(main).toEqual({
      found: true,
      files: [{ path: CLAUDE_FILE, relative: 'sess-1.jsonl', content: bytes('{"a":1}') }],
      tooLarge: [],
    });
    // The session's folder was not there when it was copied: absent, as on disk.
    expect(await reader.read({ ...source, path: CLAUDE_DIR })).toEqual({ found: false });
    const reads = w.disk.reads.length;
    // The harness rewrites its file (a resume): Rogo keeps reading its copy.
    w.disk.answers.set(CLAUDE_FILE, {
      found: true,
      files: [{ path: CLAUDE_FILE, relative: 'sess-1.jsonl', content: bytes('{"later":1}') }],
      tooLarge: [],
    });
    expect(await reader.read({ ...source, path: CLAUDE_FILE })).toEqual(main);
    expect(w.disk.reads).toHaveLength(reads);
  });
});
