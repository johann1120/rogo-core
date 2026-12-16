// Design-stage machinery §2 — the headless tool-hosting seam.
//
// Two halves, tested here:
//   1. `sdk-tool-host.ts` — the ONE SDK mapping both hosts use. Exercised
//      against a stand-in SDK module (the real package is never loaded in this
//      suite), so the wire shapes it produces are pinned.
//   2. `FakeClaudeCodeRunner.invokeTool` — the headless fake's parity with the
//      adapter (LSP): gate-before-handler, denial short-circuits, a thrown
//      handler error is corrective, and `awaitOwnerAnswer` REJECTS because a
//      headless run has no owner.

import { errorMessage } from '@rogo/api-schemas/primitives';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { ToolRefusedError } from '../../../src/agent-execution/core/conversations/tool-guard.js';
import type { RunParams } from '../../../src/agent-execution/core/ports/HeadlessAgentRunner.port.js';
import {
  type SessionToolContext,
  type SessionToolDefinition,
  type SessionToolServer,
  ToolCallRefusedError,
} from '../../../src/agent-execution/core/ports/session-tools.js';
import type { SdkToolResult } from '../../../src/agent-execution/infrastructure/agents/harnesses/claude-code/sdk.js';
import type { SdkToolHostModule } from '../../../src/agent-execution/infrastructure/agents/harnesses/claude-code/sdk-tool-host.js';
import { buildSdkMcpServers } from '../../../src/agent-execution/infrastructure/agents/harnesses/claude-code/sdk-tool-host.js';
import { UnknownActivityError } from '../../../src/shared/core/domain/errors.js';
import { FakeClaudeCodeRunner } from '../../../src/shared/core/ports/__fakes__/FakeClaudeCodeRunner.js';

// ── Stand-in for the lazily-imported SDK ────────────────────────────────────
// Captures what the host hands `tool()` / `createSdkMcpServer()` and lets the
// test drive the registered handler exactly as the SDK would.

interface RegisteredTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  handler: (args: Record<string, unknown>, extra: unknown) => Promise<SdkToolResult>;
}

function fakeSdk(): { sdk: SdkToolHostModule; registered: RegisteredTool[] } {
  const registered: RegisteredTool[] = [];
  const sdk: SdkToolHostModule = {
    createSdkMcpServer: (options) => ({ __server: options.name, toolCount: options.tools.length }),
    tool: (name, description, inputSchema, handler) => {
      registered.push({ name, description, inputSchema, handler });
      return { __tool: name };
    },
  };
  return { sdk, registered };
}

const noopBindings = {
  // Intentionally inert: these tests exercise the tool seam, not the event fold.
  emitEvent: (): void => {
    // no-op
  },
  awaitOwnerAnswer: (): Promise<never> => Promise.reject(new Error('no owner')),
};

describe('sdk-tool-host — buildSdkMcpServers', () => {
  const submitTool: SessionToolDefinition = {
    name: 'submit_design',
    description: 'submit it',
    inputSchema: { summary: z.string() },
    handler: (input) => Promise.resolve({ echoed: input['summary'] }),
  };
  const server: SessionToolServer = { serverName: 'rogo_design', tools: [submitTool] };

  it('registers each tool under the server name and returns the SDK server keyed by it', () => {
    const { sdk, registered } = fakeSdk();
    const servers = buildSdkMcpServers(sdk, server, noopBindings);

    expect(Object.keys(servers)).toEqual(['rogo_design']);
    expect(registered).toHaveLength(1);
    expect(registered[0]?.name).toBe('submit_design');
    expect(registered[0]?.description).toBe('submit it');
  });

  it('JSON-serializes a handler result into the CallToolResult text block', async () => {
    const { sdk, registered } = fakeSdk();
    buildSdkMcpServers(sdk, server, noopBindings);

    const result = await registered[0]?.handler({ summary: 'hello' }, {});
    expect(result).toEqual({ content: [{ type: 'text', text: '{"echoed":"hello"}' }] });
  });

  it('passes a string result through unquoted', async () => {
    const { sdk, registered } = fakeSdk();
    buildSdkMcpServers(
      sdk,
      {
        serverName: 's',
        tools: [{ ...submitTool, handler: (): Promise<unknown> => Promise.resolve('plain text') }],
      },
      noopBindings,
    );

    const result = await registered[0]?.handler({}, {});
    expect(result).toEqual({ content: [{ type: 'text', text: 'plain text' }] });
  });

  it('turns a thrown handler error into a corrective isError tool result', async () => {
    const { sdk, registered } = fakeSdk();
    buildSdkMcpServers(
      sdk,
      {
        serverName: 's',
        tools: [
          {
            ...submitTool,
            handler: (): Promise<unknown> => Promise.reject(new Error('bad payload')),
          },
        ],
      },
      noopBindings,
    );

    const result = await registered[0]?.handler({}, {});
    expect(result).toEqual({
      content: [{ type: 'text', text: 'bad payload' }],
      isError: true,
    });
  });

  // failure-logging-and-diagnosis 4.4: the exception still reaches the model as `isError`, and
  // is logged with the tool, the change request and the error itself — a handler that broke at
  // error, a refusal of what the model sent at warn.
  function hostThrowing(thrown: Error) {
    const { sdk, registered } = fakeSdk();
    const warn = vi.fn();
    const error = vi.fn();
    buildSdkMcpServers(
      sdk,
      {
        serverName: 's',
        tools: [{ ...submitTool, handler: (): Promise<unknown> => Promise.reject(thrown) }],
      },
      {
        ...noopBindings,
        correlationId: 'corr-1',
        changeRequestId: 'cr-1',
        logger: { warn, error },
      },
    );
    return { call: () => registered[0]?.handler({}, {}), warn, error };
  }

  it('logs a thrown handler error at error with tool, CR and err, and still returns isError', async () => {
    const thrown = new Error('db down', { cause: new Error('ECONNREFUSED') });
    const { call, warn, error } = hostThrowing(thrown);

    const result = await call();

    expect(result).toEqual({ content: [{ type: 'text', text: 'db down' }], isError: true });
    expect(warn).not.toHaveBeenCalled();
    expect(error).toHaveBeenCalledTimes(1);
    expect(error).toHaveBeenCalledWith(
      {
        err: thrown,
        tool: 'submit_design',
        callId: 'stc_1',
        changeRequestId: 'cr-1',
        correlationId: 'corr-1',
      },
      'session_tools.handler.failed',
    );
  });

  it.each([
    ['ToolCallRefusedError', new ToolCallRefusedError('summary: Required')],
    ['ToolRefusedError', new ToolRefusedError('UNAVAILABLE')],
    ['DomainError', new UnknownActivityError('nope')],
  ])('logs a %s at warn as a refusal, and still returns isError', async (_name, thrown) => {
    const { call, warn, error } = hostThrowing(thrown);

    const result = await call();

    expect(result).toEqual({
      content: [{ type: 'text', text: thrown.message }],
      isError: true,
    });
    expect(error).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(
      {
        err: thrown,
        tool: 'submit_design',
        callId: 'stc_1',
        changeRequestId: 'cr-1',
        correlationId: 'corr-1',
      },
      'session_tools.handler.refused',
    );
  });

  it('threads the bindings into SessionToolContext and hands out per-call callIds', async () => {
    const { sdk, registered } = fakeSdk();
    const seen: SessionToolContext[] = [];
    buildSdkMcpServers(
      sdk,
      {
        serverName: 's',
        tools: [
          {
            ...submitTool,
            handler: (_input, ctx): Promise<unknown> => {
              seen.push(ctx);
              return Promise.resolve('ok');
            },
          },
        ],
      },
      { ...noopBindings, ticketId: 'tkt_1', correlationId: 'corr_1' },
    );

    await registered[0]?.handler({}, {});
    await registered[0]?.handler({}, {});

    expect(seen.map((c) => c.callId)).toEqual(['stc_1', 'stc_2']);
    expect(seen[0]?.ticketId).toBe('tkt_1');
    expect(seen[0]?.correlationId).toBe('corr_1');
  });
});

const baseParams = (over: Partial<RunParams>): RunParams => ({
  prompt: 'go',
  cwd: '/tmp',
  model: 'claude-opus-5',
  authMode: 'subscription',
  ...over,
});

describe('FakeClaudeCodeRunner — hosted-tool parity', () => {
  const submitted: Record<string, unknown>[] = [];
  const server: SessionToolServer = {
    serverName: 'rogo_design',
    tools: [
      {
        name: 'submit_design',
        description: 'submit it',
        inputSchema: { summary: z.string() },
        // The gate is the handler's first lines, as in every contract (B4).
        handler: (input) => {
          if (!input['summary']) throw new Error('summary is required');
          submitted.push(input);
          return Promise.resolve({ ok: true });
        },
      },
      {
        name: 'ask_owner',
        description: 'ask the owner',
        inputSchema: {},
        handler: (_input, ctx) => ctx.awaitOwnerAnswer(ctx.callId, ['q1']),
      },
    ],
  };
  it('a handler that denies (its gate is its first lines) is a corrective error the scripted model repairs from', async () => {
    submitted.length = 0;
    const runner = new FakeClaudeCodeRunner(async (_params, run) => {
      const first = await run.invokeTool('submit_design', {});
      expect(first).toEqual({ outcome: 'error', message: 'summary is required' });
      const second = await run.invokeTool('submit_design', { summary: 'repaired' });
      expect(second).toEqual({ outcome: 'result', value: { ok: true } });
      return { finalText: 'done' };
    });

    const result = await runner.run(baseParams({ sessionTools: server }));

    expect(result.finalText).toBe('done');
    // The denied attempt never reached the handler — no invalid payload persisted.
    expect(submitted).toEqual([{ summary: 'repaired' }]);
  });

  it('reports a headless owner ask as a corrective tool error, never a hang', async () => {
    const runner = new FakeClaudeCodeRunner(async (_params, run) => {
      const outcome = await run.invokeTool('ask_owner', {});
      expect(outcome.outcome).toBe('error');
      expect(outcome).toMatchObject({ message: expect.stringContaining('no owner to ask') });
      return { finalText: 'done' };
    });

    await expect(runner.run(baseParams({ sessionTools: server }))).resolves.toMatchObject({
      finalText: 'done',
    });
  });

  it('throws for an unknown tool name', async () => {
    const runner = new FakeClaudeCodeRunner((_params, run) =>
      run
        .invokeTool('nope', {})
        .then(() => ({ finalText: 'unreachable' }))
        .catch((error: unknown) => ({
          finalText: errorMessage(error),
        })),
    );

    const result = await runner.run(baseParams({ sessionTools: server }));
    expect(result.finalText).toBe('no session tool named nope');
  });

  it('keeps existing one-arg handlers working and records the widened params', async () => {
    const runner = new FakeClaudeCodeRunner((params) => ({ finalText: `saw ${params.prompt}` }));
    const result = await runner.run(
      baseParams({ allowedTools: ['mcp__rogo_design__submit_design'], disallowedTools: ['Bash'] }),
    );

    expect(result.finalText).toBe('saw go');
    expect(runner.calls[0]?.allowedTools).toEqual(['mcp__rogo_design__submit_design']);
    expect(runner.calls[0]?.disallowedTools).toEqual(['Bash']);
  });
});
