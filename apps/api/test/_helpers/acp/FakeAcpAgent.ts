// code-harness-architecture B2 (§5.3, DD7) — a scripted fake ACP agent.
//
// In-process: the SDK's own agent end (`AgentSideConnection`) over PassThrough
// streams, handed to the client through the same `spawn()` seam a real launch
// profile fills with a child process. A script says what the "agent" says and
// calls, turn by turn; the client side (an `AcpSession`, or a bare
// `ClientSideConnection` in a spec) sees exactly the wire a real harness
// produces. No process, no network — except the MCP call, which really goes
// over HTTP to whatever `mcpServers` entry the session mounted, because that
// hop is the thing worth proving.
//
// The capability set is dsh-acp's (B1): `resume`, `close`, `list`, http MCP,
// no `load`; `configOptions` = `model` (+ `reasoning_effort` when declared);
// resume verifies the cwd (DD10).

import { PassThrough, Readable, Writable } from 'node:stream';

import * as acp from '@agentclientprotocol/sdk';
// eslint-disable-next-line n/no-missing-import
import { Client as McpClient } from '@modelcontextprotocol/sdk/client/index.js';
// eslint-disable-next-line n/no-missing-import
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

/* eslint-disable sonarjs/deprecation, @typescript-eslint/no-deprecated -- `AgentSideConnection` is the SDK's class API for the agent end; the fake wants exactly that. */

type AgentApi = acp.Agent;
type InitializeResponse = Awaited<ReturnType<AgentApi['initialize']>>;
type NewSessionRequest = Parameters<AgentApi['newSession']>[0];
type NewSessionResponse = Awaited<ReturnType<AgentApi['newSession']>>;
type ConfigOptions = NonNullable<NewSessionResponse['configOptions']>;
type PromptRequest = Parameters<AgentApi['prompt']>[0];
type PromptResponse = Awaited<ReturnType<AgentApi['prompt']>>;
type StopReason = PromptResponse['stopReason'];
type McpServerEntry = NewSessionRequest['mcpServers'][number];
type HttpMcpServerEntry = Extract<McpServerEntry, { type: 'http' }>;
type SessionUpdate = Parameters<acp.AgentSideConnection['sessionUpdate']>[0]['update'];
type ToolKind = Extract<SessionUpdate, { sessionUpdate: 'tool_call' }>['kind'];

// ── The script ──────────────────────────────────────────────────────────────

export type FakeStep =
  | { kind: 'text'; text: string }
  | { kind: 'thought'; text: string }
  // A built-in tool the agent "runs" itself. `permission: true` asks the client
  // first; a rejection fails the call and the agent says so.
  // `input` is the call's `rawInput`, sent only when given.
  // `name` is the harness's own tool name (codex-acp sends `exec_command`), `locations` the paths
  // the call names; `reported` sends the `tool_call` that many times (a harness repeating a call);
  // `outcome: 'failed'` ends it failed unasked (Codex's declined or interrupted command).
  | {
      kind: 'toolCall';
      title: string;
      tool?: ToolKind;
      permission?: boolean;
      input?: Record<string, unknown>;
      name?: string;
      locations?: string[];
      reported?: number;
      outcome?: 'failed';
      rawOutput?: unknown;
    }
  // A call to one of the client's MCP tools, over HTTP, exactly as dsh does.
  // The agent then says the result's text (so a spec can read it back). `server` names the
  // mounted server by its entry name; absent, the first one.
  | { kind: 'mcpCall'; tool: string; args: Record<string, unknown>; server?: string }
  // `costUsd`: the cumulative session cost the agent reports with the update (ACP `cost.amount`).
  | { kind: 'usage'; used: number; size?: number; costUsd?: number }
  // The model "working" for up to `ms`: ends early, as `cancelled`, when a
  // cancel lands (the headless runner's soft deadline stops a turn this way).
  | { kind: 'wait'; ms: number }
  // The model "working" until a cancel or a close lands, however long that takes — a held
  // prompt. Every `tickMs` (when given) the agent tells `onEvent` a `tick`, which the process
  // fake turns into an append to its session log: a harness writing its transcript mid-turn.
  | { kind: 'hold'; tickMs?: number }
  | { kind: 'end'; stopReason: StopReason }
  // The prompt fails as dsh-acp fails a turn that ended in an error: a
  // JSON-RPC internal error whose message is `turn failed: <reason>`.
  | { kind: 'fail'; message: string; rpcMessage?: string; data?: unknown };

// One prompt → one turn. The script is consumed in order; a prompt past the
// end of the script ends with `end_turn` and no output.
export type FakeScript = FakeStep[][];

export interface FakeAcpAgentOptions {
  script: FakeScript;
  // Declared reasoning efforts — absent means the route declares none and the
  // `reasoning_effort` config option does not exist (dsh over Ollama).
  efforts?: string[];
  model?: string;
  // `PromptResponse.usage`, which the ACP schema marks unstable. Absent is the
  // default BECAUSE it is dsh's behaviour — dsh-acp returns `stopReason` and
  // nothing else — and a cancelled turn never carries it either way.
  reportUsage?: {
    inputTokens: number;
    outputTokens: number;
    totalTokens: number;
    cachedReadTokens?: number;
  };
  // Told what the agent does to a session as it does it — a prompt it took, a tick of a held
  // prompt. The process fake (`fake-acp-agent-process.ts`) writes these to its session log.
  onEvent?: (sessionId: string, event: FakeAgentEvent) => void;
}

export type FakeAgentEvent = { kind: 'prompt'; turn: number; text: string } | { kind: 'tick' };

// The DD7 seam: what `AcpClient` spawns — a child process's stdio for the
// real thing, two PassThrough streams here.
export interface FakeProcess {
  readonly stdin: Writable;
  readonly stdout: Readable;
  readonly stderr: Readable;
  kill(signal?: NodeJS.Signals): boolean;
  once(
    event: 'exit',
    listener: (code: number | null, signal: NodeJS.Signals | null) => void,
  ): unknown;
}

export interface FakeSessionState {
  cwd: string;
  mcpServers: McpServerEntry[];
  // What the client sent in `_meta` on `session/new`, or null.
  meta: Record<string, unknown> | null;
  model: string;
  effort: string | null;
  closed: boolean;
  turns: number;
}

export interface FakeAcpAgent {
  // Wire it up as the process the client "spawned".
  spawn(): FakeProcess;
  // Serve the agent end over byte streams someone else owns — a real process's stdio.
  serve(input: Readable, output: Writable): void;
  // What the agent saw, for assertions.
  readonly sessions: Map<string, FakeSessionState>;
  readonly prompts: string[];
  readonly permissionAsks: number;
  // Sessions persisted "on disk": what resume can find after the process is gone.
  readonly persisted: Map<string, FakeSessionState>;
}

const PERMISSION_OPTIONS = [
  { optionId: 'allow-once', name: 'Allow', kind: 'allow_once' as const },
  { optionId: 'reject-once', name: 'Reject', kind: 'reject_once' as const },
];

function isHttpEntry(entry: McpServerEntry): entry is HttpMcpServerEntry {
  return 'type' in entry && entry.type === 'http';
}

async function callMcp(
  session: FakeSessionState,
  tool: string,
  args: Record<string, unknown>,
  server?: string,
): Promise<{ text: string; isError: boolean }> {
  const entry = session.mcpServers
    .filter((s) => isHttpEntry(s))
    .find((s) => server === undefined || s.name === server);
  if (entry === undefined) {
    throw new Error(`fake agent: the session mounted no http MCP server ${server ?? ''}`);
  }
  const headers = Object.fromEntries(entry.headers.map((h) => [h.name, h.value]));
  const client = new McpClient({ name: 'fake-acp-agent', version: '0' });
  const transport = new StreamableHTTPClientTransport(new URL(entry.url), {
    requestInit: { headers },
  });
  try {
    await client.connect(transport as unknown as Parameters<McpClient['connect']>[0]);
    const result = (await client.callTool({ name: tool, arguments: args })) as {
      content?: { type: string; text?: string }[];
      isError?: boolean;
    };
    return { text: result.content?.[0]?.text ?? '', isError: result.isError === true };
  } finally {
    await client.close().catch(() => {
      /* a client that will not close is not the call's failure */
    });
  }
}

// Sessions survive the fake "process" the way dsh's survive a restart: a store
// shared by every fake built from the same `persistence` map.
export function createFakeAcpAgent(
  options: FakeAcpAgentOptions,
  persistence: Map<string, FakeSessionState> = new Map<string, FakeSessionState>(),
): FakeAcpAgent {
  const sessions = new Map<string, FakeSessionState>();
  const prompts: string[] = [];
  const state = { permissionAsks: 0, cursor: 0 };
  const cancelled = new Set<string>();
  // Kept so the agent end is not collected while its streams are live.
  const connections: acp.AgentSideConnection[] = [];
  const model = options.model ?? 'qwen3-coder:30b';
  let exitListeners: ((code: number | null, signal: NodeJS.Signals | null) => void)[] = [];

  function configOptions(session: FakeSessionState): ConfigOptions {
    const modelOption = {
      type: 'select' as const,
      id: 'model',
      name: 'Model',
      category: 'model' as const,
      currentValue: session.model,
      options: [{ value: session.model, name: session.model }],
    };
    if (options.efforts === undefined) return [modelOption];
    return [
      modelOption,
      {
        type: 'select' as const,
        id: 'reasoning_effort',
        name: 'Reasoning effort',
        category: 'thought_level' as const,
        currentValue: session.effort ?? options.efforts[0] ?? '',
        options: options.efforts.map((value) => ({ value, name: value })),
      },
    ];
  }

  function requireSession(sessionId: string): FakeSessionState {
    const session = sessions.get(sessionId);
    if (session === undefined) {
      throw acp.RequestError.invalidParams(undefined, `unknown session ${sessionId}`);
    }
    return session;
  }

  function agent(conn: acp.AgentSideConnection): AgentApi {
    const send = (sessionId: string, update: SessionUpdate): Promise<void> =>
      conn.sessionUpdate({ sessionId, update });
    let toolSeq = 0;

    async function runToolCall(
      sessionId: string,
      step: Extract<FakeStep, { kind: 'toolCall' }>,
    ): Promise<StopReason | undefined> {
      toolSeq += 1;
      const toolCallId = `call_${String(toolSeq)}`;
      for (let report = 0; report < (step.reported ?? 1); report += 1) {
        await send(sessionId, {
          sessionUpdate: 'tool_call',
          toolCallId,
          title: step.title,
          kind: step.tool ?? 'execute',
          status: 'in_progress',
          ...(step.name !== undefined && { name: step.name }),
          ...(step.locations !== undefined && {
            locations: step.locations.map((path) => ({ path })),
          }),
          ...(step.input !== undefined && { rawInput: step.input }),
        });
      }
      let status: 'completed' | 'failed' = step.outcome ?? 'completed';
      if (step.permission === true) {
        state.permissionAsks += 1;
        const answer = await conn.requestPermission({
          sessionId,
          toolCall: { toolCallId, title: step.title },
          options: PERMISSION_OPTIONS,
        });
        if (answer.outcome.outcome !== 'selected' || answer.outcome.optionId !== 'allow-once') {
          status = 'failed';
        }
      }
      // A cancel that landed while the ask was open ends the turn here.
      if (cancelled.has(sessionId)) return 'cancelled';
      await send(sessionId, {
        sessionUpdate: 'tool_call_update',
        toolCallId,
        status,
        ...(step.rawOutput !== undefined && { rawOutput: step.rawOutput }),
      });
      if (status === 'failed') {
        await send(sessionId, {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: `The operator rejected ${step.title}.` },
        });
      }
      return undefined;
    }

    async function runMcpCall(
      sessionId: string,
      session: FakeSessionState,
      step: Extract<FakeStep, { kind: 'mcpCall' }>,
    ): Promise<void> {
      toolSeq += 1;
      const toolCallId = `call_${String(toolSeq)}`;
      await send(sessionId, {
        sessionUpdate: 'tool_call',
        toolCallId,
        title: step.tool,
        name: step.tool,
        kind: 'other',
        status: 'in_progress',
      });
      const result = await callMcp(session, step.tool, step.args, step.server);
      await send(sessionId, {
        sessionUpdate: 'tool_call_update',
        toolCallId,
        status: result.isError ? 'failed' : 'completed',
        content: [{ type: 'content', content: { type: 'text', text: result.text } }],
      });
      await send(sessionId, {
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text: result.text },
      });
    }

    // One script step. Returns a stop reason to end the turn with, `'cancelled'`
    // when a cancel landed mid-step, or undefined to carry on.
    async function runStep(
      sessionId: string,
      session: FakeSessionState,
      step: FakeStep,
    ): Promise<StopReason | undefined> {
      switch (step.kind) {
        case 'text': {
          await send(sessionId, {
            sessionUpdate: 'agent_message_chunk',
            content: { type: 'text', text: step.text },
          });
          return undefined;
        }
        case 'thought': {
          await send(sessionId, {
            sessionUpdate: 'agent_thought_chunk',
            content: { type: 'text', text: step.text },
          });
          return undefined;
        }
        case 'toolCall': {
          return runToolCall(sessionId, step);
        }
        case 'mcpCall': {
          await runMcpCall(sessionId, session, step);
          return undefined;
        }
        case 'usage': {
          await send(sessionId, {
            sessionUpdate: 'usage_update',
            used: step.used,
            size: step.size ?? 65_536,
            ...(step.costUsd !== undefined && { cost: { amount: step.costUsd, currency: 'USD' } }),
          });
          return undefined;
        }
        case 'wait': {
          const until = Date.now() + step.ms;
          while (Date.now() < until) {
            if (cancelled.has(sessionId)) return 'cancelled';
            await new Promise((resolve) => setTimeout(resolve, 5));
          }
          return undefined;
        }
        case 'hold': {
          let lastTick = Date.now();
          while (!cancelled.has(sessionId)) {
            await new Promise((resolve) => setTimeout(resolve, 5));
            if (step.tickMs !== undefined && Date.now() - lastTick >= step.tickMs) {
              lastTick = Date.now();
              options.onEvent?.(sessionId, { kind: 'tick' });
            }
          }
          return 'cancelled';
        }
        case 'end': {
          return step.stopReason;
        }
        case 'fail': {
          if (step.rpcMessage !== undefined) {
            throw new acp.RequestError(-32_603, step.rpcMessage, step.data);
          }
          throw acp.RequestError.internalError(step.data, `turn failed: ${step.message}`);
        }
        default: {
          return undefined;
        }
      }
    }

    return {
      initialize: (): InitializeResponse => ({
        protocolVersion: acp.PROTOCOL_VERSION,
        agentCapabilities: {
          loadSession: false,
          mcpCapabilities: { http: true, sse: false },
          promptCapabilities: { image: false, audio: false, embeddedContext: false },
          sessionCapabilities: { list: {}, resume: {}, close: {} },
        },
        agentInfo: { name: 'fake-acp-agent', version: '0' },
      }),

      // dsh-acp: immediate success, no authentication required.
      authenticate: () => ({}),

      newSession: (params: NewSessionRequest): NewSessionResponse => {
        const id = `fake-${String(sessions.size + persistence.size + 1)}`;
        const session: FakeSessionState = {
          cwd: params.cwd,
          mcpServers: params.mcpServers,
          meta: params._meta ?? null,
          model,
          effort: null,
          closed: false,
          turns: 0,
        };
        sessions.set(id, session);
        persistence.set(id, session);
        return { sessionId: id, configOptions: configOptions(session) };
      },

      // dsh-acp: the canonical workspace is verified (DD10).
      resumeSession: (params) => {
        const stored = persistence.get(params.sessionId);
        if (stored === undefined) {
          throw acp.RequestError.invalidParams(undefined, `unknown session ${params.sessionId}`);
        }
        if (stored.cwd !== params.cwd) {
          throw acp.RequestError.invalidParams(
            undefined,
            `session cwd does not match: ${params.cwd}`,
          );
        }
        const session: FakeSessionState = {
          ...stored,
          mcpServers: params.mcpServers ?? stored.mcpServers,
          closed: false,
        };
        sessions.set(params.sessionId, session);
        persistence.set(params.sessionId, session);
        return { configOptions: configOptions(session) };
      },

      closeSession: (params) => {
        const session = sessions.get(params.sessionId);
        if (session !== undefined) {
          session.closed = true;
          cancelled.add(params.sessionId);
        }
        return {};
      },

      setSessionConfigOption: (params) => {
        const session = requireSession(params.sessionId);
        const value = String(params.value);
        if (params.configId === 'model') {
          session.model = value;
        } else if (params.configId === 'reasoning_effort' && options.efforts?.includes(value)) {
          session.effort = value;
        } else {
          throw acp.RequestError.invalidParams(
            undefined,
            `unknown config option ${params.configId}=${value}`,
          );
        }
        return { configOptions: configOptions(session) };
      },

      prompt: async (params: PromptRequest): Promise<PromptResponse> => {
        const session = requireSession(params.sessionId);
        cancelled.delete(params.sessionId);
        const text = params.prompt
          .map((block) => (block.type === 'text' ? block.text : `[${block.type}]`))
          .join('');
        prompts.push(text);
        session.turns += 1;
        options.onEvent?.(params.sessionId, { kind: 'prompt', turn: session.turns, text });
        const steps = options.script[state.cursor] ?? [];
        state.cursor += 1;
        let stopReason: StopReason = 'end_turn';
        for (const step of steps) {
          if (cancelled.has(params.sessionId)) return { stopReason: 'cancelled' };
          const outcome = await runStep(params.sessionId, session, step);
          if (outcome === 'cancelled') return { stopReason: 'cancelled' };
          if (outcome !== undefined) stopReason = outcome;
        }
        return {
          stopReason,
          ...(options.reportUsage === undefined ? {} : { usage: options.reportUsage }),
        };
      },

      cancel: (params): void => {
        cancelled.add(params.sessionId);
      },
    };
  }

  // `Writable.toWeb` / `Readable.toWeb` are what the SDK's own example uses
  // for a child's stdio.
  function serve(input: Readable, output: Writable): void {
    const stream = acp.ndJsonStream(Writable.toWeb(output), Readable.toWeb(input));
    connections.push(new acp.AgentSideConnection((conn) => agent(conn), stream));
  }

  return {
    sessions,
    prompts,
    persisted: persistence,
    get permissionAsks() {
      return state.permissionAsks;
    },
    serve,
    spawn(): FakeProcess {
      // The client writes to `toAgent` and reads `toClient`; the agent the
      // other way round. Both sides see byte streams, as over a child's stdio.
      const toAgent = new PassThrough();
      const toClient = new PassThrough();
      const stderr = new PassThrough();
      serve(toAgent, toClient);
      exitListeners = [];
      return {
        stdin: toAgent,
        stdout: toClient,
        stderr,
        kill: () => {
          toClient.end();
          toAgent.end();
          // Fired once, like a real process's `exit`.
          const listeners = exitListeners.splice(0);
          for (const listener of listeners) listener(null, 'SIGTERM');
          return true;
        },
        once: (_event, listener) => {
          exitListeners.push(listener);
          return connections.length;
        },
      };
    },
  };
}
