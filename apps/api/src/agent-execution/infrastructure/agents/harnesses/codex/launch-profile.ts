// Codex over ACP: the launch profile (_plans/subscription-fallback/design.md,
// D2). `harness-runtimes/codex` pins codex-acp and the Codex CLI it spawns for
// its app server; Codex reaches OpenAI itself on the operator's ChatGPT plan,
// so a run has no route (`route: null`, D3) and carries no credential — the
// login lives in `$DATA_DIR/harness/codex/auth.json`, the harness's own state.
//
// Everything Rogo tells Codex for one run goes in one `CODEX_CONFIG` (JSON
// merged into the session's config by codex-acp): a ChatGPT login only, no
// analytics, the workspace's own AGENTS.md off
// when `settingSources` leaves out `project`, no shell for a run that may not
// use one, no shell and no script tool for a look-only run (`lookOnlyHeld`), and
// Rogo's MCP servers — defined here rather than on `session/new`,
// because only here can its tools be declared up front and approved
// (`omit_tools_from`, `default_tools_approval_mode`; spike 2026-10-03).
//
// The activity's instructions are not in it: they go at the head of the first
// prompt (`instructionsInPrompt`). One environment string is capped at 128 KiB
// by the kernel, and a design step's instructions with its output schema pass
// that (CR-18, CR-20: `spawn E2BIG`).
//
// The child's environment is built from nothing but what a process needs to
// start and reach the network: no credential of any vendor reaches it (D12).

import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { EFFORT_RUNGS } from '@rogo/api-schemas';

import type { ShellObservation } from '../../../../core/domain/agent.js';
import type { Effort } from '../../../../core/domain/execution-profile.js';
import { assertHarnessInstalled } from '../../harness-root.js';
import {
  type ConfigOption,
  commandOf,
  type LaunchProfile,
  type LaunchRun,
  type ReportedToolCall,
} from '../acp/launch-profile.js';
import { inheritedEnv } from '../subprocess-env.js';
import { codexErrorClass, codexResetsAt } from './error-class.js';
import {
  planUsageOfRollout,
  readRollout,
  requestsOfRollout,
  rolloutPath,
  scriptCallsOfRollout,
  usageOfRollout,
} from './rollout.js';
import { copiedCodexTranscript, readCodexTranscript } from './transcript-entries.js';

// The efforts each model takes (Codex 0.159.3's bundled catalog, spike
// 2026-10-03). Codex REFUSES an effort its model does not take (`-32602`), so
// the profile clamps rather than sends. A model not listed takes them all and
// Codex itself says no.
const MODEL_EFFORTS: ReadonlyMap<string, readonly Effort[]> = new Map<string, readonly Effort[]>([
  ['gpt-6.3-astra', ['low', 'medium', 'high', 'xhigh', 'max']],
  ['gpt-6.1-sol', ['low', 'medium', 'high', 'xhigh', 'max']],
  ['gpt-6-astra', ['low', 'medium', 'high', 'xhigh', 'max']],
  ['gpt-6-sol', ['low', 'medium', 'high', 'xhigh', 'max']],
  ['gpt-6-luna', ['low', 'medium', 'high', 'xhigh', 'max']],
  ['gpt-5.6-sol', ['low', 'medium', 'high', 'xhigh', 'max']],
  ['gpt-5.6-terra', ['low', 'medium', 'high', 'xhigh', 'max']],
  ['gpt-5.6-luna', ['low', 'medium', 'high', 'xhigh', 'max']],
  ['gpt-5.5', ['low', 'medium', 'high', 'xhigh']],
]);
const ALL_EFFORTS: readonly Effort[] = ['low', 'medium', 'high', 'xhigh', 'max'];

// The effort Codex is told: the one asked for when the model takes it, else
// the highest it takes below it, else its lowest.
export function codexEffort(asked: Effort, model: string): Effort {
  const levels = MODEL_EFFORTS.get(model) ?? ALL_EFFORTS;
  if (levels.includes(asked)) return asked;
  const below = EFFORT_RUNGS.slice(0, EFFORT_RUNGS.indexOf(asked)).filter((rung) =>
    levels.includes(rung),
  );
  return below.at(-1) ?? levels[0] ?? asked;
}

// Codex's tool names → the contract's, for the transcript and the UI.
export const CODEX_TOOL_NAMES: ReadonlyMap<string, string> = new Map([
  ['exec_command', 'Bash'],
  ['write_stdin', 'Bash'],
  ['exec', 'Bash'],
  ['apply_patch', 'Edit'],
  ['view_image', 'Read'],
  ['web_search', 'WebSearch'],
  ['spawn_agent', 'Task'],
]);

// The vocabulary names Codex has no tool of its own for (model-step-tools 1.4). A run permitted
// Read, Grep or Glob is handed Rogo's `read_file`, `search_files` and `list_files` in their place
// (`sessionToolsFor`); a look-only run has nothing else to read with (`lookOnlyHeld`).
export const CODEX_UNTRANSLATED_TOOLS: ReadonlyMap<string, string> = new Map([
  [
    'Read',
    "Codex has no file reader of its own (`view_image`, named Read in a transcript, reads images only). A run permitted Read is handed Rogo's `read_file`; a look-only run is launched with no shell and no script tool, so that is all it reads with.",
  ],
  [
    'Glob',
    "Codex has no Glob tool to allow or deny. A run permitted Glob is handed Rogo's `list_files`; a look-only run has no shell to list with.",
  ],
  [
    'Grep',
    "Codex has no Grep tool to allow or deny. A run permitted Grep is handed Rogo's `search_files`; a look-only run has no shell to search with.",
  ],
  [
    'Write',
    'Codex writes through `apply_patch` (Edit) or its shell; Write has no tool of its own. Denying every writer runs it `read-only` (`codexMode`).',
  ],
  ['MultiEdit', 'Codex has one editor, `apply_patch` (Edit); MultiEdit is held through Edit.'],
  ['NotebookEdit', 'Codex has no notebook tool; nothing to allow, and nothing to deny.'],
  [
    'BashOutput',
    'The `write_stdin` tool is named Bash; background output stays in the shell, held by denying Bash (`shell_tool` off).',
  ],
  [
    'KillShell',
    'Codex kills its own commands inside the shell; held by denying Bash (`shell_tool` off).',
  ],
  [
    'TodoWrite',
    'The plan tool (`update_plan`) is switched off only for a run with no built-in tool; it is not named TodoWrite.',
  ],
  ['WebFetch', 'Codex has no fetch tool; its web access is `web_search` (WebSearch).'],
]);

// Codex's shell call as Rogo's turn audit reads it (model-step-tools 12.1). codex-acp 2.1.1 reports
// an `exec_command` it could not parse into one action with the command line as `rawInput.command`
// (`/bin/bash -lc '…'`, the shell prefix included). One it parsed as a single read, search or
// listing it reports as that alone, with no command: "Read file 'p'" with the path in `locations`,
// "Search for 'q' in p", "Search in 'p'", "List files in 'p'". `write_stdin` writes to a command
// already running, so it is no call of its own.
const ACTION_TITLE_PATH: readonly RegExp[] = [
  /^Read file '(.+)'$/,
  /^Search for '.*' in (.+)$/,
  /^Search in '(.+)'$/,
  /^List files in '(.+)'$/,
];

export function codexShellCall(call: ReportedToolCall): ShellObservation | null {
  if (call.name !== 'exec_command') return null;
  const command = commandOf(call.input['command']);
  if (command !== null) return { command, paths: call.locations };
  if (call.locations.length > 0) return { command: null, paths: call.locations };
  for (const pattern of ACTION_TITLE_PATH) {
    const path = pattern.exec(call.title)?.[1];
    if (path !== undefined) return { command: null, paths: [path] };
  }
  return { command: null, paths: [] };
}

// A call made from inside an `exec` cell — the script tool, which evaluates JavaScript the model
// writes with Rogo's tools callable in it. codex-acp 2.1.1 sends no update for the cell itself; a
// call from inside one arrives with an id that starts `exec-` (a direct call's starts `call_`).
// The cells themselves are read off the rollout (`scriptCallsOfRollout`).
export function codexScriptCall(call: ReportedToolCall): string | null {
  return call.id?.startsWith('exec-') === true ? `${call.name}, called from an exec cell` : null;
}

const WRITING_TOOLS = ['Write', 'Edit', 'MultiEdit', 'NotebookEdit', 'Bash'];

function permitted(run: LaunchRun, tool: string): boolean {
  return (run.tools === null || run.tools.includes(tool)) && !run.disallowedTools.includes(tool);
}

// A look-only run: one the subscription gate runs in a copy of the worktree
// (`lookOnly: 'checked'`) that is permitted no writing tool. It is launched with
// nothing that runs anything: no shell (`shell_tool` off), no script tool (the
// model catalog, `lookOnlyCatalog`), no web search, apps, agents or images, in
// the `read-only` mode. It reads through Rogo's tools alone.
export function lookOnlyHeld(run: LaunchRun): boolean {
  return run.lookOnly === 'checked' && !WRITING_TOOLS.some((tool) => permitted(run, tool));
}

// Where a look-only run's model catalog is written (`files`), and read from (`model_catalog_json`).
function catalogPath(run: LaunchRun): string {
  return path.join(run.tmpDir, 'codex-model-catalog.json');
}

// The pinned CLI's model catalog with every model's tools called directly. The catalog's own
// `tool_mode` (`code_mode_only`) is what gives a model `exec`, a tool that evaluates a script the
// model writes; it wins over every `features.code_mode*` setting, so the catalog is the one place
// to turn it off (spike 2026-12-22, Codex 0.179.0).
export function lookOnlyCatalog(catalog: string): string {
  const parsed = JSON.parse(catalog) as { models?: Record<string, unknown>[] };
  if (!Array.isArray(parsed.models) || parsed.models.length === 0)
    throw new Error('codex: the model catalog names no model; a look-only run cannot be launched');
  return JSON.stringify({
    ...parsed,
    models: parsed.models.map((model) => ({ ...model, tool_mode: 'direct' })),
  });
}

// Rogo's permission modes → Codex's session modes. The container is the
// sandbox: Codex's own cannot start in it (no user namespaces under Docker's
// seccomp), so an unattended writing run is `agent-full-access`. So is a
// checked run that is permitted a writing tool: what it writes in the copy is
// thrown away. Any other run permitted no writing tool is `read-only` — where
// every command fails, reads included (Q11): a look-only run has no command to
// run (`lookOnlyHeld`) and reads through Rogo's tools, which answer in it.
export function codexMode(run: LaunchRun): string {
  if (!WRITING_TOOLS.some((tool) => permitted(run, tool))) return 'read-only';
  if (run.lookOnly === 'checked') return 'agent-full-access';
  switch (run.permissionMode) {
    case 'bypassPermissions': {
      return 'agent-full-access';
    }
    case 'acceptEdits': {
      return 'workspace-write';
    }
    default: {
      return 'read-only';
    }
  }
}

// The environment every Codex process gets: what it needs to start and reach
// the network (the shared allowlist, `subprocess-env.ts`), and its home — no
// credential (D12).
export function codexBaseEnv(
  parent: NodeJS.ProcessEnv,
  codexHome: string,
): Record<string, string | undefined> {
  return { ...inheritedEnv(parent), CODEX_HOME: codexHome };
}

// Rogo's settings for one run, as Codex config (`CODEX_CONFIG`).
export function codexConfig(run: LaunchRun): Record<string, unknown> {
  const noBuiltinToolsRequested = run.tools?.length === 0;
  const held = lookOnlyHeld(run);
  return {
    // An API-key login reads as no login: the plan or nothing (D12).
    forced_login_method: 'chatgpt',
    analytics: { enabled: false },
    ...(!run.settingSources.includes('project') && { project_doc_max_bytes: 0 }),
    ...((noBuiltinToolsRequested || !permitted(run, 'Bash')) && {
      features: {
        shell_tool: false,
        ...((noBuiltinToolsRequested || held) && {
          view_image: false,
          multi_agent: false,
          multi_agent_v2: false,
        }),
        ...(held && { apps: false, image_generation: false }),
      },
    }),
    // With a model's tools called directly, the API refuses a turn that has web search on.
    ...(held && { model_catalog_json: catalogPath(run), web_search: 'disabled' }),
    ...(noBuiltinToolsRequested && {
      web_search: 'disabled',
      agents: { enabled: false },
      tools: {
        update_plan: { enabled: false },
        experimental_request_user_input: { enabled: false },
      },
    }),
    ...(run.mcp.length > 0 && {
      mcp_servers: Object.fromEntries(
        run.mcp.map((mount) => [
          mount.name,
          {
            url: mount.url,
            http_headers: { Authorization: `Bearer ${mount.token}` },
            required: true,
            startup_timeout_sec: 20,
            // Codex's default is 60 s; a step's `ask_about_runs` may take its five minutes.
            tool_timeout_sec: 360,
            // Declared on the first request, and called without an ask.
            omit_tools_from: ['deferred'],
            default_tools_approval_mode: 'approve',
          },
        ]),
      ),
    }),
  };
}

export interface CodexLaunchOptions {
  readonly dataDir: string;
  // The pinned Codex CLI codex-acp spawns; the installed runtime's by default.
  readonly codexPath?: () => string;
  // The pinned CLI's model catalog, as JSON; `codex debug models` of that CLI by default, read
  // once a process.
  readonly modelCatalog?: () => string;
}

const CATALOG_READ_MS = 10_000;
const CATALOG_MAX_BYTES = 16 * 1024 * 1024;

export function createCodexLaunchProfile(options: CodexLaunchOptions): LaunchProfile {
  const stateDir = path.join(options.dataDir, 'harness', 'codex');
  const codexPath = options.codexPath ?? (() => assertHarnessInstalled('codex', 'codex'));
  const readCatalog =
    options.modelCatalog ??
    (() =>
      execFileSync(codexPath(), ['debug', 'models'], {
        encoding: 'utf8',
        env: codexBaseEnv(process.env, stateDir),
        timeout: CATALOG_READ_MS,
        maxBuffer: CATALOG_MAX_BYTES,
        stdio: ['ignore', 'pipe', 'ignore'],
      }));
  let catalog: string | null = null;
  return {
    id: 'codex',
    command: () => assertHarnessInstalled('codex', 'codex-acp'),
    args: () => [],
    env: (run, parent) => ({
      ...codexBaseEnv(parent, stateDir),
      // The pinned CLI codex-acp spawns for its app server, never one on PATH.
      CODEX_PATH: codexPath(),
      NO_BROWSER: '1',
      CODEX_CONFIG: JSON.stringify(codexConfig(run)),
    }),
    // A look-only run's model catalog; a catalog that cannot be read fails the launch, closed.
    files: (run) => {
      if (!lookOnlyHeld(run)) return [];
      catalog ??= lookOnlyCatalog(readCatalog());
      return [{ path: catalogPath(run), content: catalog }];
    },
    // The mode first (sandbox and approval), then the model, then its effort:
    // a model change resets an effort the new model does not take.
    configOptions: (run): ConfigOption[] => [
      { id: 'mode', value: codexMode(run) },
      { id: 'model', value: run.model },
      ...(run.effort === null
        ? []
        : [{ id: 'reasoning_effort', value: codexEffort(run.effort, run.model) }]),
      { id: 'fast-mode', value: run.fast === true ? 'fast' : 'off' },
    ],
    toolNames: CODEX_TOOL_NAMES,
    untranslatedTools: CODEX_UNTRANSLATED_TOOLS,
    shellCall: codexShellCall,
    scriptCall: codexScriptCall,
    resume: 'resume',
    close: true,
    mcpInConfig: true,
    instructionsInPrompt: true,
    // Codex 0.159.3: protocol/src/user_input.rs MAX_USER_INPUT_TEXT_CHARS; app-server's
    // validate_v2_input_limit sums UserInput::text_char_count (Rust text.chars().count()).
    maxInputCharacters: 1_048_576,
    // Its own config's `tool_timeout_sec` (360) for each of Rogo's servers (`codexConfig`).
    mcpToolTimeoutMs: 360_000,
    stateDir: () => stateDir,
    recordedSession: async ({ sessionId }) => {
      const text = await readRollout(stateDir, sessionId);
      if (text === null) return null;
      return {
        usage: usageOfRollout(text),
        requests: requestsOfRollout(text),
        scriptCalls: scriptCallsOfRollout(text),
      };
    },
    // The rollout codex-acp wrote for the thread (run-analysis-service 2.3).
    transcriptFiles: async ({ sessionId }) => {
      const file = await rolloutPath(stateDir, sessionId);
      return file === null ? [] : [file];
    },
    // The same rollout as entries, read while the run goes (cr-live-session-transcript-tool 2.3).
    readTranscript: ({ sessionId, copied }) =>
      copied === undefined
        ? readCodexTranscript(stateDir, sessionId)
        : Promise.resolve(copiedCodexTranscript(copied)),
    planUsage: async ({ sessionId }) => {
      const text = await readRollout(stateDir, sessionId);
      return text === null ? null : planUsageOfRollout(text, new Date());
    },
    errorClass: codexErrorClass,
    resetsAt: (error) => codexResetsAt(error),
  };
}
