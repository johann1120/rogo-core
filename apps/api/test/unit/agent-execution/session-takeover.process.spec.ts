// A takeover across processes (_plans/mvp-rework/01-session-resume.md, step 5, Decision 1), on
// the fake ACP agent as a REAL process, its session log on disk, under the leash:
//
//   - driver A holds a held prompt; A's renewals fail; A's child pid is gone before B can acquire
//   - B resumes the same session id from the file-backed log
//   - A's late anchor write and its submit (the lease check) are refused
//   - a harness descendant that LEFT the process group keeps writing: the settle check refuses
//     the takeover until it stops
//   - an append to a file inside a directory transcript between the snapshots refuses it
//
// Timings are short; every wait is a bounded poll; every pid seen is SIGKILLed after.

import { appendFileSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

/* eslint-disable security/detect-non-literal-fs-filename -- every path is under a directory this spec just mkdtemp'd. */

import type { Logger } from 'pino';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { SessionLeaseTimings } from '../../../src/agent-execution/core/domain/session-lease.js';
import { InMemorySessionLeaseStore } from '../../../src/agent-execution/core/ports/__fakes__/InMemorySessionLeaseStore.js';
import {
  registerSessionLeaseStore,
  resetSessionLeaseStore,
  SessionLeaseLostError,
} from '../../../src/agent-execution/core/ports/SessionLease.port.js';
import {
  AcpClient,
  type AcpClientCallbacks,
  leashedAcpSpawn,
} from '../../../src/agent-execution/infrastructure/agents/harnesses/acp/AcpClient.js';
import type { LaunchRun } from '../../../src/agent-execution/infrastructure/agents/harnesses/acp/launch-profile.js';
import { spawnLeashed } from '../../../src/agent-execution/infrastructure/agents/harnesses/leash/leashed-spawn.js';
import { InMemoryHostedSessionStore } from '../../../src/agent-execution/infrastructure/agents/sessions/InMemoryHostedSessionStore.js';
import {
  acquireSessionLease,
  type SessionLeaseHolder,
} from '../../../src/agent-execution/infrastructure/agents/sessions/SessionLeaseHolder.js';
import { SessionBusyError } from '../../../src/agent-execution/infrastructure/agents/sessions/session-errors.js';
import { transcriptSettled } from '../../../src/agent-execution/infrastructure/agents/sessions/transcript-settle.js';
import type { FakeScript } from '../../_helpers/acp/FakeAcpAgent.js';
import {
  childPids,
  fakeAgentProcessProfile,
  readSessionLog,
  sessionLogPath,
} from '../../_helpers/acp/fake-acp-agent-process.js';
import {
  FAKE_HARNESS_SCRIPT,
  isAlive,
  killAll,
  notedPids,
  within,
} from '../../_helpers/leash/fake-harness.js';

const TIMINGS: SessionLeaseTimings = {
  ttlMs: 1500,
  renewMs: 150,
  grantMs: 600,
  ladderMs: 300,
  acquireWaitMs: 4000,
  hostedOpenWaitMs: 500,
  acquirePollMs: 100,
  takeoverSettleMs: 250,
};
const KEY = 'step:takeover';

const noop = (): undefined => undefined;
const logger = { info: noop, debug: noop, warn: noop, error: noop } as unknown as Logger;

let stateDir: string;
let cwd: string;
let leases: InMemorySessionLeaseStore;
let anchors: InMemoryHostedSessionStore;
const seen: number[] = [];
const held: SessionLeaseHolder[] = [];

beforeEach(async () => {
  stateDir = await mkdtemp(path.join(tmpdir(), 'takeover-state-'));
  cwd = await mkdtemp(path.join(tmpdir(), 'takeover-cwd-'));
  leases = new InMemorySessionLeaseStore();
  registerSessionLeaseStore(leases);
  anchors = new InMemoryHostedSessionStore();
});

afterEach(async () => {
  for (const holder of held) await holder.expireNow();
  held.length = 0;
  const { harness, descendant } = notedPids(path.join(stateDir, 'harness-pids'));
  killAll([...childPids(stateDir), ...seen, ...harness, ...descendant]);
  seen.length = 0;
  resetSessionLeaseStore();
  await rm(stateDir, { recursive: true, force: true });
  await rm(cwd, { recursive: true, force: true });
});

function acquire(
  holder: string,
  extra: Partial<Parameters<typeof acquireSessionLease>[1]> = {},
): Promise<SessionLeaseHolder> {
  return acquireSessionLease(KEY, {
    store: leases,
    holder,
    logger,
    timings: TIMINGS,
    ...extra,
  }).then((h) => {
    held.push(h);
    return h;
  });
}

function launch(): Omit<LaunchRun, 'tmpDir'> {
  return {
    model: 'fake-model',
    route: null,
    contextWindow: null,
    effort: null,
    permissionMode: 'default',
    authMode: 'none',
    settingSources: [],
    systemPromptAppend: null,
    tools: null,
    disallowedTools: [],
    cwd,
    mcp: null,
  };
}

const callbacks = (texts: string[] = []): AcpClientCallbacks => ({
  onPermission: () => Promise.resolve({ outcome: { outcome: 'cancelled' } }),
  onUpdate: (notification) => {
    const { update } = notification;
    if (update.sessionUpdate === 'agent_message_chunk' && update.content.type === 'text') {
      texts.push(update.content.text);
    }
  },
  onExit: noop,
});

function client(script: FakeScript, holder: SessionLeaseHolder): AcpClient {
  return new AcpClient(
    fakeAgentProcessProfile({ stateDir, script }),
    logger,
    leashedAcpSpawn(holder),
  );
}

describe('a takeover across processes', () => {
  it('A’s child is dead before B can take the lease; B resumes the same session; A’s late writes are refused', async () => {
    const holderA = await acquire('worker:host:bootA:runA');
    const a = client([[{ kind: 'hold', tickMs: 30 }]], holderA);
    await a.start(launch(), callbacks());
    const open = await a.newSession(cwd);
    const id = open.sessionId;
    expect(
      await anchors.writeAnchor(KEY, holderA.epoch, { providerSessionId: id, driver: 'worker' }),
    ).toBe(true);
    const heldPrompt = a.prompt(id, 'work').catch(() => 'died');
    const [childA] = childPids(stateDir);
    await within(5000, 'A ticks', () =>
      readSessionLog(stateDir, id).some((l) => l.type === 'tick'),
    );

    // A's database goes away: no renewal lands again.
    leases.failAll('renew', new Error('database down'));
    let childAliveAtTakeover: boolean | undefined;
    const holderB = await acquire('worker:host:bootB:runB', {
      settle: async (grant) => {
        childAliveAtTakeover = isAlive(Number(childA));
        expect(grant.takeover).toBe('expired');
        const files = [sessionLogPath(stateDir, id)];
        return (await transcriptSettled(files, TIMINGS.takeoverSettleMs)).settled;
      },
    });
    leases.heal('renew');
    expect(childAliveAtTakeover).toBe(false);
    expect(holderB.epoch).toBe(holderA.epoch + 1);
    expect(holderA.lost.aborted).toBe(true);
    expect(await heldPrompt).toBe('died');

    // B resumes the session A wrote, from the log on disk.
    const texts: string[] = [];
    const b = client(
      [
        [
          { kind: 'text', text: 'again' },
          { kind: 'end', stopReason: 'end_turn' },
        ],
      ],
      holderB,
    );
    await b.start(launch(), callbacks(texts));
    const resumed = await b.resumeSession(id, cwd);
    expect(resumed.sessionId).toBe(id);
    expect(
      await anchors.writeAnchor(KEY, holderB.epoch, { providerSessionId: id, driver: 'worker' }),
    ).toBe(true);
    const response = await b.prompt(id, 'carry on');
    expect(response.stopReason).toBe('end_turn');
    expect(texts.join('')).toContain('again');
    const pids = childPids(stateDir);
    expect(pids).toHaveLength(2);
    const prompts = readSessionLog(stateDir, id).filter((l) => l.type === 'prompt');
    expect(prompts.map((p) => [p.text, p.pid])).toEqual([
      ['work', pids[0]],
      ['carry on', pids[1]],
    ]);

    // A wakes late: its anchor write and its submit are refused.
    expect(
      await anchors.writeAnchor(KEY, holderA.epoch, {
        providerSessionId: 'stale',
        endReason: 'failed',
      }),
    ).toBe(false);
    await expect(holderA.assertHeld()).rejects.toBeInstanceOf(SessionLeaseLostError);
    const row = await anchors.get(KEY);
    expect(row?.providerSessionId).toBe(id);
    expect(row?.leaseEpoch).toBe(holderB.epoch);

    await b.close(id);
    expect(await holderB.release()).toBe(true);
    await a.dispose();
  });

  it('a descendant that left the process group keeps writing: the settle check refuses the takeover', async () => {
    const transcriptDir = path.join(stateDir, 'session-dir');
    mkdirSync(transcriptDir);
    const appended = path.join(transcriptDir, 'events.jsonl');
    writeFileSync(appended, '');
    const pidFile = path.join(stateDir, 'harness-pids');
    const holderA = await acquire('worker:host:bootA:runA');
    const proc = spawnLeashed(process.execPath, ['-e', FAKE_HARNESS_SCRIPT], {
      env: {
        PATH: process.env['PATH'],
        FAKE_HARNESS_PIDS: pidFile,
        FAKE_HARNESS_DESCENDANT: 'detached',
        FAKE_HARNESS_APPEND: appended,
      },
      leash: holderA,
    });
    if (proc.pid !== undefined) seen.push(proc.pid);
    await within(
      5000,
      'the escaped descendant started',
      () => notedPids(pidFile).descendant.length > 0,
    );
    const [harness] = notedPids(pidFile).harness;
    const [escaped] = notedPids(pidFile).descendant;

    leases.failAll('renew', new Error('database down'));
    await within(
      TIMINGS.grantMs + TIMINGS.ladderMs + 1500,
      'the harness died',
      () => !isAlive(Number(harness)),
    );
    // Out of the group, out of the leash's reach: still alive, still writing.
    expect(isAlive(Number(escaped))).toBe(true);
    leases.heal('renew');

    const refusals: string[][] = [];
    const settle = async (): Promise<boolean> => {
      const result = await transcriptSettled([transcriptDir], TIMINGS.takeoverSettleMs);
      if (!result.settled) refusals.push([...result.moved]);
      return result.settled;
    };
    await expect(
      acquire('worker:host:bootB:runB', { waitMs: TIMINGS.ttlMs + 1500, settle }),
    ).rejects.toBeInstanceOf(SessionBusyError);
    expect(refusals.length).toBeGreaterThan(0);
    expect(refusals[0]).toContain(appended);
    // The refused takes were expired again, never released.
    expect(leases.rows.get(KEY)?.releasedAt).toBeNull();

    // Once the writer is gone the transcript settles and the takeover goes through.
    process.kill(Number(escaped), 'SIGKILL');
    await within(1500, 'the escaped writer died', () => !isAlive(Number(escaped)));
    const holderB = await acquire('worker:host:bootB:runB', { settle });
    expect(holderB.takeover).toBe('expired');
  });

  it('an append to a file inside a directory transcript between the snapshots refuses the takeover', async () => {
    const transcriptDir = path.join(stateDir, 'session-dir');
    mkdirSync(path.join(transcriptDir, 'nested'), { recursive: true });
    const inner = path.join(transcriptDir, 'nested', 'log.jsonl');
    writeFileSync(inner, 'one\n');
    const dirMtime = statSync(transcriptDir).mtimeMs;

    const moving = await transcriptSettled([transcriptDir], 50, async () => {
      appendFileSync(inner, 'two\n');
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    // The folder's own size and mtime did not move; the file inside did.
    expect(statSync(transcriptDir).mtimeMs).toBe(dirMtime);
    expect(moving).toEqual({ settled: false, moved: [inner] });
    expect(readFileSync(inner, 'utf8')).toBe('one\ntwo\n');

    const still = await transcriptSettled([transcriptDir], 50);
    expect(still).toEqual({ settled: true, moved: [] });
  });
});
