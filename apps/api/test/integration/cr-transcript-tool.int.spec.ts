// _plans/cr-live-session-transcript-tool.md 3.5, 4.1, 5.1: `cr_transcript` reads a running
// attempt's session from the harness's transcript before the run ends — the attempt found by its
// hosted session row, the file read by the harness's own runner — and says why when it cannot;
// `answer_cr_now` and `answer_cr_timing` print the session and its newest entries under it.

import { crTranscriptResultSchema } from '@rogo/api-schemas';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  KEEPS_NO_TRANSCRIPT,
  type SessionTranscriptEntry,
} from '../../src/agent-execution/core/domain/session-transcript.js';
import {
  type IHeadlessAgentRunner,
  registerHeadlessRunner,
  resetHeadlessRunners,
} from '../../src/agent-execution/core/ports/HeadlessAgentRunner.port.js';
import {
  type HostedSessionRow,
  type IHostedSessionStore,
  registerHostedSessionStore,
  resetHostedSessionStore,
} from '../../src/agent-execution/core/ports/HostedSessionStore.port.js';
import { sessionLines } from '../../src/change-requests/core/agent-interface/answers/cr.js';
import { getCrStore } from '../../src/change-requests/core/ports/CrStore.port.js';
import {
  crEvents,
  type OperationsSystem,
} from '../../src/change-requests/features/agent-interface/read-tools.js';
import { crTranscript } from '../../src/change-requests/features/agent-interface/transcript-tool.js';
import { buildTestApp, resetAllPorts, seedChangeRequest, type TestHarness } from './_setup.js';

const OPS = { kind: 'system', id: 'ops-system', customerId: null } as unknown as OperationsSystem;
const RECORD = '00000000-0000-4000-8000-0000000000a1';
const SESSION = 'sess-live';
const CWD = '/worktrees/cr-1';

let h: TestHarness;
beforeEach(() => {
  h = buildTestApp();
});
afterEach(() => {
  resetHeadlessRunners();
  resetHostedSessionStore();
  resetAllPorts();
});

// A developer step still running: its record is open, nothing in agent_turns yet.
async function runningStep(): Promise<string> {
  const cr = await seedChangeRequest(h, { title: 'Running', status: 'implementation' });
  const started = new Date('2026-10-27T21:32:52.000Z');
  h.store.activityRecords.set(RECORD, {
    id: RECORD,
    changeRequestId: cr.id,
    phaseId: null,
    activityType: 'developer',
    agentId: '00000000-0000-4000-8000-000000000048',
    status: 'in_progress',
    attemptNumber: 1,
    maxAttempts: 3,
    inputData: null,
    outputData: null,
    errorMessage: null,
    correlationId: 'corr',
    startedAt: started,
    completedAt: null,
    createdAt: started,
    updatedAt: started,
  });
  return cr.id;
}

// The anchor the session driver writes while the run is live: harness, cwd, the provider's id.
function anchored(
  changeRequestId: string,
  harness: string | null = 'claude_code',
  providerSessionId: string | null = SESSION,
): void {
  const row = {
    key: 'k-1',
    status: 'live',
    providerSessionId,
    tuple: { agentId: null, harness, model: 'claude-opus-5-5', cwd: CWD, lookOnly: false },
    changeRequestId,
    activityRecordId: RECORD,
  } as unknown as HostedSessionRow;
  registerHostedSessionStore({
    keysOfChangeRequest: (id: string) => Promise.resolve(id === changeRequestId ? ['k-1'] : []),
    get: (key: string) => Promise.resolve(key === 'k-1' ? row : null),
  } as unknown as IHostedSessionStore);
}

const ENTRIES: SessionTranscriptEntry[] = [
  {
    at: '2026-10-27T21:33:10.000Z',
    role: 'assistant',
    text: 'Running the gate.',
    toolCalls: [{ name: 'Bash', input: 'pnpm check' }],
    toolResults: [],
  },
  {
    at: '2026-10-27T21:40:00.000Z',
    role: 'user',
    text: null,
    toolCalls: [],
    toolResults: [{ isError: true, text: 'python3: command not found' }],
  },
];

function runnerReading(entries: SessionTranscriptEntry[] | null): { asked: unknown[] } {
  const asked: unknown[] = [];
  const runner: IHeadlessAgentRunner = {
    run: () => Promise.reject(new Error('not run here')),
    readTranscript: (run) => {
      asked.push(run);
      return Promise.resolve(entries);
    },
  };
  registerHeadlessRunner('claude_code', runner);
  return { asked };
}

describe('cr_transcript', () => {
  it('reads the running attempt’s session before the run ends', async () => {
    const id = await runningStep();
    anchored(id);
    const { asked } = runnerReading(ENTRIES);

    const result = crTranscriptResultSchema.parse(
      await crTranscript(OPS, { changeRequestId: id, limit: 40 }),
    );

    expect(asked).toEqual([{ sessionId: SESSION, cwd: CWD, harness: 'claude_code' }]);
    expect(result).toMatchObject({
      activityRecordId: RECORD,
      activityType: 'developer',
      running: true,
      harness: 'claude_code',
      sessionId: SESSION,
      unreadable: null,
      lastAt: '2026-10-27T21:40:00.000Z',
      total: 2,
      toolCalls: 1,
      toolErrors: 1,
    });
    expect(result.entries).toHaveLength(2);
    expect(result.says).toMatch(
      /^developer \(running\): 2 transcript entries, 1 tool calls, 1 errored; it last wrote/,
    );
  });

  it('keeps the newest `limit` entries', async () => {
    const id = await runningStep();
    anchored(id);
    runnerReading(ENTRIES);
    const result = await crTranscript(OPS, { changeRequestId: id, limit: 1 });
    expect(result.total).toBe(2);
    expect(result.entries.map((e) => e.at)).toEqual(['2026-10-27T21:40:00.000Z']);
  });

  it('says why when it cannot be read, and tells the reader to say nothing from it', async () => {
    const id = await runningStep();
    // No session row.
    const none = await crTranscript(OPS, { changeRequestId: id, limit: 40 });
    expect(none.unreadable).toBe('no_session');
    expect(none.says).toContain('Say nothing about what the agent did from this tool.');

    // A row, but the file is not there.
    anchored(id);
    runnerReading(null);
    expect((await crTranscript(OPS, { changeRequestId: id, limit: 40 })).unreadable).toBe(
      'not_found',
    );

    // A harness whose runner keeps no transcript Rogo reads.
    resetHeadlessRunners();
    registerHeadlessRunner('claude_code', { run: () => Promise.reject(new Error('no')) });
    expect((await crTranscript(OPS, { changeRequestId: id, limit: 40 })).unreadable).toBe(
      'harness_keeps_none',
    );
  });

  it('a gate in front of a harness that keeps none says so, not that the file is missing', async () => {
    const id = await runningStep();
    anchored(id, 'codex');
    registerHeadlessRunner('codex', {
      run: () => Promise.reject(new Error('not run here')),
      readTranscript: () => Promise.resolve(KEEPS_NO_TRANSCRIPT),
    });
    expect((await crTranscript(OPS, { changeRequestId: id, limit: 40 })).unreadable).toBe(
      'harness_keeps_none',
    );
  });

  it('a finished attempt whose hosted row was taken over reads the session its run recorded', async () => {
    const id = await runningStep();
    const record = h.store.activityRecords.get(RECORD);
    if (record === undefined) throw new Error('no record');
    h.store.activityRecords.set(RECORD, { ...record, status: 'completed' });
    const files = ['/data/harness/codex/sessions/2026/10/28/rollout-x-thread-1.jsonl'];
    h.agentTraces.sessions.set(RECORD, {
      id: '00000000-0000-4000-8000-0000000005e1',
      harness: 'codex',
      providerSessionId: 'thread-1',
      transcriptFiles: files,
    });
    const asked: unknown[] = [];
    registerHeadlessRunner('codex', {
      run: () => Promise.reject(new Error('not run here')),
      readTranscript: (run) => {
        asked.push(run);
        return Promise.resolve(ENTRIES);
      },
    });

    const result = await crTranscript(OPS, { changeRequestId: id, limit: 40 });

    expect(asked).toEqual([{ sessionId: 'thread-1', cwd: '', harness: 'codex', files }]);
    expect(result).toMatchObject({
      running: false,
      harness: 'codex',
      sessionId: 'thread-1',
      unreadable: null,
      total: 2,
    });
  });

  // one-cr-store 7.3: once the run's end copied its files, the store answers from its copy — the
  // runner parses the copied bytes and never reads the harness's own files.
  it('a finished attempt whose files the store copied reads the copy, not the harness files', async () => {
    const id = await runningStep();
    const record = h.store.activityRecords.get(RECORD);
    if (record === undefined) throw new Error('no record');
    h.store.activityRecords.set(RECORD, { ...record, status: 'completed' });
    const sessionRow = '00000000-0000-4000-8000-0000000005e1';
    const files = ['/data/harness/codex/sessions/2026/10/28/rollout-x-thread-1.jsonl'];
    h.agentTraces.sessions.set(RECORD, {
      id: sessionRow,
      harness: 'codex',
      providerSessionId: 'thread-1',
      transcriptFiles: files,
    });
    const content = new Uint8Array(Buffer.from('{"copied":true}'));
    await getCrStore().transcripts.save(id, [
      {
        activityRecordId: RECORD,
        agentSessionId: sessionRow,
        harness: 'codex',
        kind: 'transcript',
        state: 'copied',
        sourcePath: files[0] ?? '',
        relativePath: 'rollout-x-thread-1.jsonl',
        pathIndex: 0,
        content,
        bytes: content.byteLength,
      },
    ]);
    const asked: unknown[] = [];
    registerHeadlessRunner('codex', {
      run: () => Promise.reject(new Error('not run here')),
      readTranscript: (run) => {
        asked.push(run);
        return Promise.resolve(ENTRIES);
      },
    });

    const result = await crTranscript(OPS, { changeRequestId: id, limit: 40 });

    expect(asked).toEqual([
      {
        sessionId: 'thread-1',
        cwd: '',
        harness: 'codex',
        copied: [{ relative: 'rollout-x-thread-1.jsonl', content }],
      },
    ]);
    expect(result).toMatchObject({ running: false, unreadable: null, total: 2 });
  });

  it('a copy that holds only usage (a harness that keeps no session transcript) is harness_keeps_none', async () => {
    const id = await runningStep();
    const record = h.store.activityRecords.get(RECORD);
    if (record === undefined) throw new Error('no record');
    h.store.activityRecords.set(RECORD, { ...record, status: 'completed' });
    const sessionRow = '00000000-0000-4000-8000-0000000005e2';
    h.agentTraces.sessions.set(RECORD, {
      id: sessionRow,
      harness: 'grok',
      providerSessionId: 'grok-1',
      transcriptFiles: ['/data/harness/grok/sessions/x/grok-1'],
    });
    const content = new Uint8Array(Buffer.from('{}'));
    await getCrStore().transcripts.save(id, [
      {
        activityRecordId: RECORD,
        agentSessionId: sessionRow,
        harness: 'grok',
        kind: 'usage',
        state: 'copied',
        sourcePath: '/data/harness/grok/sessions/x/grok-1',
        relativePath: 'usage.json',
        pathIndex: 0,
        content,
        bytes: content.byteLength,
      },
    ]);
    registerHeadlessRunner('grok', {
      run: () => Promise.reject(new Error('not run here')),
      readTranscript: () => Promise.reject(new Error('the harness files are not read')),
    });
    expect((await crTranscript(OPS, { changeRequestId: id, limit: 40 })).unreadable).toBe(
      'harness_keeps_none',
    );
  });

  it('an ended hosted row without the provider’s id reads the session its run recorded', async () => {
    const id = await runningStep();
    anchored(id, 'codex', null);
    h.agentTraces.sessions.set(RECORD, {
      id: '00000000-0000-4000-8000-0000000005e1',
      harness: 'codex',
      providerSessionId: 'thread-2',
      transcriptFiles: [],
    });
    const asked: unknown[] = [];
    registerHeadlessRunner('codex', {
      run: () => Promise.reject(new Error('not run here')),
      readTranscript: (run) => {
        asked.push(run);
        return Promise.resolve(ENTRIES);
      },
    });

    const result = await crTranscript(OPS, { changeRequestId: id, limit: 40 });

    expect(asked).toEqual([{ sessionId: 'thread-2', cwd: '', harness: 'codex' }]);
    expect(result).toMatchObject({ sessionId: 'thread-2', unreadable: null, total: 2 });
  });

  it('a change request with no agent attempt', async () => {
    const cr = await seedChangeRequest(h, { title: 'Draft', status: 'draft' });
    const result = await crTranscript(OPS, { changeRequestId: cr.id, limit: 40 });
    expect(result.unreadable).toBe('no_attempt');
    expect(result.activityRecordId).toBeNull();
  });
});

describe('the answers print the session', () => {
  it('the session line and the newest entries, or why it cannot be read', async () => {
    const id = await runningStep();
    anchored(id);
    runnerReading(ENTRIES);
    const result = await crTranscript(OPS, { changeRequestId: id, limit: 40 });
    expect(sessionLines(result)).toEqual([
      'session     developer · running · claude_code · started 2026-10-27T21:32Z · last wrote 2026-10-27T21:40Z · 2 entries, 1 tool calls, 1 errored',
      'transcript (newest 2):',
      '  21:33Z  assistant  "Running the gate." · Bash pnpm check',
      '  21:40Z  user  result ERROR python3: command not found',
    ]);

    runnerReading(null);
    const missing = await crTranscript(OPS, { changeRequestId: id, limit: 40 });
    expect(sessionLines(missing)).toEqual([
      'session     developer · running · claude_code · started 2026-10-27T21:32Z · transcript not readable: the transcript file is not there',
    ]);
  });
});

describe('cr_events points a running attempt at cr_transcript', () => {
  it('with turns asked, the sentence names the running step and the tool', async () => {
    const id = await runningStep();
    const result = await crEvents(OPS, { changeRequestId: id, limit: 100, turns: true });
    expect(result.says).toContain(
      'The running developer has no turns here until it ends: read its session with cr_transcript.',
    );
    const without = await crEvents(OPS, { changeRequestId: id, limit: 100, turns: false });
    expect(without.says).not.toContain('cr_transcript');
  });
});
