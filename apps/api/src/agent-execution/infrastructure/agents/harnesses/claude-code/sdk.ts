// The ONE file in the repo that names '@anthropic-ai/claude-agent-sdk'.
//
// Two things live here and nowhere else:
//
//   1. `loadSdk()` — the lazy `import(specifier)`. The specifier is a widened
//      `string` so TS treats the import as dynamic: the SDK module (and its
//      subprocess/credential machinery) is NOT loaded at import time, so the
//      default unit suite never touches it. The package itself is a plain
//      `dependencies` entry and is always installed.
//   2. The narrow shapes our adapters consume, each pinned to the SDK's real
//      `sdk.d.ts` types by a compile-time assertion below. A breaking SDK
//      change fails `pnpm typecheck` HERE, in this file, and nowhere else.
//
// The real types are pulled in with `import type` only, so nothing survives
// into the emitted JS (`verbatimModuleSyntax: true`).

import path from 'node:path';
import type { Readable, Writable } from 'node:stream';
import type {
  CanUseTool,
  PermissionResult,
  PreToolUseHookInput,
  Query,
  SDKAssistantMessage,
  SDKMessage,
  SDKPartialAssistantMessage,
  SDKRateLimitEvent,
  SDKResultMessage,
  SDKSystemMessage,
  SDKToolProgressMessage,
  SDKToolUseSummaryMessage,
  SDKUserMessage,
  SdkMcpToolDefinition,
  Settings,
  SpawnedProcess,
  SpawnOptions,
  SyncHookJSONOutput,
} from '@anthropic-ai/claude-agent-sdk';
import { truncate } from '@rogo/api-schemas/primitives';
import type { Logger } from 'pino';

// Aliased: `buildSubprocessEnv` has its own local `env` (the subprocess's).
import { env as appEnv } from '../../../../../env.js';
import {
  CLAUDE_CODE_API_KEY_FOR,
  CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS,
  CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH,
  CLAUDE_CODE_USE_API_KEY,
  type ClaudeApiKeyUse,
} from '../../../../../platform/core/domain/settings/harnesses.js';
import { resolveSetting } from '../../../../../platform/core/domain/settings/resolve.js';
import {
  GLOBAL_SCOPE,
  type Setting,
  type SettingKind,
} from '../../../../../platform/core/domain/settings/setting.js';
import type { ISettings } from '../../../../../platform/core/ports/Settings.port.js';
import { inheritedEnv } from '../subprocess-env.js';

// Real SDK types, re-exported so callers never need the specifier.
export type {
  CanUseTool,
  Options,
  PermissionResult,
  Query,
  SDKAssistantMessage,
  SDKMessage,
  SDKResultMessage,
  SDKUserMessage,
} from '@anthropic-ai/claude-agent-sdk';

// ── The single lazy import ──────────────────────────────────────────────────

export async function loadSdk(): Promise<SdkModule> {
  // The `: string` annotation is load-bearing — it widens the value off its
  // string-literal type so TS treats the import as dynamic and never hoists
  // the SDK into the module graph at compile time. Do not remove it.
  // eslint-disable-next-line @typescript-eslint/no-inferrable-types
  const specifier: string = '@anthropic-ai/claude-agent-sdk';
  return (await import(specifier)) as SdkModule;
}

// ── Narrow consumption shapes ───────────────────────────────────────────────

// Content blocks, as our adapters read them. Assistant messages carry
// text/tool_use blocks; user messages carry tool_result blocks.
export interface SdkContentBlock {
  type: string;
  text?: string;
  name?: string;
  id?: string;
  input?: Record<string, unknown>;
  tool_use_id?: string;
  content?: unknown;
  is_error?: boolean;
}

// Per-message token usage. `input_tokens` is the UNCACHED input alone — the
// Anthropic API reports what the prompt cache served in two separate counters,
// and a run with a warm cache reports single digits here for a six-figure
// prompt. Anything that means "how big was the prompt" must add all three
// (cr-test-pipeline-latency Phase 1).
interface SdkUsage {
  input_tokens?: number;
  output_tokens?: number;
  // Nullable, not just optional: the SDK types the assistant message's cache
  // counters as `number | null`, and `?? 0` is what reads them either way.
  cache_read_input_tokens?: number | null;
  cache_creation_input_tokens?: number | null;
}

// The union of every field either adapter reads off a streamed message. Loose
// on purpose — one `for await` walks assistant, user, stream_event and result
// frames — but every field is proved against the real type below.
export interface SdkMessage {
  type: string;
  subtype?: string;
  session_id?: string;
  model?: string;
  // Present only on a SUCCESS result (SDKResultSuccess). Absent on errors.
  result?: string;
  // Present on an ERROR result (SDKResultError): the failure messages and flag.
  // subtype on an error is one of error_during_execution / error_max_turns /
  // error_max_budget_usd / error_max_structured_output_retries.
  errors?: string[];
  is_error?: boolean;
  stop_reason?: string | null;
  total_cost_usd?: number;
  num_turns?: number;
  duration_ms?: number;
  message?: {
    // assistant: the API message's id. One model turn streams as several assistant messages
    // (one per content block — a text and a tool_use, say) that share it.
    id?: string;
    content?: SdkContentBlock[];
    usage?: SdkUsage;
  };
  // assistant (and user, stream_event): the `Task` tool_use whose subagent produced the message;
  // null on the main agent's own.
  parent_tool_use_id?: string | null;
  // stream_event (partial assistant) payload.
  event?: {
    type?: string;
    delta?: { type?: string; text?: string };
  };
  usage?: SdkUsage;
  // tool_progress: a heartbeat while one tool runs. Drives the session's
  // `tool.progress` (transient) event so a long step shows a live counter.
  tool_use_id?: string;
  tool_name?: string;
  elapsed_time_seconds?: number;
  // tool_use_summary: the model's own one-line receipt for a run of tool
  // calls. Becomes `tool.run.summary` — the WorkReceipt line — instead of the
  // client inventing "used N tools".
  summary?: string;
  preceding_tool_use_ids?: string[];
  // assistant: why the API turn failed, when it did (`rate_limit`,
  // `authentication_failed`, `overloaded`, …) — subscription-fallback D7.
  error?: string;
  // rate_limit_event: where the subscription's plan stands.
  rate_limit_info?: SdkRateLimitInfo;
}

// The plan's state as a `rate_limit_event` carries it (SDK 0.3.281). The
// window percentages arrive only in `unifiedWindows`, which the CLI sends on
// every event and the SDK's typings do not declare (spike 2026-10-03):
// `utilization` 0–1, `resetsAt` epoch seconds.
export interface SdkRateLimitInfo {
  status: string;
  resetsAt?: number;
  rateLimitType?: string;
  utilization?: number;
  overageStatus?: string;
  overageResetsAt?: number;
  isUsingOverage?: boolean;
  overageInUse?: boolean;
  unifiedWindows?: Record<string, { utilization?: number; resetsAt?: number } | undefined>;
}

// A user turn we PRODUCE and feed into streaming-input mode.
export interface SdkUserMessage {
  type: 'user';
  message: { role: 'user'; content: string };
  parent_tool_use_id: null;
  session_id: string;
  // Steer vs queue: 'now' interrupts at the next tool boundary, 'next' runs
  // after the current turn, 'later' queues behind everything.
  priority?: 'now' | 'next' | 'later';
}

// `updatedInput` is OPTIONAL and REPLACES the tool input when present — an
// allow must pass the ORIGINAL input through (or omit the field), never `{}`,
// or the tool runs with empty args.
export type SdkPermissionResult =
  | { behavior: 'allow'; updatedInput?: Record<string, unknown> }
  | { behavior: 'deny'; message: string };

// The third argument the SDK hands `options.canUseTool` — only the fields the
// interactive session actually reads.
export interface SdkCanUseToolOptions {
  signal: AbortSignal;
  toolUseID: string;
  // The path outside the allowed directories that turned the call into an ask —
  // the CLI's route for a Bash command reaching outside `cwd` plus
  // `additionalDirectories`, which `blockReadsOutsideWorkingDirectories` does not
  // fence (_plans/chats-read-code.md, 1.7).
  blockedPath?: string;
  // Why the CLI asked.
  decisionReason?: string;
}

// The inline settings the interactive session hands `options.settings` (the
// `--settings` flag source, on even with `settingSources: []`). Only the one
// permission it sets: Read, Grep, Glob and LSP refused outside the working
// directories in every permission mode, checked before `allowedTools` and
// `canUseTool` (_plans/chats-read-code.md, 1.7, spike on SDK 0.3.281). A type
// alias, not an interface: the SDK's `Settings` has an index signature, which only
// an alias's implicit one satisfies in the proof below.
// eslint-disable-next-line @typescript-eslint/consistent-type-definitions
export type SdkSessionSettings = {
  permissions: { blockReadsOutsideWorkingDirectories: true };
};

export interface SdkQueryHandle extends AsyncIterable<SdkMessage> {
  // `unknown`, not `void`: 0.3.243 started resolving this with a control
  // response. We await it for the side effect and read nothing off it, so the
  // narrowest honest declaration is "it resolves" — and a `void` return type
  // would fail the assignability proof below the moment the SDK returns
  // anything at all.
  interrupt(): Promise<unknown>;
  streamInput(stream: AsyncIterable<SdkUserMessage>): Promise<void>;
}

// In-process MCP tool result (CallToolResult) — the wire shape the SDK's
// `tool()` handler must return.
// A `type`, not an `interface`, on purpose: the SDK's CallToolResult carries an
// index signature, and only a type alias gets the implicit index-signature
// compatibility that makes the `SdkContractProof` entry below hold.
// eslint-disable-next-line @typescript-eslint/consistent-type-definitions
export type SdkToolResult = {
  content: ({ type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string })[];
  isError?: boolean;
};

// PreToolUse hook callback input/output.
export interface SdkHookInput {
  hook_event_name?: string;
  tool_name?: string;
  tool_input?: unknown;
  tool_use_id?: string;
}

export interface SdkHookOutput {
  hookSpecificOutput?: {
    hookEventName: 'PreToolUse';
    permissionDecision?: 'allow' | 'deny' | 'ask';
    permissionDecisionReason?: string;
  };
}

// `options.spawnClaudeCodeProcess` (sdk.d.ts:2377): what the SDK hands a custom spawner, and the
// process it expects back. Rogo's is the leash (01-session-resume, Decision 1, layer 2).
export interface SdkSpawnOptions {
  command: string;
  args: string[];
  cwd?: string;
  env: Record<string, string | undefined>;
  signal: AbortSignal;
}

type SdkExitListener = (code: number | null, signal: NodeJS.Signals | null) => void;

export interface SdkSpawnedProcess {
  stdin: Writable;
  stdout: Readable;
  readonly killed: boolean;
  readonly exitCode: number | null;
  readonly signalCode?: NodeJS.Signals | null;
  kill(signal: NodeJS.Signals): boolean;
  on(event: 'exit', listener: SdkExitListener): void;
  on(event: 'error', listener: (error: Error) => void): void;
  once(event: 'exit', listener: SdkExitListener): void;
  once(event: 'error', listener: (error: Error) => void): void;
  off(event: 'exit', listener: SdkExitListener): void;
  off(event: 'error', listener: (error: Error) => void): void;
}

// The SDK surface both adapters touch. `query` is called with either a plain
// string prompt (headless single-shot) or an async iterable of user messages
// (streaming-input session); both return the same handle.
export interface SdkModule {
  query: (args: {
    prompt: string | AsyncIterable<SdkUserMessage>;
    options: Record<string, unknown>;
  }) => SdkQueryHandle;
  createSdkMcpServer: (options: { name: string; version?: string; tools: unknown[] }) => unknown;
  tool: (
    name: string,
    description: string,
    inputSchema: Record<string, unknown>,
    handler: (args: Record<string, unknown>, extra: unknown) => Promise<SdkToolResult>,
  ) => unknown;
}

// ── Compile-time assertions against the real sdk.d.ts ───────────────────────
//
// `Assignable<T, U>` fails to compile unless T is assignable to U. Each line
// below pins one field or shape we depend on. Direction matters:
//   - values we CONSUME  → assert real is assignable to ours
//   - values we PRODUCE  → assert ours is assignable to real
// Nothing here emits; the whole block is erased.

type Assignable<T extends U, U> = T;

type AssistantBlock = SDKAssistantMessage['message']['content'][number];
type UserContent = SDKUserMessage['message']['content'];
type UserBlock = UserContent extends readonly (infer B)[] ? B : never;
type TextBlock = Extract<AssistantBlock, { type: 'text' }>;
type ToolUseBlock = Extract<AssistantBlock, { type: 'tool_use' }>;
type ToolResultBlock = Extract<UserBlock, { type: 'tool_result' }>;

// Exported only so `noUnusedLocals` counts the assertions as used. Nothing
// imports it; its whole job is to be typechecked. Every entry is a proof —
// if one stops holding, the SDK changed under us and this file fails to build.
export type SdkContractProof = [
  // Consumed — every field our stream walker reads still exists, still typed
  // the way we read it.
  Assignable<SDKMessage['type'], SdkMessage['type']>,
  Assignable<SDKMessage['session_id'], SdkMessage['session_id']>,
  Assignable<SDKResultMessage['subtype'], SdkMessage['subtype']>,
  Assignable<SDKResultMessage['total_cost_usd'], SdkMessage['total_cost_usd']>,
  Assignable<SDKResultMessage['num_turns'], SdkMessage['num_turns']>,
  Assignable<SDKResultMessage['duration_ms'], SdkMessage['duration_ms']>,
  Assignable<SDKResultMessage['stop_reason'], SdkMessage['stop_reason']>,
  Assignable<SDKResultMessage['is_error'], SdkMessage['is_error']>,
  Assignable<Extract<SDKResultMessage, { errors: string[] }>['errors'], SdkMessage['errors']>,
  Assignable<Extract<SDKResultMessage, { result: string }>['result'], SdkMessage['result']>,
  Assignable<SDKPartialAssistantMessage['type'], 'stream_event'>,
  Assignable<SDKPartialAssistantMessage['event']['type'], NonNullable<SdkMessage['event']>['type']>,
  Assignable<SDKSystemMessage['model'], SdkMessage['model']>,
  Assignable<SDKToolProgressMessage['type'], SdkMessage['type']>,
  Assignable<SDKToolProgressMessage['tool_use_id'], SdkMessage['tool_use_id']>,
  Assignable<SDKToolProgressMessage['tool_name'], SdkMessage['tool_name']>,
  Assignable<SDKToolProgressMessage['elapsed_time_seconds'], SdkMessage['elapsed_time_seconds']>,
  Assignable<SDKToolUseSummaryMessage['type'], SdkMessage['type']>,
  Assignable<SDKToolUseSummaryMessage['summary'], SdkMessage['summary']>,
  Assignable<
    SDKToolUseSummaryMessage['preceding_tool_use_ids'],
    SdkMessage['preceding_tool_use_ids']
  >,
  Assignable<SDKSystemMessage['subtype'], SdkMessage['subtype']>,
  Assignable<SDKAssistantMessage['error'], SdkMessage['error']>,
  Assignable<SDKAssistantMessage['message']['id'], NonNullable<SdkMessage['message']>['id']>,
  Assignable<SDKAssistantMessage['parent_tool_use_id'], SdkMessage['parent_tool_use_id']>,
  Assignable<SDKRateLimitEvent['type'], SdkMessage['type']>,
  Assignable<SDKRateLimitEvent['rate_limit_info'], SdkRateLimitInfo>,
  Assignable<
    SDKResultMessage['usage']['input_tokens'],
    NonNullable<SdkMessage['usage']>['input_tokens']
  >,
  Assignable<
    SDKResultMessage['usage']['output_tokens'],
    NonNullable<SdkMessage['usage']>['output_tokens']
  >,
  Assignable<
    SDKAssistantMessage['message']['usage']['input_tokens'],
    NonNullable<NonNullable<SdkMessage['message']>['usage']>['input_tokens']
  >,
  Assignable<
    SDKAssistantMessage['message']['usage']['output_tokens'],
    NonNullable<NonNullable<SdkMessage['message']>['usage']>['output_tokens']
  >,
  // The cache counters, proved the same way: they are what makes `input_tokens`
  // an incomplete answer to "how big was the prompt".
  Assignable<
    SDKResultMessage['usage']['cache_read_input_tokens'],
    NonNullable<SdkMessage['usage']>['cache_read_input_tokens']
  >,
  Assignable<
    SDKResultMessage['usage']['cache_creation_input_tokens'],
    NonNullable<SdkMessage['usage']>['cache_creation_input_tokens']
  >,
  Assignable<
    SDKAssistantMessage['message']['usage']['cache_read_input_tokens'],
    NonNullable<NonNullable<SdkMessage['message']>['usage']>['cache_read_input_tokens']
  >,
  Assignable<
    SDKAssistantMessage['message']['usage']['cache_creation_input_tokens'],
    NonNullable<NonNullable<SdkMessage['message']>['usage']>['cache_creation_input_tokens']
  >,
  Assignable<TextBlock['text'], SdkContentBlock['text']>,
  Assignable<ToolUseBlock['name'], SdkContentBlock['name']>,
  Assignable<ToolUseBlock['id'], SdkContentBlock['id']>,
  // The SDK types tool_use `input` as `unknown`; we narrow it to a record at
  // the read site. Only the key's existence can be proved here — a rename
  // breaks this line, a retype does not.
  Assignable<'input', keyof ToolUseBlock>,
  Assignable<ToolResultBlock['tool_use_id'], SdkContentBlock['tool_use_id']>,
  Assignable<ToolResultBlock['is_error'], SdkContentBlock['is_error']>,
  Assignable<ToolResultBlock['content'], SdkContentBlock['content']>,
  // Per-field, NOT `Assignable<PreToolUseHookInput, SdkHookInput>` — every
  // field on our hook shape is optional, so the whole-shape form silently
  // accepts a renamed field. Indexed access errors on a missing key, so these
  // catch a rename AND a retype.
  Assignable<PreToolUseHookInput['tool_name'], SdkHookInput['tool_name']>,
  Assignable<PreToolUseHookInput['tool_input'], SdkHookInput['tool_input']>,
  Assignable<PreToolUseHookInput['tool_use_id'], SdkHookInput['tool_use_id']>,
  Assignable<PreToolUseHookInput['hook_event_name'], SdkHookInput['hook_event_name']>,
  Assignable<Parameters<CanUseTool>[2], SdkCanUseToolOptions>,
  // Per-field too: both optional, so the whole-shape line above cannot catch a rename.
  Assignable<Parameters<CanUseTool>[2]['blockedPath'], SdkCanUseToolOptions['blockedPath']>,
  Assignable<Parameters<CanUseTool>[2]['decisionReason'], SdkCanUseToolOptions['decisionReason']>,
  // Only the two control methods the session calls. The full
  // `Query extends SdkQueryHandle` cannot be proved: the SDK types tool_use
  // `input` as `unknown` and we narrow it, so the message element types differ.
  Assignable<Query['interrupt'], SdkQueryHandle['interrupt']>,
  Assignable<Query['streamInput'], SdkQueryHandle['streamInput']>,
  // The custom spawner: what the SDK hands it, and what it hands back.
  Assignable<SpawnOptions, SdkSpawnOptions>,
  Assignable<SdkSpawnedProcess, SpawnedProcess>,
  // Produced — what we hand back to the SDK is still a shape it accepts.
  Assignable<SdkUserMessage, SDKUserMessage>,
  Assignable<SdkPermissionResult, PermissionResult>,
  Assignable<SdkSessionSettings, Settings>,
  Assignable<
    SdkSessionSettings['permissions']['blockReadsOutsideWorkingDirectories'],
    NonNullable<Settings['permissions']>['blockReadsOutsideWorkingDirectories']
  >,
  Assignable<SdkHookOutput, SyncHookJSONOutput>,
  Assignable<SdkToolResult, Awaited<ReturnType<SdkMcpToolDefinition['handler']>>>,
];

// ── Shared helpers ──────────────────────────────────────────────────────────

// Claude Code runs on the operator's subscription and nothing else
// (llm-provider-design D13, R46): there is no Anthropic API key mode. A caller
// holding a declared auth mode passes it here, and anything but 'subscription'
// is refused rather than mapped — 'none' means nothing to a harness that always
// authenticates, and 'api_key' is gone. The catalog refuses both on a Claude
// profile, so reaching this means a hand-built config or a row written before
// the rule.
export function assertClaudeSubscription(authMode: string | null): void {
  if (authMode === 'subscription') return;
  throw new Error(
    `authMode '${String(authMode)}' is not supported by harness 'claude_code' — Claude runs on ` +
      "the operator's subscription only (authMode 'subscription', llm-provider-design D13).",
  );
}

// The fan-out ceilings a Claude Code run starts with: `harnesses.claudeCodeMax*`, live —
// read per run, so a global database override applies to the next run (settings-registry 6.2).
export interface SubagentCaps {
  readonly spawnDepth: number;
  readonly concurrent: number;
}

export function subagentCapsReader(settings: Pick<ISettings, 'get'>): () => Promise<SubagentCaps> {
  return async () => {
    const [spawnDepth, concurrent] = await Promise.all([
      settings.get(CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH),
      settings.get(CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS),
    ]);
    return { spawnDepth, concurrent };
  };
}

// A process that wired no settings reader (a unit spec, a dev CLI): the env variable and the code
// default, exactly as the registry resolves them with no override. Wiring points the reader at the
// settings registry (`configureSubagentCaps`).
const withoutOverrides: Pick<ISettings, 'get'> = {
  get: <K extends SettingKind>(setting: Setting<K>) =>
    Promise.resolve(
      resolveSetting(setting, { overrides: [], chain: [GLOBAL_SCOPE], env: process.env }).value,
    ),
};

let readSubagentCaps = subagentCapsReader(withoutOverrides);

export function configureSubagentCaps(read: () => Promise<SubagentCaps>): void {
  readSubagentCaps = read;
}

export function resetSubagentCaps(): void {
  readSubagentCaps = subagentCapsReader(withoutOverrides);
}

export function subagentCaps(): Promise<SubagentCaps> {
  return readSubagentCaps();
}

// The credential a Claude run, hosted session or text completion uses: the subscription's OAuth
// token, or `ANTHROPIC_API_KEY` — the Max plan's monthly API credits
// (_plans/claude-api-key-per-use.md). The key only when the master switch
// (`harnesses.claudeCode.useApiKey`, live) is on, the run's use is listed in
// `harnesses.claudeCode.apiKeyFor` (live), AND the key is set, so an empty env never strands a run.
// A run that declares no use is always on the subscription: nothing spends the key by accident.
// User sessions never ask: they run on whatever the person's own harness is logged into.
export type ClaudeCredential = 'subscription' | 'api_key';

export interface ClaudeCredentialSwitch {
  read(use?: ClaudeApiKeyUse): Promise<ClaudeCredential>;
  // The API refused a run on the key for its credit balance: the setting goes off, so the next
  // run is on the subscription.
  turnOff(): Promise<void>;
}

export function claudeCredentialSwitch(
  settings: Pick<ISettings, 'get' | 'set'>,
): ClaudeCredentialSwitch {
  return {
    read: async (use) => credentialFor(settings, use),
    turnOff: async () => {
      await settings.set(CLAUDE_CODE_USE_API_KEY.key, GLOBAL_SCOPE, false, 'system');
    },
  };
}

function hasApiKey(): boolean {
  return (process.env['ANTHROPIC_API_KEY'] ?? '') !== '';
}

// The key for a declared use the switch is on for and `apiKeyFor` lists, with the key set.
async function credentialFor(
  settings: Pick<ISettings, 'get'>,
  use: ClaudeApiKeyUse | undefined,
): Promise<ClaudeCredential> {
  if (use === undefined || !hasApiKey()) return 'subscription';
  if (!(await settings.get(CLAUDE_CODE_USE_API_KEY))) return 'subscription';
  const listed = await settings.get(CLAUDE_CODE_API_KEY_FOR);
  return listed.includes(use) ? 'api_key' : 'subscription';
}

// A process that wired no settings (a unit spec, a dev CLI): the code default, off, so the
// subscription; nothing to turn off.
function unwiredCredentialSwitch(): ClaudeCredentialSwitch {
  return {
    read: (use) => credentialFor(withoutOverrides, use),
    turnOff: () => Promise.resolve(),
  };
}

let credentialSwitch = unwiredCredentialSwitch();

export function configureClaudeCredential(sw: ClaudeCredentialSwitch): void {
  credentialSwitch = sw;
}

export function resetClaudeCredential(): void {
  credentialSwitch = unwiredCredentialSwitch();
}

export function claudeCredential(use?: ClaudeApiKeyUse): Promise<ClaudeCredential> {
  return credentialSwitch.read(use);
}

// One line per run, hosted session and text completion as it picks its credential
// (_plans/claude-api-key-per-use.md, 1.4): the credential is in no run record, so this is where it
// is checked (`pnpm logs grep claude.credential`).
export function logClaudeCredential(
  logger: Pick<Logger, 'info'>,
  fields: {
    readonly surface: 'headless' | 'session' | 'completion';
    readonly use: ClaudeApiKeyUse | undefined;
    readonly credential: ClaudeCredential;
    readonly correlationId?: string | undefined;
  },
): void {
  logger.info(
    {
      surface: fields.surface,
      use: fields.use ?? null,
      credential: fields.credential,
      ...(fields.correlationId !== undefined && { correlationId: fields.correlationId }),
    },
    'claude.credential',
  );
}

export function turnOffClaudeApiKey(): Promise<void> {
  return credentialSwitch.turnOff();
}

// The API's words when the key's org has no credit left ("Your credit balance is too low to
// access the Anthropic API", platform docs, api-credits-for-subscribers), and Claude Code's
// ("Credit balance too low · Add funds").
const CREDIT_LOW = /credit balance (is )?too low/i;

export function isCreditBalanceLow(...texts: readonly (string | undefined)[]): boolean {
  return texts.some((text) => text !== undefined && CREDIT_LOW.test(text));
}

// Build the env handed to the Claude Code subprocess. `options.env` REPLACES the
// subprocess environment entirely (SDK contract), so it is built from the shared
// allowlist (`subprocess-env.ts`: PATH, HOME, locale, TZ, proxy and CA keys) —
// never the api's own keys (`NODE_ENV`, `ROGO_*`, `DATA_DIR`), which reach every
// command the run executes and break the target repo's tests — plus Claude Code's
// own keys and ONLY the one credential this run uses: the subscription's OAuth
// token, or — `credential: 'api_key'`, a non-interactive run with
// `harnesses.claudeCode.useApiKey` on — `ANTHROPIC_API_KEY`. No other credential
// (an Anthropic key a box still carries, the cloud-provider switches, another
// vendor's key, any `ROGO_PROVIDER_*_KEY`) is on the allowlist, so it is the only
// one the subprocess can see: no override by precedence, no leak, safe under
// concurrent runs. Throws if that credential is absent rather than falling back
// to another.
export function buildSubprocessEnv(
  caps: SubagentCaps,
  credential: ClaudeCredential = 'subscription',
  credentials: NodeJS.ProcessEnv = process.env,
): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = {
    ...inheritedEnv(process.env),
    // Fan-out ceilings, set explicitly rather than left to whatever the
    // ambient environment happens to carry — an unset cap is an unbounded
    // subagent tree billed against a run nobody is watching (Phase 5.1).
    CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH: String(caps.spawnDepth),
    CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS: String(caps.concurrent),
    // Claude Code's own state — the session transcripts `resume` reads back
    // above all — under DATA_DIR, on the data mount, instead of `~/.claude`
    // in a container that a `compose up` recreates (code-harness-architecture
    // A3, D6). One folder per harness: `<DATA_DIR>/harness/claude_code`.
    CLAUDE_CONFIG_DIR: claudeConfigDir(),
  };

  if (credential === 'api_key') {
    const key = credentials['ANTHROPIC_API_KEY'];
    if (!key) {
      throw new Error(
        'harnesses.claudeCode.useApiKey is on, but ANTHROPIC_API_KEY is not set in the API environment.',
      );
    }
    env['ANTHROPIC_API_KEY'] = key;
    return env;
  }
  const token = credentials['CLAUDE_CODE_OAUTH_TOKEN'];
  if (!token) {
    throw new Error(
      'authMode="subscription" requires CLAUDE_CODE_OAUTH_TOKEN, but it is not set in the API environment.',
    );
  }
  env['CLAUDE_CODE_OAUTH_TOKEN'] = token;
  return env;
}

// A tool_result's content is unbounded (a Read can return a whole file), so
// the captured summary is capped, the cut noted (`… [N more]`) — the full
// content is the agent's job, not the trace's.
const TOOL_RESULT_SUMMARY_CAP = 2000;

export function summarizeToolResult(content: unknown): string {
  let text = '';
  if (typeof content === 'string') {
    text = content;
  } else if (Array.isArray(content)) {
    text = content
      .map((c) =>
        typeof c === 'object' && c !== null && 'text' in c
          ? String((c as { text: unknown }).text)
          : '',
      )
      .join('\n')
      .trim();
  }
  return truncate(text, TOOL_RESULT_SUMMARY_CAP, { noting: true });
}

// Claude Code's own state folder, `<DATA_DIR>/harness/claude_code`: where its
// session transcripts are (`transcript-files.ts`) and what `CLAUDE_CONFIG_DIR`
// names for every run.
export function claudeConfigDir(): string {
  return path.join(appEnv.DATA_DIR, 'harness', 'claude_code');
}
