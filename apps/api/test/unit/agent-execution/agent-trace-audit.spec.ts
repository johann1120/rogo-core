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

function lookOnly(toolCalls: CapturedTurn['toolCalls']): CapturedTurn {
  return { ...turnWith(toolCalls), lookOnly: true };
}

describe('a look-only turn that executed something', () => {
  it('flags a shell command, with its head', () => {
    const flags = auditTurn(
      lookOnly([{ toolUseId: 't', name: 'Bash', input: { command: 'node -e "1"' } }]),
      CTX,
    );
    expect(flags).toContainEqual({ code: 'look_only_execution', detail: 'shell: node -e "1"' });
  });

  it('flags a script, and a tool called from inside one', () => {
    const flags = auditTurn(
      lookOnly([
        { toolUseId: 'cell', name: 'exec', input: {}, script: 'text(6*7)' },
        {
          toolUseId: 'exec-1',
          name: 'read_file',
          input: { path: 'a.ts' },
          script: 'read_file, called from an exec cell',
        },
      ]),
      CTX,
    );
    expect(flags).toEqual([
      { code: 'look_only_execution', detail: 'script: text(6*7)' },
      { code: 'look_only_execution', detail: 'script: read_file, called from an exec cell' },
    ]);
  });

  it('does not flag a read through Rogo’s tools, nor a denied command', () => {
    const flags = auditTurn(
      lookOnly([
        { toolUseId: 'r', name: 'read_file', input: { path: 'a.ts' } },
        {
          toolUseId: 'd',
          name: 'Bash',
          input: { command: 'node -e 1' },
          isError: true,
          resultSummary: 'permission denied by policy',
        },
      ]),
      CTX,
    );
    expect(flags.map((flag) => flag.code)).toEqual(['permission_denied']);
  });

  it('flags nothing on a run that may write', () => {
    const flags = auditTurn(
      turnWith([{ toolUseId: 't', name: 'Bash', input: { command: 'node -e 1' } }]),
      CTX,
    );
    expect(flags).toEqual([]);
  });
});
