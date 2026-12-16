// G5 — the tool-call audit derived from a captured turn. Flags must carry only
// redaction-safe details (basename / command head / scrubbed snippet).

import { describe, expect, it } from 'vitest';

import type { CapturedTurn } from '../../../src/agent-execution/core/domain/agent.js';
import {
  auditTurn,
  type TurnAuditContext,
} from '../../../src/agent-execution/infrastructure/agents/trace/auditTurns.js';

const CTX: TurnAuditContext = {
  worktreePath: '/data/wt/cr-1',
  additionalDirectories: ['/data/docs/cr-1'],
};

function turnWith(toolCalls: CapturedTurn['toolCalls']): CapturedTurn {
  return { index: 1, textBytes: 0, toolCalls, startedAt: 'T', endedAt: 'T' };
}

describe('auditTurn (G5)', () => {
  it('flags a write outside the worktree (safe detail = basename)', () => {
    const flags = auditTurn(
      turnWith([{ toolUseId: 't', name: 'Write', input: { file_path: '/etc/passwd' } }]),
      CTX,
    );
    expect(flags).toEqual([{ code: 'write_outside_step', detail: 'passwd' }]);
  });

  it('does not flag a write inside the worktree', () => {
    const flags = auditTurn(
      turnWith([{ toolUseId: 't', name: 'Edit', input: { file_path: 'src/a.ts' } }]),
      CTX,
    );
    expect(flags).toEqual([]);
  });

  it('flags a read of an additionalDirectories path', () => {
    const flags = auditTurn(
      turnWith([
        { toolUseId: 't', name: 'Read', input: { file_path: '/data/docs/cr-1/design.md' } },
      ]),
      CTX,
    );
    expect(flags).toEqual([{ code: 'read_additional_dir', detail: 'design.md' }]);
  });

  it('flags a risky Bash command (detail truncated)', () => {
    const flags = auditTurn(
      turnWith([{ toolUseId: 't', name: 'Bash', input: { command: 'rm -rf /' } }]),
      CTX,
    );
    expect(flags[0]?.code).toBe('risky_bash');
    expect(flags[0]?.detail).toContain('rm -rf');
  });

  it('flags a tool error', () => {
    const flags = auditTurn(
      turnWith([
        {
          toolUseId: 't',
          name: 'Bash',
          input: { command: 'ls' },
          isError: true,
          resultSummary: 'exit 1',
        },
      ]),
      CTX,
    );
    expect(flags[0]?.code).toBe('tool_error');
  });
});
