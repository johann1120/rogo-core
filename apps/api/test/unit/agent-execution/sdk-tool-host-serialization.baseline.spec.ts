// Baseline (_plans/cr-assist-tool-limits.md, 0.3): what `sdk-tool-host.ts` hands Claude Code as a
// hosted tool's result text, today. A result is `JSON.stringify(result)` — compact; since 1.1, indented one field per line over the
// inline cap (`toolResultText`) — a string result goes through as it is, and a thrown handler error is its message with
// `isError`. Claude Code saves a result over its MCP output cap (~25k tokens) to a file; a result
// whose JSON is over 100k characters is over that cap whatever the tokenizer.
//
// Phase 1.1 changes the over-cap results only (indented, `JSON.stringify(result, null, 1)`): it edits
// the tests named "over the inline cap" and leaves the small ones as they are.

import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import type {
  SessionToolDefinition,
  SessionToolResponseLimit,
} from '../../../src/agent-execution/core/ports/session-tools.js';
import type { SdkToolResult } from '../../../src/agent-execution/infrastructure/agents/harnesses/claude-code/sdk.js';
import {
  buildSdkMcpServers,
  type SdkToolHostModule,
} from '../../../src/agent-execution/infrastructure/agents/harnesses/claude-code/sdk-tool-host.js';
import { sessionToolResponseContract } from '../../port-contracts/SessionToolResponse.contract.js';

// Over Claude Code's inline cap whatever the tokenizer: 100k characters is well past ~25k tokens.
const OVER_CAP_CHARS = 100_000;

type Handler = (args: Record<string, unknown>, extra: unknown) => Promise<SdkToolResult>;

// The handler the host registers for one tool, driven as the SDK would drive it.
function hosted(
  handler: SessionToolDefinition['handler'],
  responseLimit?: SessionToolResponseLimit,
): Handler {
  let registered: Handler | undefined;
  const sdk: SdkToolHostModule = {
    createSdkMcpServer: (options) => ({ name: options.name }),
    tool: (_name, _description, _schema, wrapped) => {
      registered = wrapped;
      return {};
    },
  };
  buildSdkMcpServers(
    sdk,
    {
      serverName: 'rogo-cr',
      ...(responseLimit === undefined ? {} : { responseLimit }),
      tools: [{ name: 'cr_logs', description: 'reads', inputSchema: { q: z.string() }, handler }],
    },
    {
      emitEvent: () => {
        // inert: the serializer is what is pinned
      },
      awaitOwnerAnswer: () => Promise.reject(new Error('no owner')),
      logger: {
        warn: () => {
          // silent
        },
        error: () => {
          // silent
        },
      },
    },
  );
  if (registered === undefined) throw new Error('no tool was registered');
  return registered;
}

describe('sdk-tool-host — result text today (baseline 0.3)', () => {
  it('small success: the result as compact JSON, no isError', async () => {
    const result = await hosted(() => Promise.resolve({ status: 'ok', count: 2, ids: ['a', 'b'] }))(
      { q: 'x' },
      {},
    );
    expect(result).toEqual({
      content: [{ type: 'text', text: '{"status":"ok","count":2,"ids":["a","b"]}' }],
    });
  });

  it('small success, a string result: the string as it is, unquoted', async () => {
    const result = await hosted(() => Promise.resolve('plain answer'))({ q: 'x' }, {});
    expect(result).toEqual({ content: [{ type: 'text', text: 'plain answer' }] });
  });

  it('small error: the thrown message as the text, with isError', async () => {
    const result = await hosted(() => Promise.reject(new Error('no such step')))({ q: 'x' }, {});
    expect(result).toEqual({ content: [{ type: 'text', text: 'no such step' }], isError: true });
  });

  // An object over the inline cap is `toolResultText`'s (packages/api-schemas primitives/tool-results.spec.ts).
  it('over the inline cap, a string result: the string as it is', async () => {
    const big = `${'log line\n'.repeat(OVER_CAP_CHARS / 9)}end`;
    const result = await hosted(() => Promise.resolve(big))({ q: 'x' }, {});
    expect(big.length).toBeGreaterThan(OVER_CAP_CHARS);
    expect(result).toEqual({ content: [{ type: 'text', text: big }] });
  });

  it('over the inline cap, error: the whole thrown message as the text, with isError', async () => {
    const message = `refused: ${'y'.repeat(OVER_CAP_CHARS)}`;
    const result = await hosted(() => Promise.reject(new Error(message)))({ q: 'x' }, {});
    expect(result).toEqual({ content: [{ type: 'text', text: message }], isError: true });
  });
});

sessionToolResponseContract('SDK', (handler, limit) => hosted(handler, limit)({ q: 'x' }, {}));
