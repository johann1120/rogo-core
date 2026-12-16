// dsh over ACP: the launch profile (plan B3 §5). What it takes to run
// `harness-runtimes/dsh` through `dsh --profile acp` for one Rogo run —
// the binary, the patch written per run, the env, the config options, the
// tool-name map. Everything ACP-generic lives in `harnesses/acp/`.
//
// The patch (`run.yml`) is B1's, made from the port params: the provider
// block narrowed to the one route (`llm-pi-ai`, from the run's resolved
// route — the provider row's URL, its derived credential variable), the
// acp row's provider + model, the session store under `$DATA_DIR/harness/dsh`
// (D6), the persona with the activity's `systemPromptAppend`, the shipped
// profile's title/hmr/telemetry rows off, the workspace's own
// instructions off when `settingSources` excludes `project`, and every tool
// plugin outside the run's tool surface off.

import path from 'node:path';
import { EFFORT_RUNGS } from '@rogo/api-schemas';
import { stringify } from 'yaml';
import type { ReasoningStyle } from '../../../../../models/core/domain/providers/kinds.js';
import type { ModelRoute } from '../../../../../models/core/domain/providers/route.js';
import type { Effort, ModelApi } from '../../../../core/domain/execution-profile.js';
import { assertHarnessInstalled, harnessDir } from '../../harness-root.js';
import type { LaunchFile, LaunchProfile, LaunchRun } from '../acp/launch-profile.js';
import { inheritedEnv } from '../subprocess-env.js';
import { dshErrorClass } from './error-class.js';
import { findSessionLog, readSessionLog, sessionLogPath } from './session-log.js';
import { copiedDshTranscript, readDshTranscript } from './transcript-entries.js';

// The reasoning efforts dsh is told a model takes, as `<level>: <wire
// spelling>` (pi-ai's per-model `reasoningEfforts`).
//
// Required, not optional: pi-ai's catalog says a model entry with no
// `reasoningEfforts` "inherits the installed catalog entry's capability (a
// hand-declared model has none and does not reason)". Rogo declares its model
// by hand — the provider is a private endpoint pi-ai ships no catalog for — so
// without this dsh advertises no `reasoning_effort` config option, and every
// effort Rogo sets is dropped with `acp.config_option.not_advertised`.
//
// The levels are the model entry's (D5, R16). The KEYS are its own level
// names — `off, minimal, low, medium, high, xhigh, max`; dsh-llm-pi-ai refuses
// any other key and with it the whole provider ("no adapter registered", seen
// 2026-10-02) — so Rogo's `none` is its `off`. The VALUES are what goes on
// the wire, and every kind dsh reaches today spells a level as Rogo does:
// `none` is sent as `none` rather than left out, because a missing effort means
// thinking ON for Splash and Ollama (R21, R37). How the value reaches the
// provider — `reasoning_effort` or OpenRouter's `reasoning.effort` — is the
// kind's `thinkingFormat` below.
function reasoningEfforts(levels: readonly Effort[]): Record<string, string> {
  return Object.fromEntries(levels.map((level) => [dshLevel(level), level]));
}

// its name for a Rogo effort: the same word, except reasoning off.
export const DSH_LEVELS = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const;
export function dshLevel(effort: Effort): (typeof DSH_LEVELS)[number] {
  return effort === 'none' ? 'off' : effort;
}

// A kind's reasoning style on its format (core/domain/providers/kinds.ts) as
// pi-ai's per-model `compat`. pi-ai's own spellings — `reasoning_effort` on
// Chat Completions, `reasoning.effort` on Responses — need none. On Anthropic
// Messages pi-ai sends a token budget unless told to think adaptively, and
// Splash ignores budgets (plan 6.2); Splash signs no thinking block either,
// which pi-ai would replay as plain text without `allowEmptySignature` (R39).
const STYLE_COMPAT: ReadonlyMap<
  ReasoningStyle,
  Readonly<Record<string, string | boolean>>
> = new Map<ReasoningStyle, Readonly<Record<string, string | boolean>>>([
  ['reasoning_effort', {}],
  ['openrouter_reasoning', { thinkingFormat: 'openrouter' }],
  ['qwen_thinking', { thinkingFormat: 'qwen' }],
  ['responses_effort', {}],
  ['adaptive_thinking', { forceAdaptiveThinking: true, allowEmptySignature: true }],
]);

// The wires dsh drives, as pi-ai's `api` (D6), and the request setting that is
// the output cap there. dsh carries the cap as the model's `maxTokens`, which
// pi-ai always sends under the wire's own name — except on Chat Completions,
// where it says `max_completion_tokens` unless `compat.maxTokensField` names
// the cap. dsh-llm-pi-ai takes that switch, as `thinkingFormat`, on
// `openai-completions` only, and refuses the whole provider block otherwise.
interface PiAiWire {
  readonly api: string;
  readonly cap: string;
  readonly capField: boolean;
}
const PI_AI_WIRES: ReadonlyMap<ModelApi, PiAiWire> = new Map<ModelApi, PiAiWire>([
  ['chat_completions', { api: 'openai-completions', cap: 'max_tokens', capField: true }],
  ['responses', { api: 'openai-responses', cap: 'max_output_tokens', capField: false }],
  ['anthropic_messages', { api: 'anthropic-messages', cap: 'max_tokens', capField: false }],
]);

// The entry's request settings (plan 5b.5) as dsh takes them: the cap as the
// model's `maxTokens` — in `body` it would go beside the cap pi-ai always
// sends; every other one in the provider block's `body`, which the patched
// dsh-llm-pi-ai merges over each request (`harness-runtimes/dsh/patches`). An
// unpatched runtime accepts `body` and drops it without a word, so
// `install.sh` proves the patch with a real request.
function requestSettings(
  body: Readonly<Record<string, unknown>>,
  cap: string,
): {
  readonly body: Record<string, unknown> | null;
  readonly maxTokens: number | null;
} {
  const fields = new Map(Object.entries(body));
  const maxTokens = fields.get(cap);
  fields.delete(cap);
  return {
    body: fields.size === 0 ? null : Object.fromEntries(fields),
    maxTokens: typeof maxTokens === 'number' ? maxTokens : null,
  };
}

// pi-ai's per-model `compat`: the reasoning style's, and the cap's name where
// the wire takes it and the entry sets one. Absent when neither applies.
function compatOf(
  style: ReasoningStyle,
  wire: PiAiWire,
  maxTokens: boolean,
): { compat?: Record<string, string | boolean> } {
  const compat = {
    ...STYLE_COMPAT.get(style),
    ...(maxTokens && wire.capField ? { maxTokensField: wire.cap } : {}),
  };
  return Object.keys(compat).length === 0 ? {} : { compat };
}

function piAiWire(wire: ModelApi): PiAiWire {
  const found = PI_AI_WIRES.get(wire);
  if (found === undefined) throw new Error(`dsh does not drive the '${wire}' wire yet.`);
  return found;
}

// The run's route. dsh is always pointed at a provider: a route-less run is a
// harness that owns its model access, which dsh is not (D3).
function routeOf(run: LaunchRun): ModelRoute {
  if (run.route === null) {
    throw new Error(`dsh runs a model through a provider, and '${run.model}' was given no route.`);
  }
  return run.route;
}

// The route's reasoning style. A route whose kind has no spelling on its wire
// cannot be run.
function styleOf(route: ModelRoute): ReasoningStyle {
  if (route.reasoning === null) {
    throw new Error(
      `provider kind '${route.kind}' has no '${route.wire}' format built: dsh cannot tell it how hard to think.`,
    );
  }
  return route.reasoning;
}

// The effort dsh is told: the one asked for when the model takes it, else the
// highest rung it takes below it — an L3 raise to `xhigh` on a model that
// stops at `high` runs at `high` — else its lowest.
export function effortFor(asked: Effort, levels: readonly Effort[]): Effort {
  if (levels.includes(asked)) return asked;
  const below = EFFORT_RUNGS.slice(0, EFFORT_RUNGS.indexOf(asked)).filter((rung) =>
    levels.includes(rung),
  );
  return below.at(-1) ?? levels[0] ?? asked;
}

// its built-ins are lower-case; the contract speaks Claude Code's names
// (`core/structured-contract/write-tools.ts`). `edit` maps to `Edit`, not
// `MultiEdit`: first writer wins. `mcp__*` names pass through unchanged.
export const DSH_TOOL_NAMES: ReadonlyMap<string, string> = new Map([
  ['read', 'Read'],
  ['write', 'Write'],
  ['edit', 'Edit'],
  ['glob', 'Glob'],
  ['grep', 'Grep'],
  ['bash', 'Bash'],
  ['todo_write', 'TodoWrite'],
  ['web_search', 'WebSearch'],
  ['web_fetch', 'WebFetch'],
  ['subagent', 'Task'],
]);

// The vocabulary names dsh has no tool of its own for (model-step-tools 1.4).
export const DSH_UNTRANSLATED_TOOLS: ReadonlyMap<string, string> = new Map([
  [
    'MultiEdit',
    'dsh has no multi-edit tool: its `edit` (Edit) is the only editor, so allowing MultiEdit adds nothing and denying it is held by denying Edit.',
  ],
  ['NotebookEdit', 'dsh has no notebook tool; nothing to allow, and nothing to deny.'],
  [
    'BashOutput',
    '`tool-jobs` registers the background-job tools under its own names, not mapped here; it loads only with Bash, so denying Bash holds them.',
  ],
  [
    'KillShell',
    '`tool-jobs` registers the background-job tools under its own names, not mapped here; it loads only with Bash, so denying Bash holds them.',
  ],
]);

// its tool plugins — rows of the `acp` profile (0.1.2-rc.1) — and the
// contract names of what each registers. A run loads a plugin only when one of
// its tools is on the run's surface (`LaunchRun.tools` minus
// `disallowedTools`); a run with no restriction loads them all, as before.
// A plugin whose tools no contract names (goal, skill) loads only for an
// unrestricted run. ralph and workflow spawn agents of their own, so they
// count as `Task`.
//
// `tool-fs` registers `read`, `write` and `edit` as one suite and has no
// setting to split them: a read-only run keeps all three, and the sandbox
// (`permissionMode`) is what stops the two writers.
const DSH_TOOL_PLUGINS: ReadonlyMap<string, readonly string[]> = new Map([
  ['tool-fs', ['Read', 'Write', 'Edit']],
  ['tool-fs-search', ['Glob', 'Grep']],
  ['tool-str-replace-editor', ['Edit']],
  ['tool-bash', ['Bash']],
  ['tool-pwsh', ['Bash']],
  ['tool-jobs', ['BashOutput', 'KillShell']],
  ['tool-todo', ['TodoWrite']],
  ['tool-web', ['WebFetch', 'WebSearch']],
  ['tool-subagent', ['Task']],
  ['tool-subagent-fork', ['Task']],
  ['tool-subagent-control', ['Task']],
  ['tool-subagent-list-agents', ['Task']],
  ['tool-workflow', ['Task']],
  ['tool-ralph', ['Task']],
  ['tool-goal', []],
  ['tool-skill', []],
]);

// What can change the worktree. A run permitted none of these is sandboxed
// read-only whatever mode it was started in.
const WRITING_TOOLS = ['Write', 'Edit', 'MultiEdit', 'NotebookEdit', 'Bash'];

function restricted(run: LaunchRun): boolean {
  return run.tools !== null || run.disallowedTools.length > 0;
}

function permitted(run: LaunchRun, tool: string): boolean {
  return (run.tools === null || run.tools.includes(tool)) && !run.disallowedTools.includes(tool);
}

// The plugin rows a run switches off: every tool plugin none of whose tools
// the run permits.
function disabledToolPlugins(run: LaunchRun): string[] {
  if (!restricted(run)) return [];
  return [...DSH_TOOL_PLUGINS]
    .filter(([, tools]) => !tools.some((tool) => permitted(run, tool)))
    .map(([id]) => id);
}

// pi-ai insists on `apiKeyEnv` resolving to a non-empty string even for an
// endpoint that checks nothing; this is what makes `authMode: 'none'`
// expressible. Never sent as a credential the far end would accept.
const UNAUTHENTICATED_PLACEHOLDER = 'none';

const BASE_PERSONA =
  'You are a coding agent powered by the {{model}} model. Your working directory is {{cwd}}.';

// Rogo's permission modes → its permission presets (sandbox + approval).
// `bypassPermissions` is the unattended run: no sandbox, no asks. `plan` and
// `default` are read-only: a write is denied and the retry asks the
// operator, which is the ask Rogo's UI answers. `acceptEdits` writes in the
// workspace without asking, as its name says.
//
// A run permitted no writing tool is `read-only` in every mode: it still has
// `tool-fs`'s `write` and `edit`, and at `danger-full-access` nothing would
// stop them. Read-only denies the write; a retry asking to widen goes through
// approval, which the headless policy refuses for a tool the run disallows.
function permissionMode(run: LaunchRun): string {
  if (!WRITING_TOOLS.some((tool) => permitted(run, tool))) return 'read-only';
  switch (run.permissionMode) {
    case 'bypassPermissions': {
      return 'danger-full-access';
    }
    case 'acceptEdits': {
      return 'workspace-write';
    }
    default: {
      return 'read-only';
    }
  }
}

// The text its prompt error carries when the model's reply was a completed
// `stop` with no content (`dsh-llm-pi-ai` `mapStopReason` → `EMPTY_RESPONSE`).
// dsh-acp sends it as a JSON-RPC internal error whose message is only
// `Internal error: turn failed: model "<id>" returned a completed response
// with no content` — the `EMPTY_RESPONSE` code does not cross the wire, so
// the text is all there is to match (dsh 0.1.2-rc.1).
const DSH_EMPTY_TURN = 'returned a completed response with no content';

// Every failed model call reaches Rogo the same way: dsh-acp's JSON-RPC
// internal error `Internal error: turn failed: <the call's failure>` — an
// upstream `PI_AI_ERROR` ("Upstream error from Sail Research: invalid or
// incomplete DSML tool-call block", CR-2) and a transient class dsh already
// retried five times alike. The code does not cross the wire; the prefix is
// what says the TURN failed rather than the harness (dsh 0.1.2-rc.1).
const DSH_TURN_FAILED = 'turn failed: ';

export interface DshLaunchOptions {
  readonly dataDir: string;
}

export function createDshLaunchProfile(options: DshLaunchOptions): LaunchProfile {
  const stateDir = path.join(options.dataDir, 'harness', 'dsh');
  const sessionsRoot = path.join(stateDir, 'sessions');

  return {
    id: 'dsh',
    command: () => assertHarnessInstalled('dsh', 'dsh'),
    args: (run) => ['--profile', 'acp', '--patch', path.join(run.tmpDir, 'run.yml')],
    env: (run, parent) => {
      const { keyEnv } = routeOf(run);
      // The shared allowlist carries no credential; exactly the one this route
      // names is set back, so a run can never pick another by precedence. The
      // route's URL needs no env: it is written into run.yml (`files`).
      let credential: string;
      if (run.authMode === 'none') {
        credential = UNAUTHENTICATED_PLACEHOLDER;
      } else {
        const key = new Map(Object.entries(parent)).get(keyEnv);
        if (key === undefined || key === '') {
          throw new Error(
            `authMode="api_key" requires ${keyEnv} for this dsh route, but it is not set in the API environment.`,
          );
        }
        credential = key;
      }
      return {
        ...inheritedEnv(parent),
        DSH_HOME: harnessDir('dsh'),
        // Nothing this process runs is shared with DeepSeek's telemetry endpoint.
        DSH_TELEMETRY_DISABLED: '1',
        DSH_PERMISSION_MODE: permissionMode(run),
        [keyEnv]: credential,
      };
    },
    files: (run): LaunchFile[] => {
      const route = routeOf(run);
      const { providerId, baseURL, keyEnv, servedName } = route;
      const wire = piAiWire(route.wire);
      const style = styleOf(route);
      const settings = requestSettings(route.body, wire.cap);
      // The window the entry says its provider serves (R17, plan 5b.7), else
      // the run's: without one dsh assumes 262,144 tokens on every route.
      const contextWindow = route.entry?.contextWindow ?? run.contextWindow;
      const persona =
        run.systemPromptAppend === null
          ? BASE_PERSONA
          : `${BASE_PERSONA}\n\n${run.systemPromptAppend}`;
      const rows: unknown[] = [
        {
          id: 'llm-pi-ai',
          config: {
            providers: {
              [providerId]: {
                displayName: providerId,
                api: wire.api,
                baseURL,
                apiKeyEnv: keyEnv,
                // The provider's free-form headers (D3). dsh-llm-pi-ai drops
                // any that would set the credential itself.
                ...(Object.keys(route.headers).length === 0
                  ? {}
                  : { headers: { ...route.headers } }),
                ...(settings.body === null ? {} : { body: settings.body }),
                models: [
                  {
                    id: servedName,
                    ...(contextWindow === null ? {} : { contextWindow }),
                    ...(settings.maxTokens === null ? {} : { maxTokens: settings.maxTokens }),
                    reasoningEfforts: reasoningEfforts(route.levels),
                    ...compatOf(style, wire, settings.maxTokens !== null),
                  },
                ],
              },
            },
          },
        },
        { id: 'acp', config: { provider: providerId, model: servedName } },
        { id: 'agent-default-model', config: { provider: providerId, model: servedName } },
        { id: 'session-persistence-jsonl', config: { root: sessionsRoot, compression: 'none' } },
        { id: 'system-prompt', config: { persona } },
        { id: 'session-title-llm', disabled: true },
        { id: 'hmr', disabled: true },
        { id: 'session-telemetry-otel', disabled: true },
      ];
      if (!run.settingSources.includes('project')) {
        rows.push({ id: 'agent-instructions', disabled: true });
      }
      for (const id of disabledToolPlugins(run)) rows.push({ id, disabled: true });
      return [{ path: path.join(run.tmpDir, 'run.yml'), content: stringify(rows) }];
    },
    // The MODEL is not set here: the `acp` row in the run patch already pins
    // provider + model for every session the process opens, and
    // `set_config_option model` takes its own opaque option id from the live
    // catalog, not a model name — sending the name is refused
    // (`unknown model option: …`, seen 2026-09-21). Only effort is an option
    // Rogo sets, and only where the route declares one; the client skips an
    // option the agent does not advertise (B1 check 7).
    configOptions: (run) =>
      run.effort === null
        ? []
        : [
            {
              id: 'reasoning_effort',
              value: dshLevel(effortFor(run.effort, routeOf(run).levels)),
            },
          ],
    toolNames: DSH_TOOL_NAMES,
    untranslatedTools: DSH_UNTRANSLATED_TOOLS,
    resume: 'resume',
    // dsh mounts each ACP `mcpServers` entry through its `mcp-client` plugin with the plugin's
    // default `toolCallTimeoutMs` — 60 s (`DEFAULT_TOOL_CALL_TIMEOUT_MS` in
    // `@deepseek-ai/dsh-mcp-client` 0.1.2-rc.1; `dsh-acp`'s `resolveMcpConfigs` passes none, and
    // `session/new` carries no field for it). An act's card returns before it (11-rogo-toolsets A2.0).
    mcpToolTimeoutMs: 60_000,
    close: true,
    stateDir: () => stateDir,
    // Its usage and its requests, from the one log dsh keeps (`session-log.ts`).
    recordedSession: async ({ sessionId }) => {
      const file = await sessionLogPath(sessionsRoot, sessionId);
      return file === null ? null : await readSessionLog(file);
    },
    sessionLogPath: async ({ sessionId }) => await sessionLogPath(sessionsRoot, sessionId),
    // The session's folder, whole: its `session.jsonl` and whatever dsh keeps
    // beside it (run-analysis-service 2.3).
    transcriptFiles: async ({ sessionId }) => {
      const file = await sessionLogPath(sessionsRoot, sessionId);
      return file === null ? [] : [path.dirname(file)];
    },
    // The same log as entries, read while the run goes (cr-live-session-transcript-tool 2.3).
    readTranscript: async ({ sessionId, copied }) => {
      if (copied !== undefined) return copiedDshTranscript(copied);
      const file = await sessionLogPath(sessionsRoot, sessionId);
      return file === null ? null : await readDshTranscript(file);
    },
    // its session store appends and fsyncs each event as it happens, not at
    // close (`session-persistence-jsonl`, D9), so the same log read mid-run
    // holds every request that has ended so far.
    // A log not written yet is no spend yet; a log that cannot be read throws, so the runner's
    // budget knows it cannot see the spend (run-logging 3.5) — never `[]`, which reads as none.
    liveRequests: async ({ sessionId }) => {
      const file = await findSessionLog(sessionsRoot, sessionId);
      if (file === null) return [];
      const recorded = await readSessionLog(file);
      return recorded.requests;
    },
    emptyTurn: (error) => error instanceof Error && error.message.includes(DSH_EMPTY_TURN),
    errorClass: dshErrorClass,
    upstreamError: (error) =>
      error instanceof Error &&
      error.message.includes(DSH_TURN_FAILED) &&
      !error.message.includes(DSH_EMPTY_TURN),
  };
}
