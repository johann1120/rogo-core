// _plans/cr-live-session-transcript-tool.md 2.2: Claude Code's transcript read as entries — the
// model's text and tool calls, the tool results with their error flag, a follow-up sent as text;
// thinking, bookkeeping and subagent lines left out; secrets scrubbed; the file read from the
// harness's own layout, and null when it is not there.

import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  claudeTranscriptEntries,
  copiedClaudeTranscript,
  readClaudeTranscript,
} from '../../../src/agent-execution/infrastructure/agents/harnesses/claude-code/transcript-entries.js';
import { claudeTranscriptFiles } from '../../../src/agent-execution/infrastructure/agents/harnesses/claude-code/transcript-files.js';

const line = (o: unknown): string => JSON.stringify(o);

const TRANSCRIPT = [
  line({ type: 'queue-operation', operation: 'enqueue' }),
  line({
    type: 'user',
    timestamp: '2026-10-27T21:32:54.000Z',
    message: { role: 'user', content: 'Fix the failed entries on top of your previous work.' },
  }),
  line({
    type: 'assistant',
    timestamp: '2026-10-27T21:33:10.000Z',
    message: {
      content: [
        { type: 'thinking', thinking: 'secret plan', signature: 'x' },
        { type: 'text', text: 'Running the tests.' },
        { type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'pnpm check' } },
      ],
    },
  }),
  line({
    type: 'user',
    timestamp: '2026-10-27T21:40:00.000Z',
    message: {
      content: [
        {
          type: 'tool_result',
          tool_use_id: 't1',
          is_error: true,
          content: [{ type: 'text', text: 'check.sh: python3: command not found' }],
        },
      ],
    },
  }),
  line({
    type: 'assistant',
    isSidechain: true,
    timestamp: '2026-10-27T21:41:00.000Z',
    message: { content: [{ type: 'text', text: 'a subagent' }] },
  }),
  line({
    type: 'user',
    timestamp: '2026-10-27T21:42:00.000Z',
    message: {
      content: [
        {
          type: 'tool_result',
          tool_use_id: 't2',
          content: 'token sk-ant-api03-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
        },
      ],
    },
  }),
  'not json',
].join('\n');

describe('claudeTranscriptEntries', () => {
  it('reads the prompt, the text and tool calls, and each result with its error flag', () => {
    const entries = claudeTranscriptEntries(TRANSCRIPT);
    expect(entries.map((e) => [e.at, e.role])).toEqual([
      ['2026-10-27T21:32:54.000Z', 'user'],
      ['2026-10-27T21:33:10.000Z', 'assistant'],
      ['2026-10-27T21:40:00.000Z', 'user'],
      ['2026-10-27T21:42:00.000Z', 'user'],
    ]);
    expect(entries[0]?.text).toBe('Fix the failed entries on top of your previous work.');
    expect(entries[1]).toMatchObject({
      text: 'Running the tests.',
      toolCalls: [{ name: 'Bash', input: '{"command":"pnpm check"}' }],
      toolResults: [],
    });
    expect(entries[2]?.toolResults).toEqual([
      { isError: true, text: 'check.sh: python3: command not found' },
    ]);
  });

  it('leaves out thinking and subagent lines, and scrubs secrets', () => {
    const text = JSON.stringify(claudeTranscriptEntries(TRANSCRIPT));
    expect(text).not.toContain('secret plan');
    expect(text).not.toContain('a subagent');
    expect(text).not.toContain('sk-ant-api03-AAAA');
  });

  it('cuts a long text and a long result', () => {
    const long = 'x'.repeat(2000);
    const [entry] = claudeTranscriptEntries(
      line({ type: 'assistant', message: { content: [{ type: 'text', text: long }] } }),
    );
    expect(entry?.text?.length).toBe(500);
    expect(entry?.text?.endsWith('…')).toBe(true);
  });
});

describe('readClaudeTranscript', () => {
  it('reads the session file from the harness layout; null when it is not there', async () => {
    const configDir = mkdtempSync(path.join(tmpdir(), 'claude-cfg-'));
    const cwd = mkdtempSync(path.join(tmpdir(), 'worktree-'));
    const [file] = claudeTranscriptFiles(configDir, cwd, 'sess-1');
    if (file === undefined) throw new Error('a transcript path');
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- a temp dir this spec made
    mkdirSync(path.dirname(file), { recursive: true });
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- a temp dir this spec made
    writeFileSync(file, TRANSCRIPT);
    expect(await readClaudeTranscript(configDir, cwd, 'sess-1')).toHaveLength(4);
    expect(await readClaudeTranscript(configDir, cwd, 'no-such-session')).toBeNull();
    expect(await readClaudeTranscript(configDir, cwd, '')).toBeNull();
  });
});

// one-cr-store 7.3: the CR store's copy of the session's files reads as the file did.
describe('copiedClaudeTranscript', () => {
  it('reads the session’s main file from the copy; null when the copy holds none', () => {
    const copied = [
      { relative: 'sess-1/subagents/x.jsonl', content: new Uint8Array(Buffer.from('{}')) },
      { relative: 'sess-1.jsonl', content: new Uint8Array(Buffer.from(TRANSCRIPT)) },
    ];
    expect(copiedClaudeTranscript('sess-1', copied)).toEqual(claudeTranscriptEntries(TRANSCRIPT));
    expect(copiedClaudeTranscript('sess-2', copied)).toBeNull();
  });
});
