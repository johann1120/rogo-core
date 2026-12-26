import { promises as disk } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import type { RunParams } from '../../src/agent-execution/core/ports/HeadlessAgentRunner.port.js';
import type { SessionToolDefinition } from '../../src/agent-execution/core/ports/session-tools.js';
import { editablePath } from '../../src/change-requests/core/scope/worktree-edits.js';
import { toolWireName } from '../../src/change-requests/core/structured-contract/contract.js';
import {
  developerSurface,
  requestFingerprint,
} from '../../src/run-insights/core/activity-replay/preparation.js';
import { canonicalJson, sha256 } from '../../src/shared/core/domain/content-digest.js';
import { getGitService } from '../../src/shared/core/ports/GitService.port.js';

export interface CommandRecord {
  digest: string;
  exitCode: number;
  timedOut: boolean;
  outputDigest: string;
}

export async function changeFile(
  worktreePath: string,
  file: string,
  content: string | null,
  fs: typeof disk = disk,
) {
  const rel = editablePath(file, {
    worktreePath,
    permitted: null,
    provenance: { exportedPaths: [] },
  });
  const parts = rel.toLowerCase().split('/');
  if (
    parts.some((p) => ['.git', '.claude', '.codex', '.env', '.netrc'].includes(p)) ||
    /^(?:_rogo|_adf)\/change-requests(?:\/|$)/i.test(rel)
  )
    throw new Error('Protected replay file');
  if (content === null) {
    const target = path.join(worktreePath, rel);
    const info = await fs.lstat(target);
    if ((await fs.realpath(target)) !== target || !info.isFile())
      throw new Error('Expected a regular worktree file');
    await fs.unlink(target);
  } else await getGitService().writeFile(worktreePath, rel, content);
  return { path: rel, deleted: content === null };
}

const writeShape = {
  path: z.string().min(1).max(500),
  content: z.string().max(512_000).nullable(),
};
const shellShape = { command: z.string().min(1).max(32_000) };

export function developerRequest(
  p: RunParams,
  harness: string,
  records: CommandRecord[],
): RunParams {
  const server = p.sessionTools;
  if (!server || !developerSurface(p)) return p;
  const codex = harness === 'codex';
  const extra: SessionToolDefinition[] = [
    {
      name: 'isolated_shell',
      description:
        'Run a Bash command in a fresh offline Linux copy of the current files with Node 24. No credentials, Git metadata or network. Writes are discarded. Use file tools for persistent edits and run_check for repository checks.',
      inputSchema: shellShape,
      handler: async (input) => {
        const { command } = z.object(shellShape).parse(input);
        const { runIsolated } = await import('./checks.js');
        const result = await runIsolated(
          p.cwd,
          ['/bin/bash', '-lc', command],
          p.signal ? { signal: p.signal } : {},
        );
        records.push({
          digest: sha256(command),
          exitCode: result.exitCode,
          timedOut: result.timedOut,
          outputDigest: sha256(result.outputTail),
        });
        return result;
      },
    },
  ];
  if (codex)
    extra.push({
      name: 'write_file',
      description:
        'Create or replace a file in the trial worktree using its repository-relative path and entire text. Pass null to delete a file. Use edit_files for exact replacements.',
      inputSchema: writeShape,
      handler: async (input) => {
        const { path: file, content } = z.object(writeShape).parse(input);
        return changeFile(p.cwd, file, content);
      },
    });
  const tools = server.tools.filter((t) => t.name !== 'format_files');
  if (extra.some((t) => tools.some((own) => own.name === t.name)))
    throw new Error('Duplicate replay tool');
  const enabled = (tool: string) =>
    !['Bash', 'BashOutput', 'KillShell'].includes(tool) &&
    (!codex || !['Write', 'Edit', 'MultiEdit', 'NotebookEdit'].includes(tool));
  return {
    ...p,
    tools: p.tools?.filter((tool) => enabled(tool)) ?? [],
    allowedTools: [
      ...(p.allowedTools ?? []).filter((tool) => enabled(tool)),
      ...extra.map((t) => toolWireName(server.serverName, t.name)),
    ],
    sessionTools: { ...server, tools: [...tools, ...extra] },
  };
}

export function replayFingerprint(p: RunParams, harness: string) {
  const effective = developerRequest(p, harness, []);
  return {
    ...requestFingerprint(p),
    ...(effective !== p && { isolated: sha256(canonicalJson(requestFingerprint(effective))) }),
  };
}
