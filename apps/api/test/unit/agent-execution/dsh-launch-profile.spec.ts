// dsh's launch profile for one fixed run: the command line, the environment its child is handed
// (one credential, the route's, every other one stripped), the run patch it reads, the effort it
// is told, and where its state lives. The tool surface the patch switches off is
// dsh-tool-surface.spec.ts; the model settings it writes on the provider block are
// model-settings.spec.ts.

import { describe, expect, it } from 'vitest';
import { parse as parseYaml } from 'yaml';

import { harnessDir } from '../../../src/agent-execution/infrastructure/agents/harness-root.js';
import type { LaunchRun } from '../../../src/agent-execution/infrastructure/agents/harnesses/acp/launch-profile.js';
import { createDshLaunchProfile } from '../../../src/agent-execution/infrastructure/agents/harnesses/dsh/launch-profile.js';
import { READ_ONLY_DISALLOWED_TOOLS } from '../../../src/change-requests/core/structured-contract/read-only-tools.js';
import { routeThrough } from '../../_helpers/acp/routes.js';

const profile = createDshLaunchProfile({ dataDir: '/data' });
const MODEL = 'splash/incoai/Qwen3.8-27B-Splash';

const RUN: LaunchRun = {
  model: MODEL,
  route: routeThrough('splash', MODEL),
  contextWindow: 249_849,
  effort: 'high',
  permissionMode: 'bypassPermissions',
  authMode: 'api_key',
  settingSources: [],
  systemPromptAppend: 'Review the change.',
  tools: ['Read', 'Grep', 'Glob'],
  disallowedTools: READ_ONLY_DISALLOWED_TOOLS,
  cwd: '/data/worktrees/cr-1',
  mcp: null,
  tmpDir: '/data/run-tmp',
};

const PARENT: NodeJS.ProcessEnv = {
  PATH: '/usr/bin',
  HOME: '/home/node',
  ROGO_PROVIDER_SPLASH_KEY: 'fixture-splash-key',
  ROGO_PROVIDER_OPENROUTER_KEY: 'fixture-openrouter-key',
  ANTHROPIC_API_KEY: 'fixture-anthropic-key',
  CLAUDE_CODE_OAUTH_TOKEN: 'fixture-oauth-token',
};

interface PatchRow {
  id: string;
  disabled?: boolean;
  config?: Record<string, unknown>;
}

function patchOf(run: LaunchRun): PatchRow[] {
  return parseYaml(profile.files(run)[0]?.content ?? '') as PatchRow[];
}

function row(rows: readonly PatchRow[], id: string): PatchRow | undefined {
  return rows.find((r) => r.id === id);
}

describe('the dsh launch profile, for one fixed run', () => {
  it('starts dsh on the acp profile with the run patch from the run folder', () => {
    expect(profile.args(RUN)).toEqual(['--profile', 'acp', '--patch', '/data/run-tmp/run.yml']);
    expect(profile.files(RUN).map((file) => file.path)).toEqual(['/data/run-tmp/run.yml']);
  });

  it("hands the child the route's key alone, its runtime home, no telemetry and the sandbox", () => {
    expect(profile.env(RUN, PARENT)).toEqual({
      PATH: '/usr/bin',
      HOME: '/home/node',
      DSH_HOME: harnessDir('dsh'),
      DSH_TELEMETRY_DISABLED: '1',
      DSH_PERMISSION_MODE: 'read-only',
      ROGO_PROVIDER_SPLASH_KEY: 'fixture-splash-key',
    });
  });

  it('refuses an api_key run whose route key is not set, naming the variable', () => {
    expect(() => profile.env(RUN, { PATH: '/usr/bin' })).toThrow(/ROGO_PROVIDER_SPLASH_KEY/);
  });

  it('points the patch at the route, its served model and window, the session store and the prompt', () => {
    const rows = patchOf(RUN);
    expect(row(rows, 'llm-pi-ai')?.config).toMatchObject({
      providers: {
        splash: {
          baseURL: 'https://splash.fixture/v1',
          apiKeyEnv: 'ROGO_PROVIDER_SPLASH_KEY',
          models: [{ id: 'incoai/Qwen3.8-27B-Splash', contextWindow: 249_849 }],
        },
      },
    });
    const pinned = { provider: 'splash', model: 'incoai/Qwen3.8-27B-Splash' };
    expect(row(rows, 'acp')?.config).toEqual(pinned);
    expect(row(rows, 'agent-default-model')?.config).toEqual(pinned);
    expect(row(rows, 'session-persistence-jsonl')?.config).toEqual({
      root: '/data/harness/dsh/sessions',
      compression: 'none',
    });
    expect(String(row(rows, 'system-prompt')?.config?.['persona'])).toMatch(
      /\n\nReview the change\.$/,
    );
    // No project settings asked for: the repository's agent instructions stay off.
    for (const id of ['agent-instructions', 'session-telemetry-otel', 'session-title-llm']) {
      expect(row(rows, id)?.disabled, id).toBe(true);
    }
  });

  it('tells dsh the effort as a config option, resumes by its own session and keeps state per box', () => {
    expect(profile.configOptions(RUN)).toEqual([{ id: 'reasoning_effort', value: 'high' }]);
    expect(profile.configOptions({ ...RUN, effort: null })).toEqual([]);
    expect(profile.resume).toBe('resume');
    expect(profile.close).toBe(true);
    expect(profile.stateDir('/data')).toBe('/data/harness/dsh');
  });
});
