/* eslint-disable security/detect-non-literal-fs-filename -- temp-dir fixtures under this spec's own mkdtemp root */
// model-step-tools 12.2 — the developer's command rules (`RAW_GIT_AND_SHELL_EDIT_RULES`) hold in
// the real Claude Code CLI under `bypassPermissions`, the mode every headless developer run uses.
// The subject is the CLI's own permission check, so the CLI runs for real (the Agent SDK's bundled
// binary, as `ClaudeAgentSdkRunner` starts it: `tools`, `disallowedTools`, `permissionMode`,
// `settingSources: []`); only the model is a fake — a Messages API on loopback that calls `Bash`
// with each command in turn and reads what the CLI answered. No network, no login, no spend.
//
// What a prefix rule sees is pinned as the CLI does it: a compound line (`cd . && git log`) is
// split and refused, but a command inside `sh -c '…'` runs. That is the gap the turn audit's count
// measures (12.1). Seen on the CLI the SDK 0.3.281 bundles, 2026-11-14: every refusal reads
// "Permission to use Bash with command … has been denied."

import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { query } from '@anthropic-ai/claude-agent-sdk';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { RAW_GIT_AND_SHELL_EDIT_RULES } from '../../../src/agent-execution/core/domain/shell-command-rules.js';

const COMMIT = ['com', 'mit'].join('');

// Each command the fake model calls `Bash` with, in order.
const CALLS = [
  { key: 'git', command: 'git status --short' },
  { key: 'git-write', command: `git ${COMMIT} --allow-empty -m probe` },
  { key: 'sed', command: "sed -i 's/one/two/' file.txt" },
  { key: 'compound', command: 'cd . && git log -1' },
  { key: 'wrapped', command: "sh -c 'git status --short'" },
  { key: 'control', command: 'echo control-ran' },
] as const;

interface Answer {
  readonly text: string;
  readonly isError: boolean;
}

interface ToolResultBlock {
  type: string;
  tool_use_id: string;
  content?: string | { type: string; text?: string }[];
  is_error?: boolean;
}

function textOf(content: ToolResultBlock['content']): string {
  if (typeof content === 'string') return content;
  return (content ?? []).map((part) => part.text ?? '').join('');
}

// The tool results the CLI has sent back so far, by tool_use id.
function answersIn(body: { messages?: { role: string; content: unknown }[] }): Map<string, Answer> {
  const answers = new Map<string, Answer>();
  for (const message of body.messages ?? []) {
    if (message.role !== 'user' || !Array.isArray(message.content)) continue;
    for (const block of message.content as ToolResultBlock[]) {
      if (block.type !== 'tool_result') continue;
      answers.set(block.tool_use_id, {
        text: textOf(block.content),
        isError: block.is_error === true,
      });
    }
  }
  return answers;
}

function sse(res: ServerResponse, events: Record<string, unknown>[]): void {
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
  for (const event of events) {
    res.write(`event: ${String(event['type'])}\ndata: ${JSON.stringify(event)}\n\n`);
  }
  res.end();
}

function reply(
  res: ServerResponse,
  stream: boolean,
  block: Record<string, unknown>,
  stop: string,
): void {
  const message = {
    id: `msg_${String(Date.now())}`,
    type: 'message',
    role: 'assistant',
    model: 'claude-opus-5-5',
    stop_reason: null,
    stop_sequence: null,
    usage: { input_tokens: 10, output_tokens: 1 },
  };
  if (!stream) {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ...message, content: [block], stop_reason: stop }));
    return;
  }
  const isTool = block['type'] === 'tool_use';
  sse(res, [
    { type: 'message_start', message: { ...message, content: [] } },
    {
      type: 'content_block_start',
      index: 0,
      content_block: isTool ? { ...block, input: {} } : { type: 'text', text: '' },
    },
    {
      type: 'content_block_delta',
      index: 0,
      delta: isTool
        ? { type: 'input_json_delta', partial_json: JSON.stringify(block['input']) }
        : { type: 'text_delta', text: String(block['text']) },
    },
    { type: 'content_block_stop', index: 0 },
    {
      type: 'message_delta',
      delta: { stop_reason: stop, stop_sequence: null },
      usage: { output_tokens: 5 },
    },
    { type: 'message_stop' },
  ]);
}

// The fake model: calls Bash with the next unanswered command, then ends its turn.
function fakeModel(seen: Map<string, Answer>): Server {
  return createServer((req: IncomingMessage, res: ServerResponse) => {
    let raw = '';
    req.on('data', (chunk: Buffer) => {
      raw += chunk.toString('utf8');
    });
    req.on('end', () => {
      const url = req.url ?? '';
      if (url.includes('count_tokens')) {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ input_tokens: 10 }));
        return;
      }
      if (!url.includes('/v1/messages')) {
        res.writeHead(404, { 'content-type': 'application/json' });
        res.end('{}');
        return;
      }
      const body = JSON.parse(raw === '' ? '{}' : raw) as {
        stream?: boolean;
        tools?: { name: string }[];
        messages?: { role: string; content: unknown }[];
      };
      const stream = body.stream === true;
      // A side request (a title, a summary) carries no tools: it gets plain text.
      if (!(body.tools ?? []).some((tool) => tool.name === 'Bash')) {
        reply(res, stream, { type: 'text', text: 'ok' }, 'end_turn');
        return;
      }
      for (const [id, answer] of answersIn(body)) seen.set(id, answer);
      const next = CALLS.find((call) => !seen.has(`toolu_${call.key}`));
      if (next === undefined) {
        reply(res, stream, { type: 'text', text: 'done' }, 'end_turn');
        return;
      }
      reply(
        res,
        stream,
        {
          type: 'tool_use',
          id: `toolu_${next.key}`,
          name: 'Bash',
          input: { command: next.command },
        },
        'tool_use',
      );
    });
  });
}

let server: Server;
let workdir: string;
let home: string;
const seen = new Map<string, Answer>();

beforeAll(async () => {
  server = fakeModel(seen);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  workdir = mkdtempSync(path.join(tmpdir(), 'rogo-cc-rules-'));
  home = mkdtempSync(path.join(tmpdir(), 'rogo-cc-home-'));
  execFileSync('git', ['init', '-q'], { cwd: workdir });
  writeFileSync(path.join(workdir, 'file.txt'), 'one\n');
}, 30_000);

afterAll(async () => {
  await new Promise<void>((resolve) => {
    server.close(() => {
      resolve();
    });
  });
  rmSync(workdir, { recursive: true, force: true });
  rmSync(home, { recursive: true, force: true });
});

function answer(key: string): Answer | undefined {
  return seen.get(`toolu_${key}`);
}

async function runDeveloperLikeSession(): Promise<void> {
  const { port } = server.address() as AddressInfo;
  const env: Record<string, string> = {
    PATH: process.env['PATH'] ?? '/usr/bin:/bin',
    HOME: home,
    CLAUDE_CONFIG_DIR: path.join(home, '.claude'),
    ANTHROPIC_BASE_URL: `http://127.0.0.1:${String(port)}`,
    ANTHROPIC_API_KEY: 'sk-ant-api03-fixture',
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    DISABLE_AUTOUPDATER: '1',
    DISABLE_TELEMETRY: '1',
  };
  const stream = query({
    prompt: 'Run the commands.',
    options: {
      cwd: workdir,
      model: 'claude-opus-5-5',
      permissionMode: 'bypassPermissions',
      settingSources: [],
      tools: ['Bash', 'Read', 'Edit', 'Write'],
      disallowedTools: [...RAW_GIT_AND_SHELL_EDIT_RULES],
      maxTurns: CALLS.length + 2,
      env,
    },
  });
  for await (const message of stream) {
    if (message.type === 'result') break;
  }
}

describe('the developer’s command rules in the real Claude Code CLI, under bypassPermissions', () => {
  it('refuse raw git and in-place edits; a wrapped command and a plain one run', async () => {
    await runDeveloperLikeSession();

    for (const key of ['git', 'git-write', 'sed', 'compound']) {
      expect(answer(key)?.isError, key).toBe(true);
      expect(answer(key)?.text, key).toMatch(/denied|not allowed|permission/i);
    }
    // The refused edit never touched the file, and nothing was recorded by git.
    expect(readFileSync(path.join(workdir, 'file.txt'), 'utf8')).toBe('one\n');
    expect(() =>
      execFileSync('git', ['rev-parse', 'HEAD'], { cwd: workdir, stdio: 'ignore' }),
    ).toThrow();

    // A prefix rule sees the line it was handed: inside `sh -c` git runs (12.1 counts it).
    expect(answer('wrapped')?.isError).toBe(false);
    expect(answer('control')).toEqual({
      text: expect.stringContaining('control-ran'),
      isError: false,
    });
  }, 120_000);
});
