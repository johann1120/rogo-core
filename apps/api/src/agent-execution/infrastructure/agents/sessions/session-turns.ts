// A hosted session's events folded into the turns a trace records
// (_plans/initiatives-and-epics/detailed-design-stage2.md, chunk 4b). A
// headless run hands its turns over when it returns; a hosted session only
// streams events, so the host watches the stream a feature's session relays
// and builds the same `CapturedTurn`s from it: one per prompt, its text, its
// tool calls with their outcomes, closed by the `idle` status every harness
// emits when a prompt's work is done.
//
// Usage is the session's, not a prompt's: both harnesses report it after each
// prompt as a `usage.tick` of scope `session`, and the last one seen is what
// the session spent in this process. It goes on the LAST turn only, as the
// headless runner does, because every consumer sums the turns.

import type { CapturedToolCall, CapturedTurn, TokenUsage } from '../../../core/domain/agent.js';
import type { SessionEventBody } from '../../../core/ports/AgentSessionRunner.port.js';

export interface SessionSpend {
  usage: TokenUsage;
  // The provider's own figure: a number, 0 for free, null for billed and
  // unpriced, undefined when the harness said nothing.
  costUsd: number | null | undefined;
}

export class SessionTurnFold {
  private readonly done: CapturedTurn[] = [];
  private open: { text: string[]; tools: CapturedToolCall[]; startedAt: string } | undefined;
  private spend: SessionSpend | undefined;

  constructor(private readonly now: () => string = () => new Date().toISOString()) {}

  observe(body: SessionEventBody): void {
    switch (body.kind) {
      case 'agent.text': {
        if (body.state !== 'streaming') this.current().text.push(body.text);
        return;
      }
      case 'tool.started': {
        this.current().tools.push({
          toolUseId: body.refId,
          name: body.toolName,
          input: body.input ?? {},
        });
        return;
      }
      case 'tool.ended': {
        const call = this.open?.tools.find((tool) => tool.toolUseId === body.refId);
        if (call === undefined) return;
        if (body.summary !== undefined) call.resultSummary = body.summary;
        call.isError = body.outcome !== 'ok';
        return;
      }
      case 'session.status': {
        if (body.status === 'idle' || body.status === 'ended' || body.status === 'error') {
          this.closeTurn();
        }
        return;
      }
      case 'usage.tick': {
        if (body.scope !== 'session') return;
        // Each tick replaces the last, never adds to it; a tick with no cached count leaves the
        // cache unknown (CR-17), never 0.
        this.spend = {
          usage: {
            inputTokens: body.inputTokens,
            outputTokens: body.outputTokens,
            totalTokens: body.inputTokens + body.outputTokens,
            ...(body.cachedInputTokens !== undefined && {
              cachedInputTokens: body.cachedInputTokens,
            }),
          },
          costUsd: body.costUsd,
        };
        return;
      }
      default: {
        return;
      }
    }
  }

  // Every turn so far, a turn still open included (a session parked mid-turn
  // did that work too), with the session's usage on the last.
  turns(): CapturedTurn[] {
    const turns = [...this.done];
    if (this.open !== undefined) turns.push(this.toTurn(this.open, turns.length + 1));
    const last = turns.at(-1);
    if (last !== undefined && this.spend !== undefined) {
      turns[turns.length - 1] = { ...last, usage: this.spend.usage };
    }
    return turns;
  }

  spent(): SessionSpend | undefined {
    return this.spend;
  }

  private current(): { text: string[]; tools: CapturedToolCall[]; startedAt: string } {
    this.open ??= { text: [], tools: [], startedAt: this.now() };
    return this.open;
  }

  private closeTurn(): void {
    if (this.open === undefined) return;
    this.done.push(this.toTurn(this.open, this.done.length + 1));
    this.open = undefined;
  }

  private toTurn(
    open: { text: string[]; tools: CapturedToolCall[]; startedAt: string },
    index: number,
  ): CapturedTurn {
    const text = open.text.join('\n\n');
    return {
      index,
      text,
      textBytes: Buffer.byteLength(text, 'utf8'),
      toolCalls: open.tools.map((tool) => ({ ...tool })),
      startedAt: open.startedAt,
      endedAt: this.now(),
    };
  }
}
