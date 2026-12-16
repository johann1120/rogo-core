// Reading a harness's own state (_plans/run-logging/run-logging-and-error-handling.md, 3.4-3.5).
// What is not there is absent, as before; what cannot be read for another reason is said — and
// where the plan names a defect, it changes the outcome (old → new):
//   - transcript-settle: an unreadable path used to read `missing` / empty and could look settled
//     to the takeover proof; now it is never settled (fail closed).
//   - dsh live spend: an unreadable session log used to read as `[]` — no spend — so the budget
//     could not stop the run; now the read throws and the runner's budget decides.
//   - Claude saved cost: an unreadable transcript used to be a 0 USD baseline, filing the whole
//     session's cost again as the resumed drive's; now it is unknown (null).

/* eslint-disable security/detect-non-literal-fs-filename -- every path is under the spec's own temp dir. */

import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { claudeSavedCost } from '../../../src/agent-execution/infrastructure/agents/harnesses/claude-code/cost-state.js';
import { claudeTranscriptFiles } from '../../../src/agent-execution/infrastructure/agents/harnesses/claude-code/transcript-files.js';
import { createDshLaunchProfile } from '../../../src/agent-execution/infrastructure/agents/harnesses/dsh/launch-profile.js';
import { sessionLogPath } from '../../../src/agent-execution/infrastructure/agents/harnesses/dsh/session-log.js';
import {
  type SnapshotFs,
  transcriptSettled,
} from '../../../src/agent-execution/infrastructure/agents/sessions/transcript-settle.js';

const noWait = (): Promise<void> => Promise.resolve();

function failing(code: string): Error {
  return Object.assign(new Error(`${code}: denied`), { code });
}

describe('transcript-settle: an unreadable transcript is never settled', () => {
  const file = { isDirectory: () => false, size: 10, mtimeMs: 1 };

  it('a file that is not there is missing both times: settled, as before', async () => {
    const fs: SnapshotFs = {
      stat: () => Promise.reject(failing('ENOENT')),
      readdir: () => Promise.resolve([]),
    };
    expect(await transcriptSettled(['/t/a.jsonl'], 0, noWait, fs)).toStrictEqual({
      settled: true,
      moved: [],
    });
  });

  it('a stat that fails for another reason: not settled (it read as missing, and settled)', async () => {
    const fs: SnapshotFs = {
      stat: () => Promise.reject(failing('EACCES')),
      readdir: () => Promise.resolve([]),
    };
    const result = await transcriptSettled(['/t/a.jsonl'], 0, noWait, fs);
    expect(result).toStrictEqual({ settled: false, moved: ['/t/a.jsonl'] });
  });

  it('a folder that cannot be listed: not settled (it read as empty, and settled)', async () => {
    const fs: SnapshotFs = {
      stat: (target) =>
        Promise.resolve(
          target === '/t/session' ? { isDirectory: () => true, size: 0, mtimeMs: 1 } : file,
        ),
      readdir: () => Promise.reject(failing('EMFILE')),
    };
    const result = await transcriptSettled(['/t/session'], 0, noWait, fs);
    expect(result).toStrictEqual({ settled: false, moved: ['/t/session'] });
  });

  it('a readable transcript that did not move is settled', async () => {
    const fs: SnapshotFs = {
      stat: () => Promise.resolve(file),
      readdir: () => Promise.resolve([]),
    };
    expect((await transcriptSettled(['/t/a.jsonl'], 0, noWait, fs)).settled).toBe(true);
  });
});

describe('harness state on disk', () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'rogo-state-reads-'));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('dsh live spend: no log yet is no spend; an unreadable log throws (it read as [])', async () => {
    const profile = createDshLaunchProfile({ dataDir: dir });
    const live = profile.liveRequests?.bind(profile);
    if (live === undefined) throw new Error('dsh reads its live spend');
    expect(await live({ sessionId: 's-1', cwd: '/wt' })).toStrictEqual([]);

    // The session's log path is a folder: found, but reading it fails (EISDIR).
    const log = path.join(dir, 'harness', 'dsh', 'sessions', 'project', 's-1', 'session.jsonl');
    await mkdir(log, { recursive: true });
    await expect(live({ sessionId: 's-1', cwd: '/wt' })).rejects.toMatchObject({
      code: 'EISDIR',
    });
  });

  it('dsh session log lookup: a root that is not there is no log', async () => {
    expect(await sessionLogPath(path.join(dir, 'nowhere'), 's-1')).toBeNull();
  });

  it('Claude saved cost: none on disk is 0; a saved total is read; unreadable is unknown (it was 0)', async () => {
    const cwd = '/data/worktrees/cr-1';
    expect(await claudeSavedCost(cwd, 'sess-1', dir)).toBe(0);

    const [file] = claudeTranscriptFiles(dir, cwd, 'sess-1');
    if (file === undefined) throw new Error('a transcript path');
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, `${JSON.stringify({ type: 'cost-state', totalCostUSD: 0.42 })}\n`);
    expect(await claudeSavedCost(cwd, 'sess-1', dir)).toBe(0.42);

    // The transcript path is a folder: there, but unreadable.
    await rm(file);
    await mkdir(file);
    expect(await claudeSavedCost(cwd, 'sess-1', dir)).toBeNull();
  });
});
