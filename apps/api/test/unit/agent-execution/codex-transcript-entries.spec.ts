// _plans/cr-live-session-transcript-tool.md 2.3: Codex's rollout read as entries — the assistant's
// and the user's messages, its tool calls (`exec`, a namespaced function) and their outputs,
// `exec`'s "Script failed" as the one error; developer messages, reasoning, sub-agent messages and
// the event stream left out; secrets scrubbed; a torn tail skipped; the rollout found by its
// thread id, and null when it is not there.

import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  codexTranscriptEntries,
  copiedCodexTranscript,
  readCodexTranscript,
} from '../../../src/agent-execution/infrastructure/agents/harnesses/codex/transcript-entries.js';

const THREAD = '01a15638-ca85-7cb2-a740-a1b71a99b8c7';
const line = (o: unknown): string => JSON.stringify(o);
const item = (timestamp: string, payload: unknown): string =>
  line({ timestamp, type: 'response_item', payload });

const ROLLOUT = [
  line({ timestamp: '2026-10-28T12:18:00.000Z', type: 'session_meta', payload: { id: THREAD } }),
  item('2026-10-28T12:18:00.100Z', {
    type: 'message',
    role: 'developer',
    content: [{ type: 'input_text', text: '# Your deliverable is one submit call' }],
  }),
  item('2026-10-28T12:18:00.200Z', {
    type: 'message',
    role: 'user',
    content: [{ type: 'input_text', text: 'Review the change request.' }],
  }),
  item('2026-10-28T12:18:05.000Z', { type: 'reasoning', summary: [], encrypted_content: 'gAAA' }),
  item('2026-10-28T12:18:06.000Z', {
    type: 'custom_tool_call',
    call_id: 'c1',
    name: 'exec',
    input: 'text(await tools.exec_command({cmd:"pnpm check"}))',
  }),
  line({
    timestamp: '2026-10-28T12:18:06.500Z',
    type: 'event_msg',
    payload: { type: 'token_count' },
  }),
  item('2026-10-28T12:19:00.000Z', {
    type: 'custom_tool_call_output',
    call_id: 'c1',
    output: [
      { type: 'input_text', text: 'Script failed\nWall time 0.1 seconds\n' },
      { type: 'input_text', text: 'token sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789' },
    ],
  }),
  item('2026-10-28T12:19:01.000Z', {
    type: 'function_call',
    namespace: 'clock',
    name: 'sleep',
    call_id: 'c2',
    arguments: '{"seconds":5}',
  }),
  item('2026-10-28T12:19:06.000Z', { type: 'function_call_output', call_id: 'c2', output: 'ok' }),
  item('2026-10-28T12:19:07.000Z', {
    type: 'agent_message',
    author: '/root',
    content: [{ type: 'input_text', text: 'to a sub-agent' }],
  }),
  item('2026-10-28T12:19:10.000Z', {
    type: 'message',
    role: 'assistant',
    content: [{ type: 'output_text', text: '' }],
  }),
  item('2026-10-28T12:19:11.000Z', {
    type: 'message',
    role: 'assistant',
    content: [{ type: 'output_text', text: 'The verifier must run first.' }],
  }),
  '{"timestamp":"2026-10-28T12:19:12.000Z","type":"response_item","payload":{"type":"mess',
].join('\n');

describe('codexTranscriptEntries', () => {
  it('reads the messages, tool calls and outputs, in order', () => {
    expect(codexTranscriptEntries(ROLLOUT)).toEqual([
      {
        at: '2026-10-28T12:18:00.200Z',
        role: 'user',
        text: 'Review the change request.',
        toolCalls: [],
        toolResults: [],
      },
      {
        at: '2026-10-28T12:18:06.000Z',
        role: 'assistant',
        text: null,
        toolCalls: [{ name: 'exec', input: 'text(await tools.exec_command({cmd:"pnpm check"}))' }],
        toolResults: [],
      },
      {
        at: '2026-10-28T12:19:00.000Z',
        role: 'user',
        text: null,
        toolCalls: [],
        toolResults: [
          {
            isError: true,
            text: expect.stringMatching(/^Script failed Wall time 0\.1 seconds token /) as string,
          },
        ],
      },
      {
        at: '2026-10-28T12:19:01.000Z',
        role: 'assistant',
        text: null,
        toolCalls: [{ name: 'clock.sleep', input: '{"seconds":5}' }],
        toolResults: [],
      },
      {
        at: '2026-10-28T12:19:06.000Z',
        role: 'user',
        text: null,
        toolCalls: [],
        toolResults: [{ isError: false, text: 'ok' }],
      },
      {
        at: '2026-10-28T12:19:11.000Z',
        role: 'assistant',
        text: 'The verifier must run first.',
        toolCalls: [],
        toolResults: [],
      },
    ]);
  });

  it('scrubs secrets before it reads a line', () => {
    const text = JSON.stringify(codexTranscriptEntries(ROLLOUT));
    expect(text).not.toContain('sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789');
  });
});

describe('readCodexTranscript', () => {
  it('finds the rollout by its thread id under the state dir, and null when it is not there', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'codex-transcript-'));
    const day = path.join(home, 'sessions', '2026', '10', '28');
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- a temp dir this spec made
    mkdirSync(day, { recursive: true });
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- a temp dir this spec made
    writeFileSync(path.join(day, `rollout-2026-10-28T12-18-00-${THREAD}.jsonl`), ROLLOUT);

    const entries = await readCodexTranscript(home, THREAD);
    expect(entries).toHaveLength(6);
    expect(await readCodexTranscript(home, 'another-thread')).toBeNull();
    expect(await readCodexTranscript(home, '')).toBeNull();
  });
});

// one-cr-store 7.3: the CR store's copy of the rollout reads as the file did.
describe('copiedCodexTranscript', () => {
  it('reads the copied rollout; null when the copy holds none', () => {
    const copied = [{ relative: 'rollout.jsonl', content: new Uint8Array(Buffer.from(ROLLOUT)) }];
    expect(copiedCodexTranscript(copied)).toEqual(codexTranscriptEntries(ROLLOUT));
    expect(copiedCodexTranscript([])).toBeNull();
  });
});
