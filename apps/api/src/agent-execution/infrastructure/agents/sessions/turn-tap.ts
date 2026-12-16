// A hosted session's turns, told to its owner as each ends (_plans/cr-retro/run-analysis-service.md,
// 7.2): the text the model gave in the turn, how the turn ended, and what it spent. A conversation
// about runs files each turn as the answer to the question it answers. The owner's handler never
// stops the stream: its failure is logged.

import type { Logger } from 'pino';

import type { SessionEventBody } from '../../../core/ports/AgentSessionRunner.port.js';
import type { HostedTurn } from '../../../core/ports/SessionHost.port.js';
import { frameBound, type InFrame } from './frame-bound.js';

const ENDS = new Set(['idle', 'ended', 'error']);

export class TurnTap {
  private text: string[] = [];
  private usage: HostedTurn['usage'];
  private costUsd: HostedTurn['costUsd'];
  // Whether anything happened since the last turn ended: a session reporting `idle` before its
  // first turn closes none.
  private active = false;
  // The session's frame, for a turn end that fails later (run-logging 3.6).
  private readonly inFrame: InFrame = frameBound();

  constructor(
    private readonly onTurnEnd: (turn: HostedTurn) => Promise<void>,
    private readonly logger: Pick<Logger, 'warn'>,
    private readonly key: string,
  ) {}

  observe(body: SessionEventBody): void {
    switch (body.kind) {
      case 'agent.text': {
        this.active = true;
        if (body.state !== 'streaming') this.text.push(body.text);
        return;
      }
      case 'tool.started': {
        this.active = true;
        return;
      }
      case 'usage.tick': {
        if (body.scope !== 'turn') return;
        this.active = true;
        this.usage = { inputTokens: body.inputTokens, outputTokens: body.outputTokens };
        if (body.costUsd !== undefined) this.costUsd = body.costUsd;
        return;
      }
      case 'session.status': {
        if (ENDS.has(body.status) && this.active) this.end(body.status as HostedTurn['status']);
        return;
      }
      default: {
        return;
      }
    }
  }

  private end(status: HostedTurn['status']): void {
    const turn: HostedTurn = {
      text: this.text.join('\n\n').trim(),
      status,
      ...(this.usage !== undefined && { usage: this.usage }),
      ...(this.costUsd !== undefined && { costUsd: this.costUsd }),
    };
    this.text = [];
    this.usage = undefined;
    this.costUsd = undefined;
    this.active = false;
    void this.onTurnEnd(turn).catch((error: unknown) => {
      this.inFrame(() => {
        this.logger.warn({ key: this.key, err: error }, 'agent_session.turn_end.failed');
      });
    });
  }
}

// The relay's stream, each event shown to the tap on its way through.
export async function* tapped(
  stream: AsyncIterable<SessionEventBody>,
  tap: TurnTap,
): AsyncIterable<SessionEventBody> {
  for await (const body of stream) {
    tap.observe(body);
    yield body;
  }
}
