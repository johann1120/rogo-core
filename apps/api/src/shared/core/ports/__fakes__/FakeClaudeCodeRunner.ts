// Deterministic, in-memory IHeadlessAgentRunner. Keeps the default test suite
// hermetic — no SDK, no credentials, no network, no cost (P7-D10). Tests
// supply a handler that returns the `finalText` (and optionally overrides
// usage/cost/stopReason) per call; `calls` records every invocation so a
// test can assert the prompt carried the accumulated review comments.
//
// Tool-hosting parity (design-stage machinery §2.5): the handler is ALSO
// handed a `FakeHeadlessRun`, so a test can script the "model" — invoke a
// hosted tool, observe the PreToolUse gate's corrective denial, repair,
// re-invoke — driving the full compose→gate→persist loop against the same
// wire contract (`mcp__<server>__<tool>` names, gate-before-handler ordering)
// the real adapter uses (LSP).

import {
  type IHeadlessAgentRunner,
  ResumeRefusedError,
  type RunParams,
  type RunResult,
} from '../../../../agent-execution/core/ports/HeadlessAgentRunner.port.js';
import { headlessOwnerAnswerRejector } from '../../../../agent-execution/core/ports/session-tools.js';
import type { FakeToolInvocation } from './session-tool-invocation.js';
import { invokeSessionTool } from './session-tool-invocation.js';

export type { FakeToolInvocation } from './session-tool-invocation.js';

export interface FakeHeadlessRun {
  params: RunParams;
  // Invoke a hosted tool by name exactly as the adapter would: matching
  // PreToolUse gate first (denial short-circuits), then the handler with a
  // live SessionToolContext (headless bindings: awaitOwnerAnswer rejects).
  invokeTool(name: string, input: Record<string, unknown>): Promise<FakeToolInvocation>;
}

// The second argument is additive — existing one-arg handlers are unchanged.
export type FakeRunHandler = (
  params: RunParams,
  run: FakeHeadlessRun,
) =>
  | (Partial<RunResult> & Pick<RunResult, 'finalText'>)
  | Promise<Partial<RunResult> & Pick<RunResult, 'finalText'>>;

export class FakeClaudeCodeRunner implements IHeadlessAgentRunner {
  public readonly calls: RunParams[] = [];
  private handler: FakeRunHandler;
  private readonly gone = new Set<string>();

  constructor(handler?: FakeRunHandler) {
    this.handler = handler ?? (() => ({ finalText: 'ok' }));
  }

  setHandler(handler: FakeRunHandler): void {
    this.handler = handler;
  }

  forget(providerSessionId: string): void {
    this.gone.add(providerSessionId);
  }

  async run(params: RunParams): Promise<RunResult> {
    this.calls.push(params);
    if (params.resume !== undefined && this.gone.has(params.resume)) {
      throw new ResumeRefusedError(params.resume);
    }
    // The session a real runner names before its first prompt (01-session-resume, Decision 2):
    // a fork's new id, the resumed one, a pre-chosen one, else the fake's own.
    const session =
      (params.forkSession === true ? params.sessionId : undefined) ??
      params.resume ??
      params.sessionId ??
      'fake-session';
    await params.onSessionStarted?.({
      providerSessionId: session,
      link: {
        harness: 'claude_code',
        model: params.model,
        cwd: params.cwd,
        lookOnly: params.lookOnly === 'checked',
      },
    });
    params.onProgress?.({ kind: 'result', turn: 1 });
    const partial = await this.handler(params, createFakeHeadlessRun(params));
    return {
      finalText: partial.finalText,
      sessionId: partial.sessionId ?? session,
      model: partial.model ?? params.model,
      usage: partial.usage ?? { inputTokens: 100, outputTokens: 50, totalTokens: 150 },
      // `??` would turn an explicit `null` (a test asserting an UNPRICED run)
      // back into a number. Only `undefined` takes the default.
      totalCostUsd: partial.totalCostUsd === undefined ? 0.001 : partial.totalCostUsd,
      numTurns: partial.numTurns ?? 1,
      durationMs: partial.durationMs ?? 5,
      stopReason: partial.stopReason ?? 'end_turn',
      transcript: partial.transcript ?? [],
      turns: partial.turns ?? [],
      ...(partial.requests !== undefined && { requests: partial.requests }),
    };
  }
}

function createFakeHeadlessRun(params: RunParams): FakeHeadlessRun {
  let seq = 0;
  const awaitOwnerAnswer = headlessOwnerAnswerRejector();
  return {
    params,
    invokeTool(name, input) {
      seq += 1;
      return invokeSessionTool(params.sessionTools, name, input, {
        callId: `stc_${String(seq)}`,
        ...(params.correlationId !== undefined && { correlationId: params.correlationId }),
        // A headless run has no viewer: tool events fold onto onProgress
        // exactly as ClaudeAgentSdkRunner's bindings do.
        emitEvent: (event): void => {
          if (event.kind === 'tool.started') {
            params.onProgress?.({ kind: 'tool_use', turn: seq });
          }
        },
        awaitOwnerAnswer,
      });
    },
  };
}
