// _plans/cr-live-session-transcript-tool.md 2.3: dsh's session log read as entries — the
// assistant's text and tool calls (reasoning left out), the tool results with `isError`, a user
// message; the chunk rows and every other row left out; secrets scrubbed; a torn final line
// skipped; null when the file cannot be read.

import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  copiedDshTranscript,
  readDshTranscript,
} from '../../../src/agent-execution/infrastructure/agents/harnesses/dsh/transcript-entries.js';

const T0 = Date.parse('2026-10-28T12:18:00.000Z');
const line = (o: unknown): string => JSON.stringify(o);
const row = (type: string, seq: number, data: unknown): string =>
  line({ type, seq, time: T0 + seq * 1000, data });

const LOG = [
  line({ type: 'session', version: 0, id: 's-1', cwd: '/worktrees/cr-1' }),
  row('turn/start', 1, { turn: 1 }),
  row('user/message', 2, {
    content: [{ type: 'text', text: 'Review the change request.' }],
    role: 'user',
  }),
  row('agent/inbox/spliced', 3, {
    inserted: [{ content: [{ type: 'text', text: 'a spliced copy' }], role: 'user' }],
  }),
  row('step/start', 4, { turn: 1, step: 1 }),
  line({ type: 'reasoning-chunks', seq0: 5, time0: T0 + 5000, data: { turn: 1, step: 1 } }),
  row('assistant/message', 6, {
    turn: 1,
    step: 1,
    message: {
      role: 'assistant',
      content: [
        { type: 'reasoning', text: 'let me think' },
        { type: 'text', text: 'Reading the plan.' },
        { type: 'tool-call', id: 'c1', name: 'bash', arguments: '{"command":"cat plan.yaml"}' },
      ],
    },
  }),
  row('tool/call', 7, { turn: 1, step: 1, callId: 'c1', name: 'bash', arguments: '{}' }),
  row('tool/result', 8, {
    turn: 1,
    step: 1,
    message: {
      content: [
        {
          type: 'tool-result',
          toolCallId: 'c1',
          isError: true,
          content: [
            {
              type: 'text',
              text: 'cat: plan.yaml: No such file (ghp_abcdefghijklmnopqrstuvwxyz0123456789)',
            },
          ],
        },
      ],
    },
  }),
  row('assistant/message', 9, {
    turn: 1,
    step: 2,
    message: { role: 'assistant', content: [{ type: 'reasoning', text: 'only thinking' }] },
  }),
  '{"type":"assistant/message","seq":10,"time":',
].join('\n');

function logFile(text: string): string {
  const file = path.join(mkdtempSync(path.join(tmpdir(), 'dsh-transcript-')), 'session.jsonl');
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- a temp dir this spec made
  writeFileSync(file, text);
  return file;
}

describe('readDshTranscript', () => {
  it('reads the user message, the assistant’s text and tool calls, and the results', async () => {
    const entries = await readDshTranscript(logFile(LOG));
    expect(entries).toEqual([
      {
        at: new Date(T0 + 2000).toISOString(),
        role: 'user',
        text: 'Review the change request.',
        toolCalls: [],
        toolResults: [],
      },
      {
        at: new Date(T0 + 6000).toISOString(),
        role: 'assistant',
        text: 'Reading the plan.',
        toolCalls: [{ name: 'bash', input: '{"command":"cat plan.yaml"}' }],
        toolResults: [],
      },
      {
        at: new Date(T0 + 8000).toISOString(),
        role: 'user',
        text: null,
        toolCalls: [],
        toolResults: [
          {
            isError: true,
            text: expect.stringMatching(/^cat: plan\.yaml: No such file/) as string,
          },
        ],
      },
    ]);
    expect(JSON.stringify(entries)).not.toContain('ghp_abcdefghijklmnopqrstuvwxyz0123456789');
  });

  it('null when the file cannot be read', async () => {
    expect(await readDshTranscript('/nonexistent/session.jsonl')).toBeNull();
  });
});

// one-cr-store 7.3: the CR store's copy of the session's folder reads as its log did.
describe('copiedDshTranscript', () => {
  it('reads the copied session.jsonl; null when the copy holds none', async () => {
    const copied = [
      { relative: 'session.jsonl', content: new Uint8Array(Buffer.from(LOG)) },
      { relative: 'other.json', content: new Uint8Array(Buffer.from('{}')) },
    ];
    expect(copiedDshTranscript(copied)).toEqual(await readDshTranscript(logFile(LOG)));
    expect(copiedDshTranscript([])).toBeNull();
  });
});
