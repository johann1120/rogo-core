// The fake ACP agent as a REAL process (_plans/mvp-rework/01-session-resume.md, step 2): the same
// scripted agent as `FakeAcpAgent`, served over a child's stdio instead of in-process streams, its
// sessions kept in a file-backed JSONL log per session id under a state directory — so a second
// process resumes what the first one wrote, as dsh, Codex and Grok resume theirs from disk.
//
// What the session-resume specs stand on:
//   - `fakeAgentProcessProfile(...)` — a `LaunchProfile` that spawns the child with the default
//     spawner (`spawnAcpProcess`), so a spec drives it through `AcpClient` exactly as a harness;
//     it lives here, in the test helpers, so no harness id is added anywhere
//   - the session log `<stateDir>/<sessionId>.jsonl`: one `state` line per create/resume, one
//     `prompt` and one `request` line per prompt, a `tick` line per tick of a held prompt
//   - `{ kind: 'hold', tickMs? }` (a FakeStep): the prompt stays in flight until it is cancelled
//     or its session closed; with `tickMs` the child appends to its log while it holds
//   - every child appends its pid to `<stateDir>/pids` at start, and can be told to ignore SIGTERM
//     (`ignoreTerm`), for the leash and takeover specs
//
// The child entry is `fake-acp-agent-child.ts`, run under this package's `tsx` loader.

import { appendFileSync, existsSync, readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import type { ModelRequest } from '../../../src/agent-execution/core/domain/agent.js';
import type { LaunchProfile } from '../../../src/agent-execution/infrastructure/agents/harnesses/acp/launch-profile.js';

import type { FakeAgentEvent, FakeScript, FakeSessionState } from './FakeAcpAgent.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CHILD_ENTRY = path.join(HERE, 'fake-acp-agent-child.ts');
const TSX_LOADER = pathToFileURL(createRequire(import.meta.url).resolve('tsx')).href;

export const FAKE_PROCESS_ENV = {
  stateDir: 'FAKE_ACP_STATE_DIR',
  script: 'FAKE_ACP_SCRIPT',
  ignoreTerm: 'FAKE_ACP_IGNORE_TERM',
} as const;

export type SessionLogLine =
  | { type: 'state'; at: string; pid: number; state: Omit<FakeSessionState, 'mcpServers'> }
  | { type: 'prompt'; at: string; pid: number; turn: number; text: string }
  | { type: 'request'; at: string; pid: number; index: number }
  | { type: 'tick'; at: string; pid: number };

export function sessionLogPath(stateDir: string, sessionId: string): string {
  return path.join(stateDir, `${sessionId}.jsonl`);
}

export function readSessionLog(stateDir: string, sessionId: string): SessionLogLine[] {
  const file = sessionLogPath(stateDir, sessionId);
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- a test's own temp dir.
  if (!existsSync(file)) return [];
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- same.
  return readFileSync(file, 'utf8')
    .split('\n')
    .filter((line) => line.trim().length > 0)
    .map((line) => JSON.parse(line) as SessionLogLine);
}

// The pids of every child started on this state directory, in start order.
export function childPids(stateDir: string): number[] {
  const file = path.join(stateDir, 'pids');
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- a test's own temp dir.
  if (!existsSync(file)) return [];
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- same.
  return readFileSync(file, 'utf8')
    .split('\n')
    .filter((line) => line.trim().length > 0)
    .map(Number);
}

export function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

// The requests a session's log holds: one per prompt it took, across every process that drove it
// — the shape of dsh's session log, which keeps the whole session.
export function requestsOf(lines: SessionLogLine[]): ModelRequest[] {
  return lines
    .filter((line): line is Extract<SessionLogLine, { type: 'request' }> => line.type === 'request')
    .map((line) => ({
      index: line.index,
      prompt: line.index,
      provider: 'fake',
      model: 'fake-model',
      answeredModel: null,
      responseId: `fake-r-${String(line.index)}`,
      stopReason: 'stop',
      uncachedInputTokens: 10,
      cachedInputTokens: 0,
      outputTokens: 5,
      toolCalls: [],
      retries: 0,
      startedAt: line.at,
      firstTokenAt: null,
      endedAt: line.at,
      error: null,
    }));
}

// The sessions "on disk": what `FakeAcpAgent` reads and writes as its `persistence` map, kept in
// the session logs. Only what the fake calls is file-backed (`get`, `set`, `has`, `size`).
export class FileSessionStore extends Map<string, FakeSessionState> {
  constructor(private readonly stateDir: string) {
    super();
  }

  override get size(): number {
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- a test's own temp dir.
    return readdirSync(this.stateDir).filter((name) => name.endsWith('.jsonl')).length;
  }

  override has(sessionId: string): boolean {
    return readSessionLog(this.stateDir, sessionId).some((line) => line.type === 'state');
  }

  override get(sessionId: string): FakeSessionState | undefined {
    const lines = readSessionLog(this.stateDir, sessionId);
    const states = lines.filter(
      (line): line is Extract<SessionLogLine, { type: 'state' }> => line.type === 'state',
    );
    const last = states.at(-1);
    if (last === undefined) return undefined;
    return {
      ...last.state,
      mcpServers: [],
      turns: lines.filter((line) => line.type === 'prompt').length,
    };
  }

  override set(sessionId: string, state: FakeSessionState): this {
    const kept: Omit<FakeSessionState, 'mcpServers'> = {
      cwd: state.cwd,
      meta: state.meta,
      model: state.model,
      effort: state.effort,
      closed: state.closed,
      turns: state.turns,
    };
    this.append(sessionId, { type: 'state', at: now(), pid: process.pid, state: kept });
    return this;
  }

  // What the agent did, as log lines: a prompt is a prompt line and the request it sent.
  record(sessionId: string, event: FakeAgentEvent): void {
    const at = now();
    if (event.kind === 'tick') {
      this.append(sessionId, { type: 'tick', at, pid: process.pid });
      return;
    }
    const lines = readSessionLog(this.stateDir, sessionId);
    const index = lines.filter((line) => line.type === 'request').length + 1;
    this.append(sessionId, {
      type: 'prompt',
      at,
      pid: process.pid,
      turn: event.turn,
      text: event.text,
    });
    this.append(sessionId, { type: 'request', at, pid: process.pid, index });
  }

  private append(sessionId: string, line: SessionLogLine): void {
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- a test's own temp dir.
    appendFileSync(sessionLogPath(this.stateDir, sessionId), `${JSON.stringify(line)}\n`);
  }
}

function now(): string {
  return new Date().toISOString();
}

export interface FakeAgentProcessOptions {
  // Where the session logs and the pid list go (a test's temp dir).
  stateDir: string;
  // What THIS process's agent says, prompt by prompt (a new process starts the script over).
  script: FakeScript;
  // The child ignores SIGTERM: only SIGKILL stops it.
  ignoreTerm?: boolean;
}

// A launch profile for the process fake: the child under `tsx`, the default spawner, the
// session log as its record and its transcript.
export function fakeAgentProcessProfile(options: FakeAgentProcessOptions): LaunchProfile {
  return {
    id: 'fake-process',
    command: () => process.execPath,
    args: () => ['--import', TSX_LOADER, CHILD_ENTRY],
    env: (_run, parent) => ({
      PATH: parent['PATH'],
      HOME: parent['HOME'],
      [FAKE_PROCESS_ENV.stateDir]: options.stateDir,
      [FAKE_PROCESS_ENV.script]: JSON.stringify(options.script),
      ...(options.ignoreTerm === true && { [FAKE_PROCESS_ENV.ignoreTerm]: '1' }),
    }),
    files: () => [],
    configOptions: (run) => [{ id: 'model', value: run.model }],
    toolNames: new Map([['bash', 'Bash']]),
    untranslatedTools: new Map(),
    resume: 'resume',
    close: true,
    stateDir: () => options.stateDir,
    recordedSession: ({ sessionId }) => {
      const lines = readSessionLog(options.stateDir, sessionId);
      return Promise.resolve(
        lines.length === 0 ? null : { usage: null, requests: requestsOf(lines) },
      );
    },
    sessionLogPath: ({ sessionId }) => Promise.resolve(sessionLogPath(options.stateDir, sessionId)),
    transcriptFiles: ({ sessionId }) =>
      Promise.resolve([sessionLogPath(options.stateDir, sessionId)]),
  };
}
