import { expect, it } from 'vitest';
import {
  changeFile,
  developerRequest,
  replayFingerprint,
} from '../../../../scripts/activity-bench/developer-tools.js';
import type { RunParams } from '../../../../src/agent-execution/core/ports/HeadlessAgentRunner.port.js';
import { DEVELOPER_TOOLS } from '../../../../src/change-requests/core/structured-contract/write-tools.js';

const developer: RunParams = {
  model: 'fixture',
  authMode: 'subscription',
  prompt: 'synthetic',
  cwd: '/trial',
  tools: DEVELOPER_TOOLS,
  allowedTools: DEVELOPER_TOOLS,
  sessionTools: { serverName: 'fixture', tools: [] },
};
it('isolates shell access on both harnesses, restricting Codex writes to the tool host', () => {
  const codex = developerRequest(developer, 'codex', []);
  expect(codex.tools).not.toContain('Write');
  expect(codex.tools).not.toContain('Edit');
  expect(codex.sessionTools?.tools.map((t) => t.name)).toEqual(['isolated_shell', 'write_file']);
  const claude = developerRequest(developer, 'claude_code', []);
  expect(claude.tools).toContain('Write');
  for (const request of [claude, codex]) {
    expect(request.tools).not.toContain('Bash');
    expect(request.allowedTools).not.toContain('Bash');
    expect(request.allowedTools).toContain('mcp__fixture__isolated_shell');
  }
  expect(developer.tools).toContain('Bash');
  const read = { ...developer, tools: ['Read'] };
  expect(developerRequest(read, 'codex', [])).toBe(read);
  expect(replayFingerprint(developer, 'codex').isolated).not.toEqual(
    replayFingerprint(developer, 'claude_code').isolated,
  );
  expect(replayFingerprint(read, 'codex').isolated).toBeUndefined();
});
it('refuses paths outside the worktree, agent settings, Git metadata and CR exports', async () => {
  for (const file of [
    '../sibling',
    '/outside',
    '.GiT/config',
    '.codex/auth.json',
    '.claude/settings.json',
    '_rogo/change-requests/CR-1/index',
    'nested/.git/config',
  ]) {
    await expect(changeFile('/trial', file, 'no')).rejects.toThrow(
      /(Protected|relative|records|outside)/,
    );
  }
});
