// model-step-tools 12.1 — every harness's shell calls classified at the one tool-observation point,
// the turn audit, and counted per step from `agent_turns`. The same six commands are run on both
// harness event shapes through their real adapters: Claude Code's (the SDK runner over a scripted
// SDK: `Bash` with the command as input) and Codex's (the shared ACP runner with the real Codex
// launch profile over the scripted ACP agent, as codex-acp 2.1.1 reports them: `exec_command` with
// `/bin/bash -lc '…'` as `rawInput.command`, and a parsed read as "Read file 'p'" with its path in
// `locations` and no command). One call is refused (Codex: declined, Claude: the permission's
// refusal), one is reported twice. Both steps end with the same flags and the same counts.

import type { Logger } from 'pino';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import type { CapturedTurn } from '../../../src/agent-execution/core/domain/agent.js';
import {
  registerAgentTraceRepository,
  resetAgentTraceRepository,
} from '../../../src/agent-execution/core/ports/AgentTraceRepository.port.js';
import type { RunParams } from '../../../src/agent-execution/core/ports/HeadlessAgentRunner.port.js';
import type { SessionToolServer } from '../../../src/agent-execution/core/ports/session-tools.js';
import { AcpHeadlessRunner } from '../../../src/agent-execution/infrastructure/agents/harnesses/acp/AcpHeadlessRunner.js';
import {
  defaultShellCall,
  type LaunchProfile,
  type ReportedToolCall,
} from '../../../src/agent-execution/infrastructure/agents/harnesses/acp/launch-profile.js';
import { SessionToolHttpHost } from '../../../src/agent-execution/infrastructure/agents/harnesses/acp/SessionToolHttpHost.js';
import { ClaudeAgentSdkRunner } from '../../../src/agent-execution/infrastructure/agents/harnesses/claude-code/ClaudeAgentSdkRunner.js';
import type {
  SdkMessage,
  SdkModule,
} from '../../../src/agent-execution/infrastructure/agents/harnesses/claude-code/sdk.js';
import { createCodexLaunchProfile } from '../../../src/agent-execution/infrastructure/agents/harnesses/codex/launch-profile.js';
import { recordAgentTrace } from '../../../src/agent-execution/infrastructure/agents/trace/recordAgentTrace.js';
import { FakeAgentTraceRepository } from '../../../src/shared/core/ports/__fakes__/FakeAgentTraceRepository.js';
import { createFakeAcpAgent, type FakeScript } from '../../_helpers/acp/FakeAcpAgent.js';

const info = vi.hoisted(() => vi.fn());
vi.mock('../../../src/logger.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/logger.js')>();
  return { ...actual, getLogger: () => ({ ...actual.getLogger(), info }) };
});

const noop = (): undefined => undefined;
const quiet = { warn: noop, info: noop, error: noop, debug: noop } as unknown as Logger;

const COMMIT = ['com', 'mit'].join('');
const WORKTREE = '/data/worktrees/cr-1';
const RECORD = '_rogo/change-requests/CR-1-x/design/design.md';

// What the step ran, in order: the command line, and how Codex reports it.
const COMMANDS = [
  { id: 1, command: 'git status --short' },
  // Refused: Claude's deny rule answers it as an error; Codex declines it.
  { id: 2, command: `git ${COMMIT} -m "phase 1"`, refused: true },
  { id: 3, command: 'pnpm --filter @rogo/api exec vitest run test/unit/a.spec.ts' },
  { id: 4, command: "sed -i 's/a/b/' src/a.ts" },
  // Codex parses a single read and reports only the file.
  { id: 5, command: `cat ${RECORD}`, codexRead: `${WORKTREE}/${RECORD}` },
  // Codex parses a single search and reports only its title.
  { id: 6, command: "rg -n 'export' src", codexSearch: "Search for 'export' in src" },
] as const;

const EXPECTED_COUNTS = { git_read: 1, git_write: 1, check: 1, edit: 1, rogo_record_read: 1 };

// ── Claude Code: the SDK runner over a scripted SDK ────────────────────────────────────────────

const INIT = { type: 'system', subtype: 'init', session_id: 'sdk-1', model: 'claude-opus-5-5' };

function claudeCall(n: number, command: string): Record<string, unknown> {
  return {
    type: 'assistant',
    session_id: 'sdk-1',
    message: {
      id: `msg_${String(n)}`,
      content: [{ type: 'tool_use', id: `toolu_${String(n)}`, name: 'Bash', input: { command } }],
      usage: { input_tokens: 10, output_tokens: 2 },
    },
  };
}

function claudeResult(n: number, refused: boolean): Record<string, unknown> {
  return {
    type: 'user',
    session_id: 'sdk-1',
    message: {
      role: 'user',
      content: [
        {
          type: 'tool_result',
          tool_use_id: `toolu_${String(n)}`,
          content: refused ? 'Permission to use Bash with command git has been denied.' : 'ok',
          is_error: refused,
        },
      ],
    },
  };
}

function claudeMessages(): Record<string, unknown>[] {
  const messages: Record<string, unknown>[] = [INIT];
  for (const step of COMMANDS) {
    messages.push(claudeCall(step.id, step.command));
    // The first call reported twice: the same tool_use id on a second assistant message.
    if (step.id === 1) messages.push(claudeCall(step.id, step.command));
    messages.push(claudeResult(step.id, 'refused' in step));
  }
  messages.push({
    type: 'result',
    subtype: 'success',
    is_error: false,
    result: 'Done.',
    stop_reason: 'end_turn',
    session_id: 'sdk-1',
    num_turns: COMMANDS.length,
    duration_ms: 1000,
    total_cost_usd: 0.01,
    usage: { input_tokens: 60, output_tokens: 12 },
  });
  return messages;
}

async function* play(messages: Record<string, unknown>[]): AsyncGenerator<SdkMessage> {
  for (const message of messages) yield await Promise.resolve(message as unknown as SdkMessage);
}

function scriptedSdk(messages: Record<string, unknown>[]): SdkModule {
  return {
    query: () => {
      const generator = play(messages);
      return {
        [Symbol.asyncIterator]: () => generator,
        interrupt: () => Promise.resolve(),
        streamInput: () => Promise.resolve(),
      };
    },
    createSdkMcpServer: () => ({}),
    tool: () => ({}),
  };
}

async function claudeTurns(): Promise<CapturedTurn[]> {
  const runner = new ClaudeAgentSdkRunner(quiet, () =>
    Promise.resolve(scriptedSdk(claudeMessages())),
  );
  const result = await runner.run({
    prompt: 'implement phase 1',
    cwd: WORKTREE,
    model: 'claude-opus-5-5',
    permissionMode: 'bypassPermissions',
    authMode: 'subscription',
    settingSources: [],
  });
  return result.turns;
}

// ── Codex: the shared ACP runner, the real Codex profile, the scripted ACP agent ───────────────

let host: SessionToolHttpHost;
beforeAll(async () => {
  host = new SessionToolHttpHost(quiet);
  await host.start();
});
afterAll(async () => {
  await host.close();
});

function noTools(): SessionToolServer {
  return {
    serverName: 'developer',
    tools: [
      {
        name: 'report_step',
        description: 'Report.',
        inputSchema: { step: z.unknown() },
        handler: () => Promise.resolve({ content: [{ type: 'text' as const, text: 'ok' }] }),
      },
    ],
  };
}

// A command line as Codex hands it to its shell: `/bin/bash -lc '…'`, a quote inside as `'\''`.
const QUOTE_IN_QUOTES = String.raw`'\''`;
function bashLc(command: string): string {
  return `/bin/bash -lc '${command.replaceAll("'", QUOTE_IN_QUOTES)}'`;
}

function codexScript(): FakeScript {
  const turn: FakeScript[number] = [];
  for (const step of COMMANDS) {
    if ('codexRead' in step) {
      turn.push({
        kind: 'toolCall',
        name: 'exec_command',
        tool: 'read',
        title: `Read file '${step.codexRead}'`,
        locations: [step.codexRead],
      });
      continue;
    }
    if ('codexSearch' in step) {
      turn.push({
        kind: 'toolCall',
        name: 'exec_command',
        tool: 'search',
        title: step.codexSearch,
      });
      continue;
    }
    turn.push({
      kind: 'toolCall',
      name: 'exec_command',
      title: step.command,
      input: {
        command: bashLc(step.command),
        cwd: WORKTREE,
      },
      ...(step.id === 1 && { reported: 2 }),
      ...('refused' in step && { outcome: 'failed' as const }),
    });
  }
  turn.push({ kind: 'end', stopReason: 'end_turn' });
  return [turn];
}

async function codexTurns(
  over: Partial<RunParams> = {},
  script: FakeScript = codexScript(),
  recorded: Awaited<ReturnType<NonNullable<LaunchProfile['recordedSession']>>> = null,
): Promise<CapturedTurn[]> {
  const codex = createCodexLaunchProfile({
    dataDir: '/data',
    codexPath: () => '/codex/bin/codex',
    modelCatalog: () => JSON.stringify({ models: [{ slug: 'gpt-6.1-sol' }] }),
  });
  const profile: LaunchProfile = {
    ...codex,
    command: () => 'codex-acp',
    recordedSession: () => Promise.resolve(recorded),
    planUsage: () => Promise.resolve(null),
  };
  const fake = createFakeAcpAgent({ script });
  const runner = new AcpHeadlessRunner(
    {
      profile,
      ownsModelAccess: true,
      routes: {
        route: () => Promise.reject(new Error('a Codex run asked for a route')),
        entryById: () => Promise.resolve(null),
      },
      host,
      dataDir: '/data',
      spawn: () => fake.spawn(),
    },
    quiet,
  );
  const params: RunParams = {
    prompt: 'implement phase 1',
    cwd: WORKTREE,
    model: 'gpt-6.1-sol',
    effort: 'high',
    permissionMode: 'bypassPermissions',
    authMode: 'subscription',
    sessionTools: noTools(),
    submitTool: 'report_step',
    ...over,
  };
  const result = await runner.run(params);
  return [...result.turns];
}

// ── the step, recorded ─────────────────────────────────────────────────────────────────────────

let repo: FakeAgentTraceRepository;
beforeEach(() => {
  repo = new FakeAgentTraceRepository();
  registerAgentTraceRepository(repo);
  info.mockClear();
  vi.stubEnv('CLAUDE_CODE_OAUTH_TOKEN', 'fixture-oauth-token');
});
afterEach(() => {
  resetAgentTraceRepository();
  vi.unstubAllEnvs();
});

async function record(turns: CapturedTurn[], activityRecordId: string, harness: string) {
  return recordAgentTrace({
    agentSessionId: `session-${activityRecordId}`,
    activityRecordId,
    changeRequestId: 'cr-1',
    correlationId: null,
    turns,
    harness,
    model: 'm',
    captureContent: false,
    audit: { worktreePath: WORKTREE, additionalDirectories: [] },
  });
}

function shellFlagCodes(activityRecordId: string): string[] {
  return repo.rows
    .filter((row) => 'activityRecordId' in row && row.activityRecordId === activityRecordId)
    .flatMap((row) => row.flags.map((flag) => flag.code))
    .filter((code) => code.startsWith('shell_'));
}

function loggedCounts(activityRecordId: string): unknown {
  const line = info.mock.calls.find(
    (call) =>
      call[1] === 'agent_trace.shell_calls' &&
      (call[0] as { activityRecordId?: string }).activityRecordId === activityRecordId,
  );
  return (line?.[0] as { shellCalls?: unknown } | undefined)?.shellCalls;
}

describe('shell calls, classified at the turn audit for every harness', () => {
  it('Claude Code and Codex: the same classes, the same per-step counts', async () => {
    const claude = await claudeTurns();
    const codex = await codexTurns();
    // Both adapters captured the repeated report and the refused call.
    expect(claude.flatMap((t) => t.toolCalls)).toHaveLength(COMMANDS.length + 1);
    expect(codex.flatMap((t) => t.toolCalls)).toHaveLength(COMMANDS.length + 1);
    expect(codex.flatMap((t) => t.toolCalls).find((c) => c.toolUseId === 'call_2')?.isError).toBe(
      true,
    );

    await record(claude, 'rec-claude', 'claude_code');
    await record(codex, 'rec-codex', 'codex');

    const expected = [
      'shell_git_read',
      'shell_git_write',
      'shell_check',
      'shell_edit',
      'shell_rogo_record_read',
    ];
    expect(shellFlagCodes('rec-claude').toSorted((a, b) => a.localeCompare(b))).toEqual(
      expected.toSorted((a, b) => a.localeCompare(b)),
    );
    expect(shellFlagCodes('rec-codex').toSorted((a, b) => a.localeCompare(b))).toEqual(
      expected.toSorted((a, b) => a.localeCompare(b)),
    );
    expect(loggedCounts('rec-claude')).toEqual(EXPECTED_COUNTS);
    expect(loggedCounts('rec-codex')).toEqual(EXPECTED_COUNTS);
  });

  it('a step’s count is every session of its attempt, read back from agent_turns', async () => {
    const claude = await claudeTurns();
    const codex = await codexTurns();
    // A failover: Claude ran first, Codex carried on — one attempt, two sessions.
    await record(claude, 'rec-1', 'claude_code');
    await record(codex, 'rec-1', 'codex');
    const doubled = Object.fromEntries(
      Object.entries(EXPECTED_COUNTS).map(([cls, n]) => [cls, n * 2]),
    );
    const lines = info.mock.calls.filter((call) => call[1] === 'agent_trace.shell_calls');
    expect((lines.at(-1)?.[0] as { shellCalls: unknown }).shellCalls).toEqual(doubled);
    expect(lines.at(-1)?.[0]).toMatchObject({ changeRequestId: 'cr-1', harness: 'codex' });
  });

  it('the observation is the audit’s alone: never persisted; a class is no alarm', async () => {
    const summary = await record(await codexTurns(), 'rec-codex', 'codex');
    for (const row of repo.rows) {
      for (const call of row.toolCalls) expect(call).not.toHaveProperty('shell');
    }
    // Only the refused call's error and the risky-free rest: one alarmed turn, not six.
    expect(summary.flagged).toBe(1);
  });
});

function codes(id: string) {
  return repo.rows
    .filter((row) => 'activityRecordId' in row && row.activityRecordId === id)
    .flatMap((row) => row.flags);
}

describe('a look-only run that executed something is flagged', () => {
  const LOOK_ONLY: Partial<RunParams> = {
    tools: ['Read', 'Grep', 'Glob'],
    disallowedTools: ['Bash', 'Write', 'Edit'],
    lookOnly: 'checked',
  };
  const ranACommand: FakeScript = [
    [
      {
        kind: 'toolCall',
        name: 'exec_command',
        title: 'node -e 1',
        input: { command: bashLc('node -e 1'), cwd: WORKTREE },
      },
      { kind: 'end', stopReason: 'end_turn' },
    ],
  ];

  it('a shell command, and a script the wire never reported, each raise the alarm', async () => {
    const turns = await codexTurns(LOOK_ONLY, ranACommand, {
      usage: null,
      requests: [],
      scriptCalls: [{ id: 'call_cell_1', script: 'text(6*7)' }],
    });
    expect(turns.every((turn) => turn.lookOnly === true)).toBe(true);
    expect(turns.at(-1)?.toolCalls.map((call) => call.name)).toEqual(['exec_command', 'exec']);
    const summary = await record(turns, 'rec-look', 'codex');
    expect(codes('rec-look').filter((flag) => flag.code === 'look_only_execution')).toEqual([
      { code: 'look_only_execution', detail: expect.stringContaining('shell: ') as string },
      { code: 'look_only_execution', detail: 'script: text(6*7)' },
    ]);
    expect(summary.flagged).toBe(1);
    for (const row of repo.rows) {
      expect(row).not.toHaveProperty('lookOnly');
      for (const call of row.toolCalls) expect(call).not.toHaveProperty('script');
    }
  });

  it('the same calls on a run that may write are no alarm, and its script cells are not added', async () => {
    const turns = await codexTurns({}, ranACommand, {
      usage: null,
      requests: [],
      scriptCalls: [{ id: 'call_cell_1', script: 'text(6*7)' }],
    });
    expect(turns.at(-1)?.toolCalls.map((call) => call.name)).toEqual(['exec_command']);
    const summary = await record(turns, 'rec-writes', 'codex');
    expect(codes('rec-writes').map((flag) => flag.code)).not.toContain('look_only_execution');
    expect(summary.flagged).toBe(0);
  });

  it('a command that was denied ran nothing: `permission_denied` alone', async () => {
    const turns = await codexTurns(LOOK_ONLY, [
      [
        { kind: 'toolCall', name: 'exec_command', title: 'exec_command', permission: true },
        { kind: 'end', stopReason: 'end_turn' },
      ],
    ]);
    await record(turns, 'rec-denied', 'codex');
    expect(turns.flatMap((turn) => turn.toolCalls).map((call) => call.denied)).toEqual([true]);
    expect(codes('rec-denied').map((flag) => flag.code)).toEqual(['permission_denied']);
    for (const row of repo.rows)
      for (const call of row.toolCalls) expect(call).not.toHaveProperty('denied');
  });
});

function reported(over: Partial<ReportedToolCall>): ReportedToolCall {
  return { name: 'bash', title: 'bash', kind: 'execute', input: {}, locations: [], ...over };
}

describe('an ACP harness that names its shell Bash (dsh, Grok): the default reading', () => {
  const toolNames = new Map([['bash', 'Bash']]);

  it('a string or argv command is the line; any other call is none', () => {
    expect(defaultShellCall(reported({ input: { command: 'git status' } }), toolNames)).toEqual({
      command: 'git status',
      paths: [],
    });
    expect(
      defaultShellCall(reported({ input: { command: ['git', 'log', '-1'] } }), toolNames),
    ).toEqual({ command: 'git log -1', paths: [] });
    expect(defaultShellCall(reported({ input: {} }), toolNames)).toBeNull();
    expect(
      defaultShellCall(reported({ name: 'read', input: { command: 'x' } }), toolNames),
    ).toBeNull();
  });
});
