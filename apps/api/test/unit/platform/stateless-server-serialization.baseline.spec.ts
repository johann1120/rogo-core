// Baseline (_plans/cr-assist-tool-limits.md, 0.3): what `statelessServer` (the editor's and the
// agent interfaces' MCP servers, `stateless-server.ts`) answers a tool call with, today, read off
// the wire by an MCP client. A result is `JSON.stringify(result)` — one compact line, however big —
// an act's own refusal (`status: 'refused'`) is a result like any other, and a thrown error is
// `{ error: <the caller's refusal> }` as compact JSON with `isError`. Claude Code saves a result
// over its MCP output cap (~25k tokens) to a file; one whose JSON is over 100k characters is over
// that cap whatever the tokenizer.
//
// Phase 1.1 changes the over-cap results only (indented, `JSON.stringify(result, null, 1)`): it edits
// the tests named "over the inline cap" and leaves the small ones as they are.

// eslint-disable-next-line n/no-missing-import
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
// eslint-disable-next-line n/no-missing-import
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import {
  type OperationsSystem,
  statelessServer,
  type ToolRefusal,
} from '../../../src/platform/features/mcp/stateless-server.js';

// Over Claude Code's inline cap whatever the tokenizer: 100k characters is well past ~25k tokens.
const OVER_CAP_CHARS = 100_000;

const system: OperationsSystem = {
  kind: 'system',
  systemId: 'sys-ops',
  name: 'ops',
  customerId: null,
};

const NOT_CONTROLLABLE: ToolRefusal = {
  code: 'CR_NOT_CONTROLLABLE',
  status: 409,
  message: 'The change request is not controllable.',
};

// One call to a one-tool server whose tool resolves `answer` or rejects; the refusal mapping
// answers `refusal` for whatever it threw. What the client got back, as it got it.
async function callWith(
  run: () => Promise<unknown>,
  refusal: ToolRefusal = NOT_CONTROLLABLE,
): Promise<unknown> {
  const server = statelessServer<OperationsSystem>({
    name: 'rogo-cr',
    system,
    tools: [
      {
        name: 'cr_logs',
        description: 'Reads a change request’s log.',
        inputShape: { changeRequestId: z.string().optional() },
        run,
      },
    ],
    errorOf: () => refusal,
    failedEvent: 'test.tool.failed',
  });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  const client = new Client({ name: 'test', version: '1.0.0' });
  await client.connect(clientSide);
  try {
    return await client.callTool({ name: 'cr_logs', arguments: {} });
  } finally {
    await client.close();
    await server.close();
  }
}

// A result like a long `cr_logs` read: many small records, its JSON over the cap.
function bigResult(): { lines: { seq: number; level: string; line: string }[] } {
  return {
    lines: Array.from({ length: 1500 }, (_, seq) => ({
      seq,
      level: 'info',
      line: `step entered, attempt ${String(seq)} ${'x'.repeat(60)}`,
    })),
  };
}

describe('statelessServer — result text today (baseline 0.3)', () => {
  it('small success: the result as compact JSON, no isError', async () => {
    const got = await callWith(() => Promise.resolve({ status: 'ok', count: 2, ids: ['a', 'b'] }));
    expect(got).toEqual({
      content: [{ type: 'text', text: '{"status":"ok","count":2,"ids":["a","b"]}' }],
    });
  });

  it('small success, a string result: JSON, so quoted', async () => {
    const got = await callWith(() => Promise.resolve('plain answer'));
    expect(got).toEqual({ content: [{ type: 'text', text: '"plain answer"' }] });
  });

  it('small success, an act’s own refusal: a result, compact JSON, no isError', async () => {
    const refused = {
      status: 'refused',
      decision: 'alone',
      says: 'nothing to cancel',
      output: { code: 'NO_SESSION', status: 409 },
    };
    const got = await callWith(() => Promise.resolve(refused));
    expect(got).toEqual({
      content: [
        {
          type: 'text',
          text: '{"status":"refused","decision":"alone","says":"nothing to cancel","output":{"code":"NO_SESSION","status":409}}',
        },
      ],
    });
  });

  it('small error: { error: refusal } as compact JSON, with isError', async () => {
    const got = await callWith(() => Promise.reject(new Error('not controllable')));
    expect(got).toEqual({
      content: [
        {
          type: 'text',
          text: '{"error":{"code":"CR_NOT_CONTROLLABLE","status":409,"message":"The change request is not controllable."}}',
        },
      ],
      isError: true,
    });
  });

  it('over the inline cap, success: one field per line, JSON.stringify(result, null, 1) (1.1)', async () => {
    const big = bigResult();
    const got = (await callWith(() => Promise.resolve(big))) as {
      content: { type: string; text: string }[];
    };
    expect(JSON.stringify(big).length).toBeGreaterThan(OVER_CAP_CHARS);
    const expected = JSON.stringify(big, null, 1);
    expect(got).toEqual({ content: [{ type: 'text', text: expected }] });
    const text = got.content[0]?.text ?? '';
    expect(text.split('\n').length).toBeGreaterThan(1000);
    expect(JSON.parse(text)).toEqual(big);
  });

  it('over the inline cap, error: one field per line, JSON.stringify({ error }, null, 1), with isError (1.1)', async () => {
    const refusal: ToolRefusal = {
      code: 'VALIDATION_FAILED',
      status: 400,
      message: 'The arguments are not valid.',
      details: Array.from({ length: 1500 }, (_, at) => ({
        field: `lines.${String(at)}`,
        message: `Expected string, received number ${'z'.repeat(60)}`,
      })),
    };
    const got = (await callWith(() => Promise.reject(new Error('bad')), refusal)) as {
      content: { type: string; text: string }[];
    };
    expect(JSON.stringify({ error: refusal }).length).toBeGreaterThan(OVER_CAP_CHARS);
    const expected = JSON.stringify({ error: refusal }, null, 1);
    expect(got).toEqual({ content: [{ type: 'text', text: expected }], isError: true });
    expect(got.content[0]?.text.split('\n').length).toBeGreaterThan(1500);
  });
});
