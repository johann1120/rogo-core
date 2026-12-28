// The contract a harness folder fulfils to run over ACP (design §5, plan B3).
//
// `AcpSession` / `AcpHeadlessRunner` are written once; what differs per
// harness is HOW IT IS LAUNCHED — the binary, its flags, the env it needs, the
// files Rogo writes for one run, which `set_config_option`s carry model and
// effort, how its tool names map onto the contract vocabulary, and which of
// the capability-gated calls it declares. That is a launch profile: a small
// object under `harnesses/<id>/launch-profile.ts`, and nothing else.

import type { Readable, Writable } from 'node:stream';
import type { ErrorClass } from '../../../../../models/core/domain/providers/errors.js';
import type { ModelRoute } from '../../../../../models/core/domain/providers/route.js';
import type { UsageSnapshot } from '../../../../../models/core/domain/subscriptions/subscription.js';
import type { ModelRequest, ShellObservation, TokenUsage } from '../../../../core/domain/agent.js';
import type { Effort } from '../../../../core/domain/execution-profile.js';
import type { SessionTranscriptEntry } from '../../../../core/domain/session-transcript.js';

// What one run needs the harness told — the shared adapters compute it from
// the port params; the profile turns it into args, env, files and options.
export interface LaunchRun {
  readonly model: string;
  // Where the tokens come from: the provider the model names, its URL, its
  // credential variable and the served name — resolved from the provider rows
  // by the registry when the run starts (_plans/llm-provider-design, D2). The
  // profile translates it and never looks a provider up itself.
  //
  // Null exactly when the harness owns its model access (its declaration's
  // `modelApis: []` — Codex, Grok): it reaches its vendor itself, so there is
  // no provider to route through (subscription-fallback D3). `model` is then
  // the harness's own model id.
  readonly route: ModelRoute | null;
  readonly contextWindow: number | null;
  readonly effort: Effort | null;
  readonly fast?: boolean;
  readonly permissionMode: 'default' | 'acceptEdits' | 'plan' | 'bypassPermissions';
  readonly authMode: 'subscription' | 'api_key' | 'none';
  // `[]` means the workspace's own instructions (AGENTS.md, CLAUDE.md) are
  // NOT loaded — the structured-contract runs; `['project']` loads them.
  readonly settingSources: readonly ('user' | 'project' | 'local')[];
  readonly systemPromptAppend: string | null;
  // The run's built-in tool surface, in contract names (`Read`, `Bash`):
  // `tools` is the base set (null = the harness's own full set) and
  // `disallowedTools` is removed from it. The profile must LOAD nothing
  // outside it. The headless permission policy cannot stand in for that: at
  // `bypassPermissions` the harness never asks, so the policy is never
  // consulted — a dsh code reviewer whose contract forbids Bash ran
  // `npm run check` five times (prod CR-1, 2026-09-26).
  //
  // The one exception is a checked run (`lookOnly`): a look-only run of a
  // harness that cannot hold one, which works in its own copy of the worktree.
  // There the profile may load what the harness reads with — Codex's shell —
  // because what it writes is thrown away (codex-look-only-steps.md).
  readonly tools: readonly string[] | null;
  readonly disallowedTools: readonly string[];
  readonly cwd: string;
  // Set on a look-only run the subscription gate runs in a copy of the
  // worktree (`RunParams.lookOnly`). Absent on every other run.
  readonly lookOnly?: 'checked';
  // Every server Rogo hosts for this run — its session tools, and a hosted
  // session's toolsets: each one's name, its URL on the loopback host and its
  // bearer token. A harness that takes MCP servers through its own configuration
  // (`mcpInConfig`) mounts them from here; every other one is handed them on
  // `session/new`.
  readonly mcp: readonly McpMount[];
  // A directory this run may write its files into; removed after the run.
  readonly tmpDir: string;
}

export interface McpMount {
  readonly name: string;
  readonly url: string;
  readonly token: string;
}

export interface LaunchFile {
  readonly path: string;
  readonly content: string;
}

export interface ConfigOption {
  readonly id: string;
  readonly value: string;
}

// What a harness's own session record says about one run
// (`LaunchProfile.recordedSession`).
export interface RecordedSession {
  // The run's usage across every request; null when the record holds none,
  // and the folded `usage_update` then stands.
  readonly usage: TokenUsage | null;
  // In the order they were sent; empty when the record holds none.
  readonly requests: ModelRequest[];
  // The scripts the model had evaluated, as the harness's own record holds them: the calls of a
  // script tool the wire never reports (Codex's `exec` cells). Absent: the harness has no such tool.
  readonly scriptCalls?: readonly RecordedScriptCall[];
}

export interface RecordedScriptCall {
  readonly id: string;
  readonly script: string;
}

// The slice of a child process the client drives — a real `ChildProcess`, or
// the fake's PassThrough streams (DD7).
export interface AcpProcess {
  readonly stdin: Writable;
  readonly stdout: Readable;
  readonly stderr: Readable;
  kill(signal?: NodeJS.Signals): boolean;
  once(
    event: 'exit',
    listener: (code: number | null, signal: NodeJS.Signals | null) => void,
  ): unknown;
}

// The MCP TypeScript SDK's default request timeout (`DEFAULT_REQUEST_TIMEOUT_MSEC`): what an ACP
// harness's MCP client waits for a tool call when its profile declares nothing else.
export const DEFAULT_MCP_TOOL_TIMEOUT_MS = 60_000;

export interface LaunchProfile {
  readonly id: string;
  // The absolute binary to spawn. Throws, naming the install command, when
  // the runtime is not installed — checked on the spawn path, not at boot.
  command(): string;
  args(run: LaunchRun): string[];
  // The child's environment, complete (the parent's env is NOT inherited by
  // default: the profile decides what leaks through, credentials above all).
  env(run: LaunchRun, parent: NodeJS.ProcessEnv): Record<string, string | undefined>;
  // Files written under `run.tmpDir` before the spawn (a patch, a settings
  // document, a context file).
  files(run: LaunchRun): LaunchFile[];
  // `session/set_config_option`s to send after `session/new` — model, effort.
  // An option the agent does not advertise is skipped with a log line, never
  // a failure: dsh over a route that declares no efforts has no
  // `reasoning_effort` (B1 check 7).
  configOptions(run: LaunchRun): ConfigOption[];
  // Harness tool name → contract name (`bash` → `Bash`), for labels and
  // categories the UI already knows how to render. Unknown names pass through.
  readonly toolNames: ReadonlyMap<string, string>;
  // The names of Rogo's vocabulary (`ROGO_TOOL_VOCABULARY`) this harness has no tool of its own
  // for, each with why and what holds it instead (model-step-tools 1.4): a contract that allows or
  // denies one of these is not translated on this harness, and says so here rather than silently.
  // Every vocabulary name is either a value of `toolNames` or a key here
  // (`harness-tool-vocabulary.spec.ts`).
  readonly untranslatedTools: ReadonlyMap<string, string>;
  // The shell call a reported tool call is, in Rogo's one shape (model-step-tools 12.1), or null
  // when it ran no shell — read by the turn audit, which classifies it. Optional: absent, a call
  // whose name maps to `Bash` with a string `command` is one (`defaultShellCall`). A harness that
  // reports its shell in its own shape (Codex reports a read as "Read file 'x'", with no command)
  // says how here.
  shellCall?(call: ReportedToolCall): ShellObservation | null;
  // The script a reported call ran inside, in words, or null: a harness with a tool that evaluates
  // text the model wrote reports a call made from inside it in its own way. Absent: no such tool.
  scriptCall?(call: ReportedToolCall): string | null;
  // Which capability-gated call resumes a session (dsh: `resume`, no `load`).
  readonly resume: 'load' | 'resume' | 'none';
  // Whether the agent advertises `session/close` (dsh does — quiescent cancel,
  // drain, persistence flush; what `resume` reads back).
  readonly close: boolean;
  // Where this harness keeps what must outlive a container (D6).
  stateDir(dataDir: string): string;
  // What the harness itself recorded about the run — its cost, and each model
  // request it sent — read back once, after `session/close` has flushed its
  // log. Optional: a harness that keeps no such record does not implement it,
  // and its runs record no requests.
  //
  // `model` is the run's requested model (`LaunchRun.model`), passed on every
  // read: a record whose requests name no model of their own takes it. A
  // profile whose record names the model ignores it.
  //
  // It exists because the wire carries neither. ACP's `usage_update` is
  // context occupancy only (`used` / `size`), and `PromptResponse.usage` is
  // unstable and optional — an agent may never send it, and a run CANCELLED at
  // a cap has no final response to carry it at all. Without this seam every
  // such run reports `outputTokens: 0` for work it demonstrably did, which
  // reads as "the model returned nothing". And no ACP message marks where a
  // request starts, when its first token came or how much the cache served.
  //
  // `null` = no record was found. Never throws for a missing or unparsable
  // log — an unreadable record is missing information, not a failed run.
  recordedSession?(run: {
    sessionId: string;
    cwd: string;
    model: string;
  }): Promise<RecordedSession | null>;
  // The requests the harness has committed so far, read WHILE the run goes —
  // the live budget prices each as it lands (llm-provider-design D9, Phase
  // 4c). Optional: a harness whose record is written only at close has no live
  // budget. Never throws for a missing or partial record: it is `[]`.
  liveRequests?(run: { sessionId: string; cwd: string }): Promise<readonly ModelRequest[]>;
  // The absolute path of the session record this harness wrote for the run,
  // once `session/close` has flushed it. Optional, and `null` when the harness
  // keeps none or it cannot be found.
  //
  // It is here rather than derived by a caller because the layout is the
  // HARNESS's, and a caller that reconstructed it would be branching on a
  // harness id — the one thing nothing outside `harnesses/<id>/` may do. The
  // path goes onto the activity record so a failed step names the file that
  // explains it, instead of leaving an operator to glob a state directory.
  sessionLogPath?(run: { sessionId: string; cwd: string }): Promise<string | null>;
  // Every file and folder the harness wrote this session's transcript to, as
  // absolute paths — the widening of `sessionLogPath` a run record copies at
  // capture (_plans/cr-retro/run-analysis-service.md, 2.3). Optional: absent,
  // the session log alone is the transcript. A folder is copied whole. Never
  // throws for a missing record: it is `[]`.
  transcriptFiles?(run: { sessionId: string; cwd: string }): Promise<string[]>;
  // The session's transcript as entries, read from the harness's own file while the run is still
  // going (_plans/cr-live-session-transcript-tool.md, 2.3): what the model said, the tools it
  // called and what they returned. Optional: absent, the harness keeps no transcript Rogo reads.
  // Null when the file is not there. Never throws for a missing or torn record.
  // `copied`: the CR store's copy of the session's files, read in place of the harness's own once
  // the run ended (one-cr-store 7.3).
  readTranscript?(run: {
    sessionId: string;
    cwd: string;
    copied?: readonly { readonly relative: string; readonly content: Uint8Array }[];
  }): Promise<SessionTranscriptEntry[] | null>;
  // Whether a failed prompt is the harness saying the model ENDED ITS TURN
  // WITH NO CONTENT — a completed reply carrying no text and no tool call.
  // Optional: a harness that reports that as an ordinary end of turn does not
  // implement it.
  //
  // It exists because dsh does not: it turns an empty `stop` into an
  // `EMPTY_RESPONSE` error, retries it, and fails the prompt. A model that has
  // already submitted and has nothing left to say ends exactly that way (prod
  // 2026-09-25, `release_planner` on gpt-6-luna: accepted submit, then six
  // empty replies, step failed). The runner treats a prompt this names as an
  // `end_turn`, so the completion checks decide — not the harness's error.
  emptyTurn?(error: unknown): boolean;
  // Whether a failed prompt is the MODEL CALL failing upstream — the provider
  // or the route answering with an error the harness gave up on — as opposed
  // to the harness itself breaking. Optional: without it no failed prompt is
  // retried.
  //
  // It exists because such a failure is about one request, not the run: CR-2's
  // phase-2 code review died on one malformed provider response ("invalid or
  // incomplete DSML tool-call block") and the whole step parked for a person's
  // Resume, which re-ran it from its start. The runner re-prompts the SAME
  // session instead, a bounded number of times (pipeline-efficiency #5).
  upstreamError?(error: unknown): boolean;
  // What a failed prompt says went wrong with the provider (D10): a rate
  // limit, an unreachable host, a server error, a timeout, a bad request, a
  // refused credential. Optional: without it every failure is `unknown`. The
  // harness is the one that knows how its failures read.
  errorClass?(error: unknown): ErrorClass;
  // The harness takes Rogo's MCP servers through its own configuration, built
  // from `LaunchRun.mcp` (Codex: a server's tools are otherwise deferred and
  // asked for on every call), so `session/new` sends none. Absent: false.
  readonly mcpInConfig?: boolean;
  // How long the harness's MCP client waits for one call to Rogo's tools before it gives up on it
  // (11-rogo-toolsets, A2.0): a tool that waits on a person (an act's card) returns before it.
  // Absent: `DEFAULT_MCP_TOOL_TIMEOUT_MS`, the MCP SDK's own request timeout, which a client built
  // on it keeps unless it says otherwise.
  readonly mcpToolTimeoutMs?: number;
  // Where the subscription's plan stood after the run, as the harness itself
  // recorded it (subscription-fallback D7) — read after the close, like
  // `recordedSession`. Optional; null when nothing was recorded. Never throws.
  planUsage?(run: { sessionId: string; cwd: string }): Promise<UsageSnapshot | null>;
  // What `session/new` (and a resume) carries in `_meta` for this run, beyond
  // the wire's own fields — Grok's tool allowlist, which is what holds its
  // read-only runs. Optional; null sends none.
  sessionMeta?(run: LaunchRun): Record<string, unknown> | null;
  // Rogo's activity instructions go at the head of the run's first prompt
  // (`promptWithInstructions`): the harness has no seam for them as system
  // text, or its only seam is an environment variable, which the kernel caps
  // (`MAX_ENV_VALUE_BYTES`). Absent: false — they go where the profile puts
  // them (a file, a config).
  readonly instructionsInPrompt?: boolean;
  // Known per-input transport cap, in Unicode code points. Absent means no known cap;
  // it is independent of UTF-8 telemetry, section warnings and the model's token window.
  readonly maxInputCharacters?: number;
  // When a used-up plan comes back, where the failure says
  // (subscription-fallback D7). Optional: null or absent is "not said", and an
  // `exhausted` cooldown then lasts an hour.
  resetsAt?(error: unknown): Date | null;
}

// A tool call as the harness reported it on `tool_call` (`acp/fold.ts`): its own name, title, kind,
// raw input and the paths it named (`locations`).
export interface ReportedToolCall {
  // The harness's id of the call; absent where the caller holds none.
  readonly id?: string;
  readonly name: string;
  readonly title: string;
  readonly kind: string;
  readonly input: Record<string, unknown>;
  readonly locations: readonly string[];
}

// The shell call of a harness that reports its shell as a tool named `Bash` in its map, with the
// command line as `command` (a string, or argv words joined by spaces); null for any other call.
export function defaultShellCall(
  call: ReportedToolCall,
  toolNames: ReadonlyMap<string, string>,
): ShellObservation | null {
  if ((toolNames.get(call.name) ?? call.name) !== 'Bash') return null;
  const command = commandOf(call.input['command']);
  return command === null ? null : { command, paths: call.locations };
}

// A reported command as one line: a string as it is, argv words joined by spaces.
export function commandOf(value: unknown): string | null {
  if (typeof value === 'string') return value;
  if (Array.isArray(value) && value.every((word) => typeof word === 'string')) {
    return value.join(' ');
  }
  return null;
}

// A run's first prompt: the caller's, with the activity's instructions at its head for a harness
// that takes them there (`instructionsInPrompt`) — not on a resumed session, which already holds
// them (01-session-resume). The prompt travels over the harness's stdin, which has no size cap.
export function promptWithInstructions(
  profile: Pick<LaunchProfile, 'instructionsInPrompt'>,
  prompt: string,
  instructions: string | null | undefined,
  resumed: boolean,
): string {
  if (profile.instructionsInPrompt !== true || resumed) return prompt;
  if (instructions === undefined || instructions === null || instructions === '') return prompt;
  return `${instructions}\n\n---\n\n${prompt}`;
}

// The kernel's cap on one environment string, `NAME=value` and its NUL included (Linux
// MAX_ARG_STRLEN, 32 pages of 4 KiB). Past it `spawn` fails with a bare `E2BIG`.
export const MAX_ENV_VALUE_BYTES = 128 * 1024;

// The environment entries too long to start a process with, longest first — checked before the
// spawn, so the failure names the variable instead of reading `spawn E2BIG`.
export function oversizedEnvEntries(
  env: Readonly<Record<string, string | undefined>>,
): { name: string; bytes: number }[] {
  return Object.entries(env)
    .flatMap(([name, value]) => {
      if (value === undefined) return [];
      const bytes = Buffer.byteLength(`${name}=${value}`, 'utf8') + 1;
      return bytes > MAX_ENV_VALUE_BYTES ? [{ name, bytes }] : [];
    })
    .toSorted((a, b) => b.bytes - a.bytes);
}
