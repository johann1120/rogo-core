// Phase 0 baseline of the jev pilots (`_plans/jev/jev-pilots-implementation.md`,
// item 0.3): what `AcpHeadlessRunner` does TODAY, pinned with exact values —
//
//   - the permission answer (`policy`) per tool name and per permission mode:
//     the option id selected, or `cancelled`, for every shape of ask;
//   - the follow-up sequence on `end_turn`, with and without a submit: what
//     `onTurnEnd` is handed, which prompt goes next, when it stops;
//   - the run when follow-ups are exhausted, absent or capped (`maxFollowUps`,
//     `maxTurns`, `maxRejectedSubmits`, `softMaxTurns`, the soft deadline);
//   - cancellation by the abort signal, before and during a run.
//
// Phase 6 starts a shadow tool-call guard from the runner's `onUpdate` and must
// change none of this. The file stays green and UNCHANGED through every later
// phase; a phase that needs it to change stops and says why.
//
// Deterministic by construction: every cap and nudge lands while the fake agent
// is inside a scripted `wait`, which a cancel cuts short — no test waits it out.

import { PassThrough, Readable, Writable } from 'node:stream';

import * as acp from '@agentclientprotocol/sdk';
import type { Logger } from 'pino';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import type {
  CapturedToolCall,
  CapturedTurn,
  TokenUsage,
  TranscriptEntry,
} from '../../../src/agent-execution/core/domain/agent.js';
import {
  HeadlessRunError,
  type RunParams,
  type RunResult,
  type TurnEndSnapshot,
} from '../../../src/agent-execution/core/ports/HeadlessAgentRunner.port.js';
import type { SessionToolServer } from '../../../src/agent-execution/core/ports/session-tools.js';
import type {
  PermissionRequest,
  PermissionResponse,
} from '../../../src/agent-execution/infrastructure/agents/harnesses/acp/AcpClient.js';
import { AcpHeadlessRunner } from '../../../src/agent-execution/infrastructure/agents/harnesses/acp/AcpHeadlessRunner.js';
import type {
  LaunchProfile,
  LaunchRun,
} from '../../../src/agent-execution/infrastructure/agents/harnesses/acp/launch-profile.js';
import { SessionToolHttpHost } from '../../../src/agent-execution/infrastructure/agents/harnesses/acp/SessionToolHttpHost.js';
import { ActivityCancelledError } from '../../../src/change-requests/core/domain/cancellation.js';
import { currentRunIds } from '../../../src/run-context.js';
import {
  createFakeAcpAgent,
  type FakeAcpAgent,
  type FakeProcess,
  type FakeScript,
  type FakeStep,
} from '../../_helpers/acp/FakeAcpAgent.js';
import { routesThrough } from '../../_helpers/acp/routes.js';

/* eslint-disable sonarjs/deprecation, @typescript-eslint/no-deprecated -- `AgentSideConnection` is the SDK's class API for the agent end; the permission prober wants exactly that, as the fake agent does. */

const noop = (): undefined => undefined;
const silentLogger = { warn: noop, info: noop, error: noop, debug: noop } as unknown as Logger;

const CWD = '/data/worktrees/cr-1';
const MODEL = 'ollama/qwen3.8:27b';
const PROMPT = 'review the design';
const SUBMIT = 'submit_design_review';
const REFUSAL = 'verdict: expected object, received string';
const ZERO: TokenUsage = { inputTokens: 0, outputTokens: 0, totalTokens: 0 };

// Every permission mode a run can name, and none.
const MODES = [
  { mode: undefined, label: '(absent)' },
  { mode: 'default', label: 'default' },
  { mode: 'acceptEdits', label: 'acceptEdits' },
  { mode: 'plan', label: 'plan' },
  { mode: 'bypassPermissions', label: 'bypassPermissions' },
] as const;
type Mode = (typeof MODES)[number]['mode'];

// A timestamp the runner stamps; its value is the clock's, not behaviour.
const STAMP = expect.any(String) as unknown as string;

let host: SessionToolHttpHost;
beforeAll(async () => {
  host = new SessionToolHttpHost(silentLogger);
  await host.start();
});
afterAll(async () => {
  await host.close();
});

// The launch profile every run uses; `launched` collects what each spawn was
// told (its `LaunchRun`).
function profileWith(over: Partial<LaunchProfile> = {}, launched: LaunchRun[] = []): LaunchProfile {
  return {
    id: 'fake',
    command: () => 'fake-agent',
    args: (run) => {
      launched.push(run);
      return [];
    },
    env: () => ({}),
    files: () => [],
    configOptions: () => [],
    toolNames: new Map(),
    untranslatedTools: new Map(),
    resume: 'resume',
    close: true,
    stateDir: (dataDir) => `${dataDir}/harness/fake`,
    ...over,
  };
}

function runnerFor(
  spawn: () => FakeProcess,
  profile: LaunchProfile = profileWith(),
  logger: Logger = silentLogger,
): AcpHeadlessRunner {
  return new AcpHeadlessRunner(
    { profile, routes: routesThrough('ollama'), host, dataDir: '/data', spawn },
    logger,
  );
}

// The submit tool: accepts an object verdict, refuses anything else.
function submitTool(calls: unknown[] = []): SessionToolServer {
  return {
    serverName: 'design_review',
    tools: [
      {
        name: SUBMIT,
        description: 'Submit the review.',
        inputSchema: { verdict: z.unknown() },
        handler: (input) => {
          calls.push(input);
          return typeof input['verdict'] === 'object'
            ? Promise.resolve('accepted')
            : Promise.reject(new Error(REFUSAL));
        },
      },
    ],
  };
}

async function runFake(
  script: FakeScript,
  params: Partial<RunParams>,
): Promise<{ result: RunResult; fake: FakeAcpAgent }> {
  const fake = createFakeAcpAgent({ script });
  const result = await runnerFor(() => fake.spawn()).run({
    prompt: PROMPT,
    cwd: CWD,
    model: MODEL,
    permissionMode: 'bypassPermissions',
    authMode: 'none',
    sessionTools: submitTool(),
    submitTool: SUBMIT,
    ...params,
  });
  return { result, fake };
}

// Answers `onTurnEnd` from a list, in order (null past its end), and keeps a
// copy of every snapshot AS IT WAS when asked — the runner shares its turn
// objects, so a later prompt would otherwise rewrite what an earlier ask saw.
function turnEnds(
  answer: readonly (string | null)[] | ((snapshot: TurnEndSnapshot) => string | null),
): { onTurnEnd: NonNullable<RunParams['onTurnEnd']>; seen: TurnEndSnapshot[] } {
  const seen: TurnEndSnapshot[] = [];
  return {
    seen,
    onTurnEnd: (snapshot) => {
      seen.push(structuredClone(snapshot));
      const next =
        typeof answer === 'function' ? answer(snapshot) : (answer[seen.length - 1] ?? null);
      return Promise.resolve(next);
    },
  };
}

function turn(
  index: number,
  text?: string,
  toolCalls: CapturedToolCall[] = [],
  usage?: TokenUsage,
): CapturedTurn {
  return {
    index,
    textBytes: text === undefined ? 0 : Buffer.byteLength(text, 'utf8'),
    toolCalls,
    startedAt: STAMP,
    endedAt: STAMP,
    ...(text !== undefined && { text }),
    ...(usage !== undefined && { usage }),
  };
}

function call(
  id: number,
  name: string,
  outcome: { isError?: boolean; resultSummary?: string; denied?: true } = {},
): CapturedToolCall {
  return { toolUseId: `call_${String(id)}`, name, input: {}, ...outcome };
}

function said(turnIndex: number, text: string): TranscriptEntry {
  return { turn: turnIndex, type: 'assistant', text };
}

function used(toolCount: number, toolName: string): TranscriptEntry {
  return { turn: toolCount, type: 'tool_use', toolName };
}

// The whole result a fake run returns: route `ollama`, free (`authMode: none`),
// no harness record (so the folded zero usage), nothing optional unless named.
function resultWith(over: Partial<RunResult>): RunResult {
  return {
    finalText: '',
    sessionId: 'fake-1',
    model: MODEL,
    usage: ZERO,
    totalCostUsd: 0,
    provider: 'ollama',
    numTurns: 0,
    durationMs: expect.any(Number),
    stopReason: 'end_turn',
    transcript: [],
    turns: [],
    ...over,
  };
}

const END: FakeStep = { kind: 'end', stopReason: 'end_turn' };
const prose = (text: string): FakeStep[] => [{ kind: 'text', text }, END];

// ── The permission policy ───────────────────────────────────────────────────

type PermissionOptions = PermissionRequest['options'];

const ONCE: PermissionOptions = [
  { optionId: 'allow-once', name: 'Allow', kind: 'allow_once' },
  { optionId: 'reject-once', name: 'Reject', kind: 'reject_once' },
];
const ALLOW_ONCE: PermissionResponse = { outcome: { outcome: 'selected', optionId: 'allow-once' } };
const REJECT_ONCE: PermissionResponse = {
  outcome: { outcome: 'selected', optionId: 'reject-once' },
};
const CANCELLED: PermissionResponse = { outcome: { outcome: 'cancelled' } };
const selected = (optionId: string): PermissionResponse => ({
  outcome: { outcome: 'selected', optionId },
});

interface Ask {
  readonly toolCall: PermissionRequest['toolCall'];
  readonly options?: PermissionOptions;
  readonly answer: PermissionResponse;
}

// A one-prompt ACP agent that only asks: every ask, in order, as a
// `session/request_permission`, and records the client's answer exactly as it
// came back over the wire. FakeAcpAgent's asks carry a title and its own two
// options only; this varies the tool call's name/title/id and the option set.
function askingAgent(asks: readonly Ask[]): {
  spawn: () => FakeProcess;
  answers: PermissionResponse[];
} {
  const answers: PermissionResponse[] = [];
  const connections: acp.AgentSideConnection[] = [];
  const spawn = (): FakeProcess => {
    const toAgent = new PassThrough();
    const toClient = new PassThrough();
    const exits: ((code: number | null, signal: NodeJS.Signals | null) => void)[] = [];
    const stream = acp.ndJsonStream(Writable.toWeb(toClient), Readable.toWeb(toAgent));
    connections.push(
      new acp.AgentSideConnection(
        (conn): acp.Agent => ({
          initialize: () => ({ protocolVersion: acp.PROTOCOL_VERSION }),
          authenticate: () => ({}),
          newSession: () => ({ sessionId: 'asking-1' }),
          closeSession: () => ({}),
          cancel: noop,
          prompt: async (request) => {
            for (const ask of asks) {
              answers.push(
                await conn.requestPermission({
                  sessionId: request.sessionId,
                  toolCall: ask.toolCall,
                  options: ask.options ?? ONCE,
                }),
              );
            }
            return { stopReason: 'end_turn' };
          },
        }),
        stream,
      ),
    );
    return {
      stdin: toAgent,
      stdout: toClient,
      stderr: new PassThrough(),
      kill: () => {
        toClient.end();
        toAgent.end();
        for (const exit of exits.splice(0)) exit(null, 'SIGTERM');
        return true;
      },
      once: (_event, listener) => {
        exits.push(listener);
        return connections.length;
      },
    };
  };
  return { spawn, answers };
}

interface PolicyCase {
  readonly name: string;
  readonly params: Pick<Partial<RunParams>, 'allowedTools' | 'disallowedTools'>;
  readonly toolNames?: readonly (readonly [string, string])[];
  readonly asks: readonly Ask[];
}

const POLICY_CASES: readonly PolicyCase[] = [
  {
    name: 'no tool lists: every tool is allowed once',
    params: {},
    asks: [
      { toolCall: { toolCallId: 'c1', title: 'Bash' }, answer: ALLOW_ONCE },
      { toolCall: { toolCallId: 'c2', title: 'Write' }, answer: ALLOW_ONCE },
      { toolCall: { toolCallId: 'c3', title: 'Edit' }, answer: ALLOW_ONCE },
      {
        toolCall: { toolCallId: 'c4', title: `mcp__design_review__${SUBMIT}` },
        answer: ALLOW_ONCE,
      },
      { toolCall: { toolCallId: 'c5' }, answer: ALLOW_ONCE },
    ],
  },
  {
    name: 'allowedTools: the listed names only, case-sensitive; name before title before call id',
    params: { allowedTools: ['Read', 'Edit'] },
    asks: [
      { toolCall: { toolCallId: 'c1', title: 'Read' }, answer: ALLOW_ONCE },
      { toolCall: { toolCallId: 'c2', title: 'Bash' }, answer: REJECT_ONCE },
      { toolCall: { toolCallId: 'c3', title: 'Write' }, answer: REJECT_ONCE },
      { toolCall: { toolCallId: 'c4', title: 'read' }, answer: REJECT_ONCE },
      { toolCall: { toolCallId: 'c5', title: 'Bash', name: 'Edit' }, answer: ALLOW_ONCE },
      { toolCall: { toolCallId: 'c6', title: 'Edit', name: 'Bash' }, answer: REJECT_ONCE },
      { toolCall: { toolCallId: 'Edit' }, answer: ALLOW_ONCE },
      { toolCall: { toolCallId: 'Bash' }, answer: REJECT_ONCE },
    ],
  },
  {
    name: 'an empty allowedTools: nothing is allowed',
    params: { allowedTools: [] },
    asks: [
      { toolCall: { toolCallId: 'c1', title: 'Read' }, answer: REJECT_ONCE },
      { toolCall: { toolCallId: 'c2', title: 'Bash' }, answer: REJECT_ONCE },
    ],
  },
  {
    name: 'disallowedTools alone: everything but the listed names',
    params: { disallowedTools: ['Bash', 'Write'] },
    asks: [
      { toolCall: { toolCallId: 'c1', title: 'Bash' }, answer: REJECT_ONCE },
      { toolCall: { toolCallId: 'c2', title: 'Write' }, answer: REJECT_ONCE },
      { toolCall: { toolCallId: 'c3', title: 'Edit' }, answer: ALLOW_ONCE },
      { toolCall: { toolCallId: 'c4', title: 'bash' }, answer: ALLOW_ONCE },
    ],
  },
  {
    name: 'a name on both lists is rejected',
    params: { allowedTools: ['Bash', 'Read'], disallowedTools: ['Bash'] },
    asks: [
      { toolCall: { toolCallId: 'c1', title: 'Bash' }, answer: REJECT_ONCE },
      { toolCall: { toolCallId: 'c2', title: 'Read' }, answer: ALLOW_ONCE },
    ],
  },
  {
    name: 'the profile’s tool names map the harness’s name before either list is read',
    toolNames: [
      ['bash', 'Bash'],
      ['write_file', 'Write'],
    ],
    params: { allowedTools: ['Bash', 'Write'], disallowedTools: ['Write'] },
    asks: [
      { toolCall: { toolCallId: 'c1', title: 'bash' }, answer: ALLOW_ONCE },
      { toolCall: { toolCallId: 'c2', title: 'write_file' }, answer: REJECT_ONCE },
      { toolCall: { toolCallId: 'c3', title: 'Bash' }, answer: ALLOW_ONCE },
      { toolCall: { toolCallId: 'c4', title: 'edit' }, answer: REJECT_ONCE },
    ],
  },
  {
    name: 'an allowed ask takes allow_once, else the first allow_* option, else cancels',
    params: {},
    asks: [
      {
        toolCall: { toolCallId: 'c1', title: 'Bash' },
        options: [
          { optionId: 'always', name: 'Always', kind: 'allow_always' },
          { optionId: 'no', name: 'No', kind: 'reject_once' },
        ],
        answer: selected('always'),
      },
      {
        toolCall: { toolCallId: 'c2', title: 'Bash' },
        options: [
          { optionId: 'always', name: 'Always', kind: 'allow_always' },
          { optionId: 'once', name: 'Once', kind: 'allow_once' },
        ],
        answer: selected('once'),
      },
      {
        toolCall: { toolCallId: 'c3', title: 'Bash' },
        options: [
          { optionId: 'no', name: 'No', kind: 'reject_once' },
          { optionId: 'never', name: 'Never', kind: 'reject_always' },
        ],
        answer: CANCELLED,
      },
      { toolCall: { toolCallId: 'c4', title: 'Bash' }, options: [], answer: CANCELLED },
    ],
  },
  {
    name: 'a rejected ask takes reject_once, else the first reject_* option, else cancels',
    params: { allowedTools: [] },
    asks: [
      {
        toolCall: { toolCallId: 'c1', title: 'Bash' },
        options: [
          { optionId: 'yes', name: 'Yes', kind: 'allow_once' },
          { optionId: 'never', name: 'Never', kind: 'reject_always' },
        ],
        answer: selected('never'),
      },
      {
        toolCall: { toolCallId: 'c2', title: 'Bash' },
        options: [
          { optionId: 'never', name: 'Never', kind: 'reject_always' },
          { optionId: 'no', name: 'No', kind: 'reject_once' },
        ],
        answer: selected('no'),
      },
      {
        toolCall: { toolCallId: 'c3', title: 'Bash' },
        options: [
          { optionId: 'yes', name: 'Yes', kind: 'allow_once' },
          { optionId: 'always', name: 'Always', kind: 'allow_always' },
        ],
        answer: CANCELLED,
      },
      { toolCall: { toolCallId: 'c4', title: 'Bash' }, options: [], answer: CANCELLED },
    ],
  },
];

async function askAll(
  policy: PolicyCase,
  mode: Mode,
  logger: Logger = silentLogger,
): Promise<{ answers: PermissionResponse[]; launched: LaunchRun[]; result: RunResult }> {
  const agent = askingAgent(policy.asks);
  const launched: LaunchRun[] = [];
  const profile = profileWith(
    policy.toolNames === undefined ? {} : { toolNames: new Map(policy.toolNames) },
    launched,
  );
  const result = await runnerFor(agent.spawn, profile, logger).run({
    prompt: PROMPT,
    cwd: CWD,
    model: MODEL,
    authMode: 'none',
    correlationId: 'corr-permission',
    ...(mode !== undefined && { permissionMode: mode }),
    ...policy.params,
  });
  return { answers: agent.answers, launched, result };
}

describe('the permission policy — the answer per tool name, the same in every mode', () => {
  describe.each(MODES)('permissionMode $label', ({ mode }) => {
    it.each(POLICY_CASES)('$name', async (policy) => {
      const { answers, launched, result } = await askAll(policy, mode);

      expect(answers).toStrictEqual(policy.asks.map((ask) => ask.answer));
      // The mode reaches the launch profile (absent = 'default'); the policy
      // itself never reads it.
      expect(launched.map((run) => run.permissionMode)).toStrictEqual([mode ?? 'default']);
      // Asks are not tool calls: nothing is counted or captured for them.
      expect(result).toStrictEqual(
        resultWith({
          sessionId: 'asking-1',
          turns: [turn(1, undefined, [], ZERO)],
        }),
      );
    });
  });

  it('logs each answer under the name it resolved, with the allow decision', async () => {
    const lines: unknown[] = [];
    const logger = {
      ...silentLogger,
      // The correlation is the run's frame's (run-logging 3.2), as the mixin writes it.
      info: (obj: Record<string, unknown>, msg?: string) => {
        if (msg === 'acp.headless.permission') {
          lines.push({ correlationId: currentRunIds().correlationId, ...obj });
        }
      },
    } as unknown as Logger;
    const mapped = POLICY_CASES.find((policy) => policy.toolNames !== undefined);
    if (mapped === undefined) throw new Error('no mapped case');

    await askAll(mapped, 'bypassPermissions', logger);

    expect(lines).toStrictEqual([
      { correlationId: 'corr-permission', tool: 'Bash', allow: true },
      { correlationId: 'corr-permission', tool: 'Write', allow: false },
      { correlationId: 'corr-permission', tool: 'Bash', allow: true },
      { correlationId: 'corr-permission', tool: 'edit', allow: false },
    ]);
  });

  describe.each(MODES)('a rejected built-in, end to end — permissionMode $label', ({ mode }) => {
    it('fails that call and the agent says so; an allowed one completes', async () => {
      const fake = createFakeAcpAgent({
        script: [
          [
            { kind: 'toolCall', title: 'Bash', permission: true },
            { kind: 'toolCall', title: 'Write', permission: true },
            { kind: 'toolCall', title: 'Edit', permission: true },
            { kind: 'toolCall', title: 'Read', permission: true },
            { kind: 'end', stopReason: 'end_turn' },
          ],
        ],
      });
      const result = await runnerFor(() => fake.spawn()).run({
        prompt: PROMPT,
        cwd: CWD,
        model: MODEL,
        authMode: 'none',
        allowedTools: ['Edit', 'Read'],
        ...(mode !== undefined && { permissionMode: mode }),
      });

      expect(fake.permissionAsks).toBe(4);
      expect(result).toStrictEqual(
        resultWith({
          finalText: 'The operator rejected Write.',
          numTurns: 5,
          transcript: [
            used(1, 'Bash'),
            said(1, 'The operator rejected Bash.'),
            used(2, 'Write'),
            said(1, 'The operator rejected Write.'),
            used(3, 'Edit'),
            used(4, 'Read'),
          ],
          turns: [
            turn(
              1,
              'The operator rejected Write.',
              [
                call(1, 'Bash', { isError: true, denied: true }),
                call(2, 'Write', { isError: true, denied: true }),
                call(3, 'Edit', { isError: false }),
                call(4, 'Read', { isError: false }),
              ],
              ZERO,
            ),
          ],
        }),
      );
    });
  });
});

// ── The follow-up sequence on end_turn ──────────────────────────────────────

describe('the follow-up sequence on end_turn', () => {
  it('without a submit: each string onTurnEnd returns is the next prompt on the same session, until null', async () => {
    const check = turnEnds(['Call it.', 'Call it again.', null]);
    const { result, fake } = await runFake(
      [prose('Submitting the L2 review.'), prose('Still prose.'), prose('Third.')],
      { onTurnEnd: check.onTurnEnd, maxFollowUps: 3 },
    );

    expect(fake.prompts).toStrictEqual([PROMPT, 'Call it.', 'Call it again.']);
    expect(fake.sessions.size).toBe(1);
    expect(check.seen).toStrictEqual([
      {
        trigger: 'end_turn',
        finalText: 'Submitting the L2 review.',
        turns: [turn(1, 'Submitting the L2 review.')],
      },
      {
        trigger: 'end_turn',
        finalText: 'Still prose.',
        turns: [turn(1, 'Submitting the L2 review.'), turn(2, 'Still prose.')],
      },
      {
        trigger: 'end_turn',
        finalText: 'Third.',
        turns: [turn(1, 'Submitting the L2 review.'), turn(2, 'Still prose.'), turn(3, 'Third.')],
      },
    ]);
    expect(result).toStrictEqual(
      resultWith({
        finalText: 'Third.',
        numTurns: 3,
        followUps: 2,
        transcript: [
          said(1, 'Submitting the L2 review.'),
          said(2, 'Still prose.'),
          said(3, 'Third.'),
        ],
        turns: [
          turn(1, 'Submitting the L2 review.'),
          turn(2, 'Still prose.'),
          turn(3, 'Third.', [], ZERO),
        ],
      }),
    );
  });

  it('with an accepted submit: onTurnEnd is still asked — the runner does not judge — and null ends the run', async () => {
    const check = turnEnds([null]);
    const { result, fake } = await runFake(
      [[{ kind: 'mcpCall', tool: SUBMIT, args: { verdict: {} } }, END]],
      { onTurnEnd: check.onTurnEnd, maxFollowUps: 3 },
    );

    const submitted = call(1, SUBMIT, { isError: false, resultSummary: 'accepted' });
    expect(fake.prompts).toStrictEqual([PROMPT]);
    expect(check.seen).toStrictEqual([
      { trigger: 'end_turn', finalText: 'accepted', turns: [turn(1, 'accepted', [submitted])] },
    ]);
    expect(result).toStrictEqual(
      resultWith({
        finalText: 'accepted',
        numTurns: 2,
        transcript: [used(1, SUBMIT), said(1, 'accepted')],
        turns: [turn(1, 'accepted', [submitted], ZERO)],
      }),
    );
  });

  it('with an accepted submit: a string from onTurnEnd is still sent', async () => {
    const check = turnEnds(['Check the rows.', null]);
    const { result, fake } = await runFake(
      [[{ kind: 'mcpCall', tool: SUBMIT, args: { verdict: {} } }, END], prose('Done.')],
      { onTurnEnd: check.onTurnEnd, maxFollowUps: 3 },
    );

    expect(fake.prompts).toStrictEqual([PROMPT, 'Check the rows.']);
    expect(check.seen.map((seen) => seen.finalText)).toStrictEqual(['accepted', 'Done.']);
    expect(result.followUps).toBe(1);
    expect(result.finalText).toBe('Done.');
    expect(result.stopReason).toBe('end_turn');
  });

  it('a refused submit is in the snapshot, the follow-up repairs it, and null ends the run', async () => {
    const calls: unknown[] = [];
    const check = turnEnds(['Fix exactly that.', null]);
    const { result, fake } = await runFake(
      [
        [{ kind: 'mcpCall', tool: SUBMIT, args: { verdict: 'pass' } }, END],
        [{ kind: 'mcpCall', tool: SUBMIT, args: { verdict: {} } }, END],
      ],
      { onTurnEnd: check.onTurnEnd, maxFollowUps: 3, sessionTools: submitTool(calls) },
    );

    const refused = call(1, SUBMIT, { isError: true, resultSummary: REFUSAL });
    const accepted = call(2, SUBMIT, { isError: false, resultSummary: 'accepted' });
    expect(calls).toStrictEqual([{ verdict: 'pass' }, { verdict: {} }]);
    expect(fake.prompts).toStrictEqual([PROMPT, 'Fix exactly that.']);
    expect(check.seen).toStrictEqual([
      { trigger: 'end_turn', finalText: REFUSAL, turns: [turn(1, REFUSAL, [refused])] },
      {
        trigger: 'end_turn',
        finalText: 'accepted',
        turns: [turn(1, REFUSAL, [refused]), turn(2, 'accepted', [accepted])],
      },
    ]);
    expect(result).toStrictEqual(
      resultWith({
        finalText: 'accepted',
        numTurns: 4,
        followUps: 1,
        transcript: [used(1, SUBMIT), said(1, REFUSAL), used(2, SUBMIT), said(2, 'accepted')],
        turns: [turn(1, REFUSAL, [refused]), turn(2, 'accepted', [accepted], ZERO)],
      }),
    );
  });

  it.each([
    ['max_tokens', 'budget'],
    ['max_turn_requests', 'max_turns'],
    ['cancelled', 'error'],
  ] as const)('a turn that stops %s is never followed up, and the run ends %s', async (stopReason, expected) => {
    const check = turnEnds(['Call it.']);
    const { result, fake } = await runFake(
      [
        [
          { kind: 'text', text: 'Partial.' },
          { kind: 'end', stopReason },
        ],
        prose('unreached'),
      ],
      { onTurnEnd: check.onTurnEnd, maxFollowUps: 3 },
    );

    expect(check.seen).toStrictEqual([]);
    expect(fake.prompts).toStrictEqual([PROMPT]);
    expect(result).toStrictEqual(
      resultWith({
        finalText: 'Partial.',
        numTurns: 1,
        stopReason: expected,
        transcript: [said(1, 'Partial.')],
        turns: [turn(1, 'Partial.', [], ZERO)],
      }),
    );
  });

  it('a turn that stops on a refusal is never followed up, and fails the run with what it did', async () => {
    const check = turnEnds(['Call it.']);
    const failed = await runFake(
      [
        [
          { kind: 'text', text: 'I will not.' },
          { kind: 'end', stopReason: 'refusal' },
        ],
      ],
      { onTurnEnd: check.onTurnEnd, maxFollowUps: 3 },
    ).catch((error: unknown) => error);

    expect(check.seen).toStrictEqual([]);
    expect(failed).toBeInstanceOf(HeadlessRunError);
    const error = failed as HeadlessRunError;
    expect(error.message).toBe("fake run ended 'refusal'");
    expect(error.errorClass).toBe('unknown');
    expect(error.partial).toStrictEqual(
      resultWith({
        finalText: 'I will not.',
        numTurns: 1,
        stopReason: 'error',
        transcript: [said(1, 'I will not.')],
        turns: [turn(1, 'I will not.', [], ZERO)],
      }),
    );
  });
});

// ── Exhausted, absent, capped ────────────────────────────────────────────────

describe('the run when follow-ups are exhausted, absent or capped', () => {
  it('exhausted: maxFollowUps strings are sent, onTurnEnd is not asked again, the run ends end_turn', async () => {
    const check = turnEnds(() => 'Call it.');
    const { result, fake } = await runFake([prose('One.'), prose('Two.'), prose('Three.')], {
      onTurnEnd: check.onTurnEnd,
      maxFollowUps: 2,
    });

    expect(fake.prompts).toStrictEqual([PROMPT, 'Call it.', 'Call it.']);
    expect(check.seen.map((seen) => [seen.trigger, seen.finalText])).toStrictEqual([
      ['end_turn', 'One.'],
      ['end_turn', 'Two.'],
    ]);
    expect(result).toStrictEqual(
      resultWith({
        finalText: 'Three.',
        numTurns: 3,
        followUps: 2,
        transcript: [said(1, 'One.'), said(2, 'Two.'), said(3, 'Three.')],
        turns: [turn(1, 'One.'), turn(2, 'Two.'), turn(3, 'Three.', [], ZERO)],
      }),
    );
  });

  it.each([
    ['maxFollowUps absent', {}],
    ['maxFollowUps 0', { maxFollowUps: 0 }],
  ] as const)('absent (%s): onTurnEnd is never asked, one prompt', async (_label, bound) => {
    const check = turnEnds(['Call it.']);
    const { result, fake } = await runFake([prose('One.'), prose('unreached')], {
      onTurnEnd: check.onTurnEnd,
      ...bound,
    });

    expect(check.seen).toStrictEqual([]);
    expect(fake.prompts).toStrictEqual([PROMPT]);
    expect(result).toStrictEqual(
      resultWith({
        finalText: 'One.',
        numTurns: 1,
        transcript: [said(1, 'One.')],
        turns: [turn(1, 'One.', [], ZERO)],
      }),
    );
  });

  it('absent onTurnEnd: maxFollowUps alone sends nothing', async () => {
    const { result, fake } = await runFake([prose('One.'), prose('unreached')], {
      maxFollowUps: 3,
    });
    expect(fake.prompts).toStrictEqual([PROMPT]);
    expect(result.followUps).toBeUndefined();
    expect(result.finalText).toBe('One.');
  });

  it('capped by maxTurns in the first prompt: cancelled at the cap, never followed up', async () => {
    const check = turnEnds(['Call it.']);
    const { result, fake } = await runFake(
      [
        [
          { kind: 'toolCall', title: 'Read' },
          { kind: 'toolCall', title: 'Bash' },
          { kind: 'wait', ms: 5000 },
          ...prose('never said'),
        ],
        prose('unreached'),
      ],
      { onTurnEnd: check.onTurnEnd, maxFollowUps: 3, maxTurns: 2 },
    );

    expect(check.seen).toStrictEqual([]);
    expect(fake.prompts).toStrictEqual([PROMPT]);
    expect(result.stopReason).toBe('max_turns');
    expect(result.finalText).toBe('');
    expect(result.numTurns).toBe(2);
    expect(result.followUps).toBeUndefined();
    expect(result.turns.map((t) => t.toolCalls.map((c) => c.name))).toStrictEqual([
      ['Read', 'Bash'],
    ]);
  });

  it('capped by maxTurns during a follow-up: tool calls count across prompts, the follow-up is counted', async () => {
    const check = turnEnds(['Call it.', 'unsent']);
    const { result, fake } = await runFake(
      [
        [{ kind: 'toolCall', title: 'Read' }, ...prose('One.')],
        [{ kind: 'toolCall', title: 'Bash' }, { kind: 'wait', ms: 5000 }, ...prose('never said')],
      ],
      { onTurnEnd: check.onTurnEnd, maxFollowUps: 3, maxTurns: 2 },
    );

    expect(fake.prompts).toStrictEqual([PROMPT, 'Call it.']);
    expect(check.seen.map((seen) => seen.finalText)).toStrictEqual(['One.']);
    expect(result.stopReason).toBe('max_turns');
    expect(result.followUps).toBe(1);
    expect(result.finalText).toBe('');
    expect(result.turns.map((t) => t.toolCalls.map((c) => c.name))).toStrictEqual([
      ['Read'],
      ['Bash'],
    ]);
  });

  it('capped by maxRejectedSubmits: cancelled at the ceiling, never followed up', async () => {
    const calls: unknown[] = [];
    const check = turnEnds(['Call it.']);
    const { result, fake } = await runFake(
      [
        [
          { kind: 'mcpCall', tool: SUBMIT, args: { verdict: 'a' } },
          { kind: 'mcpCall', tool: SUBMIT, args: { verdict: 'b' } },
          { kind: 'wait', ms: 5000 },
          { kind: 'mcpCall', tool: SUBMIT, args: { verdict: 'c' } },
          ...prose('never said'),
        ],
      ],
      {
        onTurnEnd: check.onTurnEnd,
        maxFollowUps: 3,
        maxRejectedSubmits: 2,
        sessionTools: submitTool(calls),
      },
    );

    expect(calls).toStrictEqual([{ verdict: 'a' }, { verdict: 'b' }]);
    expect(check.seen).toStrictEqual([]);
    expect(fake.prompts).toStrictEqual([PROMPT]);
    expect(result.stopReason).toBe('rejected_submits');
    expect(result.finalText).toBe(REFUSAL);
    expect(result.turns[0]?.toolCalls).toStrictEqual([
      call(1, SUBMIT, { isError: true, resultSummary: REFUSAL }),
      call(2, SUBMIT, { isError: true, resultSummary: REFUSAL }),
    ]);
  });

  it('softMaxTurns: asked once as turn_budget mid-prompt; its string cancels that prompt and is sent next, outside maxFollowUps', async () => {
    const check = turnEnds((snapshot) =>
      snapshot.trigger === 'turn_budget' ? 'Submit now.' : null,
    );
    const { result, fake } = await runFake(
      [
        [
          { kind: 'toolCall', title: 'Read' },
          { kind: 'toolCall', title: 'Bash' },
          { kind: 'wait', ms: 5000 },
          ...prose('never said'),
        ],
        [
          { kind: 'toolCall', title: 'Edit' },
          { kind: 'toolCall', title: 'Write' },
          ...prose('Done.'),
        ],
      ],
      { onTurnEnd: check.onTurnEnd, maxFollowUps: 3, maxTurns: 10, softMaxTurns: 2 },
    );

    expect(fake.prompts).toStrictEqual([PROMPT, 'Submit now.']);
    expect(fake.sessions.size).toBe(1);
    // Asked at the call that reached the count, before its result came back;
    // the second prompt's calls are past the count too, and are not asked.
    expect(check.seen).toStrictEqual([
      {
        trigger: 'turn_budget',
        finalText: '',
        turns: [turn(1, undefined, [call(1, 'Read', { isError: false }), call(2, 'Bash')])],
      },
      {
        trigger: 'end_turn',
        finalText: 'Done.',
        turns: [
          // Bash's own result races the nudge's cancel, so only the call is pinned.
          turn(1, undefined, [
            call(1, 'Read', { isError: false }),
            expect.objectContaining(call(2, 'Bash')) as CapturedToolCall,
          ]),
          turn(2, 'Done.', [
            call(3, 'Edit', { isError: false }),
            call(4, 'Write', { isError: false }),
          ]),
        ],
      },
    ]);
    expect(result.stopReason).toBe('end_turn');
    expect(result.followUps).toBe(1);
    expect(result.finalText).toBe('Done.');
    expect(result.numTurns).toBe(5);
  });

  it('softMaxTurns: a null answer lets the prompt run on; the end of turn is still asked', async () => {
    const check = turnEnds([null, null]);
    const { result, fake } = await runFake(
      [
        [
          { kind: 'toolCall', title: 'Read' },
          { kind: 'toolCall', title: 'Bash' },
          ...prose('One.'),
        ],
        prose('unreached'),
      ],
      { onTurnEnd: check.onTurnEnd, maxFollowUps: 3, softMaxTurns: 2 },
    );

    expect(check.seen.map((seen) => seen.trigger)).toStrictEqual(['turn_budget', 'end_turn']);
    expect(fake.prompts).toStrictEqual([PROMPT]);
    expect(result.followUps).toBeUndefined();
    expect(result.finalText).toBe('One.');
  });

  it('softMaxTurns without maxFollowUps: the nudge is still sent, and its end of turn is not asked', async () => {
    const check = turnEnds((snapshot) =>
      snapshot.trigger === 'turn_budget' ? 'Submit now.' : 'unsent',
    );
    const { result, fake } = await runFake(
      [
        [
          { kind: 'toolCall', title: 'Read' },
          { kind: 'toolCall', title: 'Bash' },
          { kind: 'wait', ms: 5000 },
          ...prose('never said'),
        ],
        prose('Done.'),
        prose('unreached'),
      ],
      { onTurnEnd: check.onTurnEnd, softMaxTurns: 2 },
    );

    expect(check.seen.map((seen) => seen.trigger)).toStrictEqual(['turn_budget']);
    expect(fake.prompts).toStrictEqual([PROMPT, 'Submit now.']);
    expect(result.followUps).toBe(1);
    expect(result.finalText).toBe('Done.');
    expect(result.stopReason).toBe('end_turn');
  });

  it('softMaxTurns at the hard cap: the cap fires first and the nudge is never asked', async () => {
    const check = turnEnds(['Submit now.']);
    const { result } = await runFake(
      [
        [
          { kind: 'toolCall', title: 'Read' },
          { kind: 'toolCall', title: 'Bash' },
          { kind: 'wait', ms: 5000 },
          ...prose('never said'),
        ],
      ],
      { onTurnEnd: check.onTurnEnd, maxFollowUps: 3, maxTurns: 2, softMaxTurns: 2 },
    );

    expect(check.seen).toStrictEqual([]);
    expect(result.stopReason).toBe('max_turns');
  });

  it('softDeadlineAt already passed: asked once as deadline while the first prompt runs; its string is sent next', async () => {
    const check = turnEnds((snapshot) => (snapshot.trigger === 'deadline' ? 'Time is up.' : null));
    const { result, fake } = await runFake(
      [[{ kind: 'wait', ms: 5000 }, ...prose('never said')], prose('Done.')],
      { onTurnEnd: check.onTurnEnd, maxFollowUps: 3, softDeadlineAt: Date.now() - 1 },
    );

    expect(check.seen).toStrictEqual([
      { trigger: 'deadline', finalText: '', turns: [turn(1)] },
      {
        trigger: 'end_turn',
        finalText: 'Done.',
        turns: [turn(1), turn(2, 'Done.')],
      },
    ]);
    expect(fake.prompts).toStrictEqual([PROMPT, 'Time is up.']);
    expect(result.followUps).toBe(1);
    expect(result.stopReason).toBe('end_turn');
    expect(result.numTurns).toBe(1);
  });
});

// ── Cancellation ────────────────────────────────────────────────────────────

describe('cancellation by the abort signal', () => {
  it('an already-aborted signal: the run throws ActivityCancelledError before anything starts', async () => {
    const controller = new AbortController();
    controller.abort();
    const fake = createFakeAcpAgent({ script: [prose('unreached')] });
    const launched: LaunchRun[] = [];

    const failed = await runnerFor(() => fake.spawn(), profileWith({}, launched))
      .run({
        prompt: PROMPT,
        cwd: CWD,
        model: MODEL,
        authMode: 'none',
        signal: controller.signal,
      })
      .catch((error: unknown) => error);

    expect(failed).toBeInstanceOf(ActivityCancelledError);
    expect((failed as Error).message).toBe('activity cancelled');
    expect(launched).toStrictEqual([]);
    expect(fake.prompts).toStrictEqual([]);
  });

  it('aborted mid-prompt: the prompt is cancelled, the session closed, ActivityCancelledError — never a HeadlessRunError, never a follow-up', async () => {
    const controller = new AbortController();
    const check = turnEnds(['Call it.']);
    const fake = createFakeAcpAgent({
      script: [
        [{ kind: 'toolCall', title: 'Bash' }, { kind: 'wait', ms: 5000 }, ...prose('never said')],
        prose('unreached'),
      ],
    });

    const failed = await runnerFor(() => fake.spawn())
      .run({
        prompt: PROMPT,
        cwd: CWD,
        model: MODEL,
        authMode: 'none',
        signal: controller.signal,
        onTurnEnd: check.onTurnEnd,
        maxFollowUps: 3,
        onProgress: (progress) => {
          if (progress.kind === 'tool_use') controller.abort();
        },
      })
      .catch((error: unknown) => error);

    expect(failed).toBeInstanceOf(ActivityCancelledError);
    expect(failed).not.toBeInstanceOf(HeadlessRunError);
    expect(check.seen).toStrictEqual([]);
    expect(fake.prompts).toStrictEqual([PROMPT]);
    expect(fake.sessions.get('fake-1')?.closed).toBe(true);
  });

  it('aborted while onTurnEnd is answering: the follow-up is still sent, then the run throws ActivityCancelledError', async () => {
    const controller = new AbortController();
    const seen: string[] = [];
    const fake = createFakeAcpAgent({ script: [prose('One.'), prose('Two.'), prose('unreached')] });

    const failed = await runnerFor(() => fake.spawn())
      .run({
        prompt: PROMPT,
        cwd: CWD,
        model: MODEL,
        authMode: 'none',
        signal: controller.signal,
        maxFollowUps: 3,
        onTurnEnd: (snapshot) => {
          seen.push(snapshot.finalText);
          controller.abort();
          return Promise.resolve('Call it.');
        },
      })
      .catch((error: unknown) => error);

    expect(failed).toBeInstanceOf(ActivityCancelledError);
    expect(seen).toStrictEqual(['One.']);
    expect(fake.prompts).toStrictEqual([PROMPT, 'Call it.']);
    expect(fake.sessions.get('fake-1')?.closed).toBe(true);
  });
});
