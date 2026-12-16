// A dsh run loads only the tools its contract permits.
//
// The bug this pins: `tools` and `disallowedTools` reached the ACP runner and
// stopped there. The runner's permission policy was the only enforcement, and
// at `bypassPermissions` dsh runs `danger-full-access` with approval `never` —
// it never asks, so the policy was never consulted. Prod CR-1 (2026-09-26): a
// dsh code reviewer, whose contract allows Read/Grep/Glob and forbids Bash,
// ran the repository's whole `npm run check` five times from `bash`, six of
// the step's eleven minutes.
//
// Checked against dsh 0.1.2-rc.1 itself: with this patch the model is sent no
// `bash`, a call to it is `unknown tool`, and `write` is refused by the
// read-only sandbox.

import { describe, expect, it } from 'vitest';
import { launchRunFor } from '../../../src/agent-execution/infrastructure/agents/harnesses/acp/AcpSession.js';
import type { LaunchRun } from '../../../src/agent-execution/infrastructure/agents/harnesses/acp/launch-profile.js';
import { createDshLaunchProfile } from '../../../src/agent-execution/infrastructure/agents/harnesses/dsh/launch-profile.js';
import { READ_ONLY_DISALLOWED_TOOLS } from '../../../src/change-requests/core/structured-contract/read-only-tools.js';
import { DEVELOPER_TOOLS } from '../../../src/change-requests/core/structured-contract/write-tools.js';
import { routeThrough } from '../../_helpers/acp/routes.js';

const profile = createDshLaunchProfile({ dataDir: '/data' });

const MODEL = 'openrouter/@preset/rogo-qwen3-8-flash';

function run(tools: string[] | null, disallowedTools: string[]): LaunchRun {
  return {
    model: MODEL,
    route: routeThrough('openrouter', MODEL),
    contextWindow: null,
    effort: null,
    permissionMode: 'bypassPermissions',
    authMode: 'none',
    settingSources: [],
    systemPromptAppend: null,
    tools,
    disallowedTools,
    cwd: '/data/worktrees/cr-1',
    mcp: null,
    tmpDir: '/data/run-tmp',
  };
}

function disabledRows(launch: LaunchRun): string[] {
  const patch = profile.files(launch)[0]?.content ?? '';
  return [...patch.matchAll(/^- id: (tool-[\w-]+)\n {2}disabled: true$/gm)].map((m) => m[1] ?? '');
}

function sandbox(launch: LaunchRun): string | undefined {
  return profile.env(launch, {})['DSH_PERMISSION_MODE'];
}

describe('dsh tool surface', () => {
  it('a code reviewer (Read/Grep/Glob, read-only denials) loads no shell and runs read-only', () => {
    const review = run(['Read', 'Grep', 'Glob'], READ_ONLY_DISALLOWED_TOOLS);
    const off = disabledRows(review);
    expect(off).toEqual(
      expect.arrayContaining(['tool-bash', 'tool-jobs', 'tool-web', 'tool-subagent']),
    );
    expect(off).toEqual(
      expect.arrayContaining(['tool-workflow', 'tool-ralph', 'tool-str-replace-editor']),
    );
    expect(off).not.toContain('tool-fs');
    expect(off).not.toContain('tool-fs-search');
    // tool-fs brings write/edit along with read; the sandbox is what stops them.
    expect(sandbox(review)).toBe('read-only');
  });

  it('the developer surface keeps its shell and writes, and loses web, subagents and agent spawners', () => {
    const developer = run(DEVELOPER_TOOLS, []);
    const off = disabledRows(developer);
    expect(off).not.toContain('tool-bash');
    expect(off).not.toContain('tool-jobs');
    expect(off).not.toContain('tool-fs');
    expect(off).not.toContain('tool-str-replace-editor');
    expect(off).toEqual(
      expect.arrayContaining(['tool-web', 'tool-subagent', 'tool-workflow', 'tool-ralph']),
    );
    expect(sandbox(developer)).toBe('danger-full-access');
  });

  it('disallowedTools removes from the base set: the developer surface with the read-only denials is read-only', () => {
    const planner = run(DEVELOPER_TOOLS, READ_ONLY_DISALLOWED_TOOLS);
    expect(disabledRows(planner)).toEqual(expect.arrayContaining(['tool-bash', 'tool-jobs']));
    expect(sandbox(planner)).toBe('read-only');
  });

  it('an unrestricted run is left as it was: every tool, the mode it asked for', () => {
    const open = run(null, []);
    expect(disabledRows(open)).toEqual([]);
    expect(sandbox(open)).toBe('danger-full-access');
  });

  it('launchRunFor carries the port params and the route through', () => {
    const route = routeThrough('openrouter', MODEL);
    const launch = launchRunFor(
      {
        model: MODEL,
        permissionMode: 'bypassPermissions',
        authMode: 'none',
        tools: ['Read'],
        disallowedTools: ['Bash'],
        cwd: '/w',
      },
      route,
    );
    expect(launch.model).toBe(MODEL);
    expect(launch.route).toBe(route);
    expect(launch.tools).toEqual(['Read']);
    expect(launch.disallowedTools).toEqual(['Bash']);
    const bareRoute = routeThrough('ollama', 'm');
    const bare = launchRunFor(
      {
        model: 'm',
        permissionMode: 'default',
        authMode: 'none',
        cwd: '/w',
      },
      bareRoute,
    );
    expect(bare.route).toBe(bareRoute);
    expect(bare.tools).toBeNull();
    expect(bare.disallowedTools).toEqual([]);
  });
});
