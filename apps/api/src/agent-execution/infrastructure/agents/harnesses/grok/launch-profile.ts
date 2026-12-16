// Grok Build over ACP: the launch profile (_plans/subscription-fallback/design.md,
// D2). `harness-runtimes/grok` pins xAI's package and unpacks its binary;
// `grok agent stdio` speaks ACP natively and reaches xAI itself on the
// operator's SuperGrok plan, so a run has no route (`route: null`, D3) and
// carries no credential — the login lives in `$DATA_DIR/harness/grok`.
//
// What one run is told (spike 2026-10-03, grok 1.0.46):
//   - `--always-approve`: no permission asks; the container is the sandbox;
//   - the tool surface as an allowlist on `session/new` (`_meta.agentProfile`)
//     whenever the contract restricts it — the one hold grok has inside the
//     container: a write or a subagent is not a tool there at all;
//   - the model and its effort as config options, the model first;
//   - the activity's instructions at the head of the first prompt: grok has
//     no seam for system text but a full override;
//   - no updater, no telemetry. A fresh home loads no AGENTS.md (untrusted).
//
// Rogo's MCP tools reach the model through the own `search_tool` /
// `use_tool`, which an allowlist keeps.

import { existsSync } from 'node:fs';
import path from 'node:path';
import { EFFORT_RUNGS } from '@rogo/api-schemas';

import type { Effort } from '../../../../core/domain/execution-profile.js';
import { harnessDir } from '../../harness-root.js';
import type { ConfigOption, LaunchProfile, LaunchRun } from '../acp/launch-profile.js';
import { inheritedEnv } from '../subprocess-env.js';
import { grokErrorClass } from './error-class.js';
import { grokSessionDir, readGrokSession } from './session-usage.js';

// The efforts each model takes; grok refuses one it does not (`-32602`).
const MODEL_EFFORTS: ReadonlyMap<string, readonly Effort[]> = new Map<string, readonly Effort[]>([
  ['grok-4.6', ['low', 'medium', 'high', 'xhigh']],
  ['grok-4.5', ['low', 'medium', 'high']],
]);
const ALL_EFFORTS: readonly Effort[] = ['low', 'medium', 'high', 'xhigh'];

export function grokEffort(asked: Effort, model: string): Effort {
  const levels = MODEL_EFFORTS.get(model) ?? ALL_EFFORTS;
  if (levels.includes(asked)) return asked;
  const below = EFFORT_RUNGS.slice(0, EFFORT_RUNGS.indexOf(asked)).filter((rung) =>
    levels.includes(rung),
  );
  return below.at(-1) ?? levels[0] ?? asked;
}

// The contract's tool names → the own (`agentProfile.tools`). A contract
// tool with none here gives grok nothing.
const GROK_TOOLS: ReadonlyMap<string, readonly string[]> = new Map<string, readonly string[]>([
  ['Read', ['read_file']],
  ['Grep', ['grep']],
  ['Glob', ['list_dir']],
  ['Bash', ['run_terminal_command', 'get_command_or_subagent_output', 'kill_command_or_subagent']],
  ['Write', ['write']],
  ['Edit', ['search_replace']],
  ['MultiEdit', ['search_replace']],
  ['TodoWrite', ['todo_write']],
  ['Task', ['spawn_subagent']],
]);

// the names → the contract's, for the transcript and the UI.
export const GROK_TOOL_NAMES: ReadonlyMap<string, string> = new Map([
  ['read_file', 'Read'],
  ['grep', 'Grep'],
  ['list_dir', 'Glob'],
  ['run_terminal_command', 'Bash'],
  ['write', 'Write'],
  ['search_replace', 'Edit'],
  ['todo_write', 'TodoWrite'],
  ['spawn_subagent', 'Task'],
]);

// The vocabulary names grok has no tool of its own for (model-step-tools 1.4).
export const GROK_UNTRANSLATED_TOOLS: ReadonlyMap<string, string> = new Map([
  [
    'MultiEdit',
    'the `search_replace` is both Edit and MultiEdit (`GROK_TOOLS`); it is named Edit in a transcript, so a MultiEdit rule is held through Edit.',
  ],
  ['NotebookEdit', 'grok has no notebook tool; nothing to allow, and nothing to deny.'],
  [
    'BashOutput',
    'the command output and kill tools load with Bash (`GROK_TOOLS`); they are not named apart, so denying Bash holds them.',
  ],
  [
    'KillShell',
    'the command output and kill tools load with Bash (`GROK_TOOLS`); they are not named apart, so denying Bash holds them.',
  ],
  ['WebFetch', 'grok has no web fetch tool Rogo loads; nothing to allow, and nothing to deny.'],
  ['WebSearch', 'grok has no web search tool Rogo loads; nothing to allow, and nothing to deny.'],
]);

function restricted(run: LaunchRun): boolean {
  return run.tools !== null || run.disallowedTools.length > 0;
}

function permitted(run: LaunchRun, tool: string): boolean {
  return (run.tools === null || run.tools.includes(tool)) && !run.disallowedTools.includes(tool);
}

// The grok tools a restricted run may use; null for an unrestricted one.
export function grokToolAllowlist(run: LaunchRun): string[] | null {
  if (!restricted(run)) return null;
  const allowed = new Set<string>();
  for (const [contractTool, grokTools] of GROK_TOOLS) {
    if (permitted(run, contractTool)) for (const tool of grokTools) allowed.add(tool);
  }
  return [...allowed];
}

// The unpacked binary (`harness-runtimes/grok/install.sh`), or a named failure.
function grokBinary(): string {
  const file = path.join(harnessDir('grok'), 'bin', 'grok');
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- under the harness's own folder.
  if (!existsSync(file)) {
    throw new Error(`harness 'grok' is not installed at ${file}; run pnpm harnesses:install`);
  }
  return file;
}

export interface GrokLaunchOptions {
  readonly dataDir: string;
  readonly binary?: () => string;
}

export function createGrokLaunchProfile(options: GrokLaunchOptions): LaunchProfile {
  const stateDir = path.join(options.dataDir, 'harness', 'grok');
  return {
    id: 'grok',
    command: options.binary ?? grokBinary,
    // `--no-auto-update` is a top-level flag; `--always-approve` an agent one.
    args: () => ['--no-auto-update', 'agent', '--always-approve', 'stdio'],
    // The shared allowlist (`subprocess-env.ts`) and the own keys; no credential.
    env: (_run, parent) => ({
      ...inheritedEnv(parent),
      GROK_HOME: stateDir,
      GROK_DISABLE_AUTOUPDATER: '1',
      GROK_TELEMETRY_ENABLED: 'false',
      GROK_TELEMETRY_TRACE_UPLOAD: 'false',
    }),
    files: () => [],
    configOptions: (run): ConfigOption[] => [
      { id: 'model', value: run.model },
      ...(run.effort === null
        ? []
        : [{ id: 'reasoning_effort', value: grokEffort(run.effort, run.model) }]),
    ],
    sessionMeta: (run) => {
      const tools = grokToolAllowlist(run);
      if (tools === null) return null;
      return {
        agentProfile: {
          name: 'rogo',
          description: 'A Rogo activity, on the tools its contract allows.',
          tools,
        },
      };
    },
    instructionsInPrompt: true,
    toolNames: GROK_TOOL_NAMES,
    untranslatedTools: GROK_UNTRANSLATED_TOOLS,
    // grok speaks `session/resume`, but a resume's usage was never observed (spike 2026-10-18,
    // _plans/mvp-rework/01-session-resume.md Decision 6): Rogo resumes no Grok session, and its
    // capabilities say `resumes: false` to match (checked at boot).
    resume: 'none',
    close: true,
    stateDir: () => stateDir,
    // One request per usage.json turn; a turn naming no model takes the run's.
    recordedSession: ({ sessionId, cwd, model }) =>
      readGrokSession(stateDir, cwd, sessionId, model),
    // The session's folder, keyed by the cwd the run used — a look-only
    // copy's, for a run in one (run-analysis-service 2.3).
    transcriptFiles: ({ sessionId, cwd }) =>
      Promise.resolve([grokSessionDir(stateDir, cwd, sessionId)]),
    errorClass: grokErrorClass,
  };
}
