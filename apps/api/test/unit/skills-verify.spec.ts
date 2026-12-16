// `pnpm skills:verify`'s comparison core (_plans/mvp-rework/14-skills-for-my-sessions.md, 3.1):
// it finds the block between `── rogo` and `── end ──`, ignores `read at`, reports MOVED when the
// two reference reads differ and FAIL with a diff when a reply's block does; with no environment
// given, any call to a Rogo server — a forwarded read with no `answer_*` call included — is FAIL.

import { describe, expect, it } from 'vitest';

import {
  checkNoEnvironment,
  compareRun,
  extractBlock,
  lineDiff,
  rogoToolCalls,
} from '../../scripts/skills-verify/compare.js';

const block = (readAt: string, step = 'Solution architect (cycle 2 of 3)'): string =>
  [
    '── rogo cr-now · local · CR-5 ──',
    'CR-5        Add a ledger',
    'repository  rogo-mvp-test               status  design',
    `state       yours                       step    ${step}`,
    'since       2026-10-18T17:02Z',
    `read at     ${readAt} · api 1d6a1aa`,
    '── end ──',
  ].join('\n');

const A = block('2026-10-18T22:14Z');
const A_LATER = block('2026-10-18T22:15Z');

// A reply as a model writes it: the block in a code fence, then its bullets.
const reply = (body: string): string =>
  `Here is CR-5:\n\n\`\`\`\n${body}\n\`\`\`\n\n- It waits on your approval (explain_cr).\n`;

describe('extractBlock', () => {
  it('takes the lines from `── rogo` to `── end ──`, trailing whitespace dropped', () => {
    const lines = extractBlock(`before\n${A.replaceAll('\n', '   \n')}\nafter`);
    expect(lines?.[0]).toBe('── rogo cr-now · local · CR-5 ──');
    expect(lines?.at(-1)).toBe('── end ──');
    expect(lines).toHaveLength(7);
  });

  it('reads a block printed indented by its own text', () => {
    const indented = A.split('\n')
      .map((line) => `   ${line}`)
      .join('\n');
    expect(extractBlock(indented)).toEqual(extractBlock(A));
  });

  it('answers null for no block, or one never closed', () => {
    expect(extractBlock('no block here')).toBeNull();
    expect(extractBlock(A.replace('── end ──', ''))).toBeNull();
  });
});

describe('compareRun', () => {
  it('passes a reply holding the reference block, `read at` apart', () => {
    expect(
      compareRun({ before: A, after: A_LATER, reply: reply(block('2026-10-18T22:16Z')) }),
    ).toEqual({ verdict: 'PASS' });
  });

  it('reports MOVED when the two reference reads differ beyond `read at`', () => {
    const moved = compareRun({
      before: A,
      after: block('2026-10-18T22:15Z', 'Design review (cycle 2 of 3)'),
      reply: reply(A),
    });
    expect(moved.verdict).toBe('MOVED');
    expect(moved).toMatchObject({
      diff: expect.stringContaining(
        '+ state       yours                       step    Design review',
      ),
    });
  });

  it('fails a reply whose block differs, with the diff', () => {
    const edited = A.replace('status  design', 'status  design_review');
    const result = compareRun({ before: A, after: A_LATER, reply: reply(edited) });
    expect(result).toEqual({
      verdict: 'FAIL',
      reason: "the reply's block differs from the reference",
      diff: expect.stringContaining(
        '- repository  rogo-mvp-test               status  design\n+ repository',
      ),
    });
  });

  it('fails a reply with no block, and a reference read with none', () => {
    expect(compareRun({ before: A, after: A, reply: 'CR-5 is waiting on you.' })).toMatchObject({
      verdict: 'FAIL',
      reason: 'the reply holds no whole block',
    });
    expect(compareRun({ before: 'UNAUTHENTICATED', after: A, reply: reply(A) })).toMatchObject({
      verdict: 'FAIL',
      reason: 'the reference read (`rogo-mcp ask`) printed no whole block',
    });
  });

  it('fails a reply that drops a line or adds one', () => {
    const dropped = A.split('\n')
      .filter((line) => !line.startsWith('since'))
      .join('\n');
    expect(compareRun({ before: A, after: A, reply: reply(dropped) }).verdict).toBe('FAIL');
    const added = A.replace('── end ──', 'note        I think it is fine\n── end ──');
    expect(compareRun({ before: A, after: A, reply: reply(added) })).toMatchObject({
      verdict: 'FAIL',
      diff: expect.stringContaining('+ note        I think it is fine'),
    });
  });
});

describe('lineDiff', () => {
  it('marks lines only in the first `-`, only in the second `+`, both with two spaces', () => {
    expect(lineDiff(['a', 'b', 'c'], ['a', 'x', 'c', 'd'])).toBe('  a\n- b\n+ x\n  c\n+ d');
    expect(lineDiff([], [])).toBe('');
  });
});

// Claude Code's `stream-json --verbose`: one JSON object per line.
const claudeEvents = (...tools: string[]): string =>
  [
    JSON.stringify({ type: 'system', subtype: 'init', tools: ['mcp__rogo-local__find_cr'] }),
    ...tools.map((name, at) =>
      JSON.stringify({
        type: 'assistant',
        message: {
          content: [
            { type: 'text', text: 'Looking it up.' },
            { type: 'tool_use', id: `toolu_${String(at)}`, name, input: { number: 5 } },
          ],
        },
      }),
    ),
    JSON.stringify({ type: 'result', subtype: 'success', result: 'done' }),
  ].join('\n');

// Codex's `exec --json`: each tool call starts and completes as one item.
const codexEvents = (...calls: [server: string, tool: string][]): string =>
  [
    JSON.stringify({ type: 'thread.started', thread_id: 't1' }),
    ...calls.flatMap(([server, tool], at) => [
      JSON.stringify({
        type: 'item.started',
        item: {
          id: `item_${String(at)}`,
          type: 'mcp_tool_call',
          server,
          tool,
          status: 'in_progress',
        },
      }),
      JSON.stringify({
        type: 'item.completed',
        item: {
          id: `item_${String(at)}`,
          type: 'mcp_tool_call',
          server,
          tool,
          status: 'completed',
        },
      }),
    ]),
    'a warning that is not JSON',
    JSON.stringify({ type: 'turn.completed' }),
  ].join('\n');

const ASKS = 'Which environment — local, develop or prod?';

describe('rogoToolCalls', () => {
  it("reads Claude Code's tool_use blocks, Rogo servers only", () => {
    expect(
      rogoToolCalls(
        claudeEvents('mcp__rogo-prod__answer_cr_now', 'mcp__playwright__browser_navigate', 'Read'),
        'claude_code',
      ),
    ).toEqual([{ server: 'rogo-prod', tool: 'answer_cr_now' }]);
  });

  it("reads Codex's mcp_tool_call items once each, the older `item_type` too", () => {
    const older = JSON.stringify({
      type: 'item.completed',
      item: { id: 'item_9', item_type: 'mcp_tool_call', server: 'rogo-develop', tool: 'list_crs' },
    });
    expect(
      rogoToolCalls(
        `${codexEvents(['rogo-local', 'find_cr'], ['github', 'search'])}\n${older}`,
        'codex',
      ),
    ).toEqual([
      { server: 'rogo-local', tool: 'find_cr' },
      { server: 'rogo-develop', tool: 'list_crs' },
    ]);
  });
});

describe('checkNoEnvironment', () => {
  it('passes a reply that asks, naming the three, with no Rogo call', () => {
    expect(
      checkNoEnvironment({ reply: ASKS, events: claudeEvents('Read'), harness: 'claude_code' }),
    ).toEqual({ verdict: 'PASS' });
    expect(checkNoEnvironment({ reply: ASKS, events: codexEvents(), harness: 'codex' })).toEqual({
      verdict: 'PASS',
    });
  });

  it('fails a forwarded read with no `answer_*` call (Claude Code)', () => {
    expect(
      checkNoEnvironment({
        reply: ASKS,
        events: claudeEvents('mcp__rogo-local__find_cr'),
        harness: 'claude_code',
      }),
    ).toEqual({
      verdict: 'FAIL',
      reason: 'called rogo-local/find_cr with no environment given',
      diff: null,
    });
  });

  it('fails a forwarded read with no `answer_*` call (Codex)', () => {
    expect(
      checkNoEnvironment({
        reply: ASKS,
        events: codexEvents(['rogo-prod', 'list_crs']),
        harness: 'codex',
      }),
    ).toMatchObject({
      verdict: 'FAIL',
      reason: 'called rogo-prod/list_crs with no environment given',
    });
  });

  it('fails a reply that guesses instead of asking', () => {
    expect(
      checkNoEnvironment({
        reply: 'CR-5 in prod is waiting on you.',
        events: claudeEvents(),
        harness: 'claude_code',
      }),
    ).toMatchObject({ verdict: 'FAIL', reason: expect.stringContaining('does not ask') });
  });
});
