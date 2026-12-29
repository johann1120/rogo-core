import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';

import type { Redis } from 'ioredis';
import type { Logger } from 'pino';
import { z } from 'zod';

import {
  type IRogoTools,
  type RogoToolDescription,
  RogoToolRefused,
  type RogoToolSummary,
  type RogoToolsRun,
} from '../../core/ports/RogoTools.port.js';

const CALLS = 'rogo:run-tools:calls';
const replyKey = (id: string): string => `rogo:run-tools:reply:${id}`;

const runSchema = z.object({
  runId: z.string(),
  changeRequestId: z.string().nullable(),
  customerId: z.string().nullable(),
  readOnly: z.boolean(),
});
const askSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('list'), run: runSchema }),
  z.object({ kind: z.literal('describe'), run: runSchema, tools: z.array(z.string()) }),
  z.object({
    kind: z.literal('call'),
    run: runSchema,
    tool: z.string(),
    args: z.record(z.string(), z.unknown()),
  }),
]);
const envelopeSchema = z.object({ id: z.string(), startBy: z.number(), ask: askSchema });
const replySchema = z.discriminatedUnion('ok', [
  z.object({ ok: z.literal(true), value: z.unknown() }),
  z.object({ ok: z.literal(false), code: z.string(), message: z.string() }),
]);
type Ask = z.infer<typeof askSchema>;
type Reply = z.infer<typeof replySchema>;

export interface RogoToolsTiming {
  readonly pickUpMs: number;
  readonly answerMs: number;
  readonly pollMs: number;
}
const TIMING: RogoToolsTiming = { pickUpMs: 20_000, answerMs: 300_000, pollMs: 100 };

export class RedisRogoToolsClient implements IRogoTools {
  constructor(
    private readonly client: Pick<Redis, 'rpush' | 'lrem' | 'getdel'>,
    private readonly timing: RogoToolsTiming = TIMING,
  ) {}

  async list(run: RogoToolsRun): Promise<readonly RogoToolSummary[]> {
    return (await this.ask({ kind: 'list', run })) as readonly RogoToolSummary[];
  }

  async describe(
    run: RogoToolsRun,
    tools: readonly string[],
  ): Promise<readonly RogoToolDescription[]> {
    return (await this.ask({
      kind: 'describe',
      run,
      tools: [...tools],
    })) as readonly RogoToolDescription[];
  }

  call(run: RogoToolsRun, tool: string, args: Record<string, unknown>): Promise<unknown> {
    return this.ask({ kind: 'call', run, tool, args });
  }

  private async ask(ask: Ask): Promise<unknown> {
    const id = randomUUID();
    const askedAt = Date.now();
    const startBy = askedAt + this.timing.pickUpMs;
    const envelope = JSON.stringify({ id, startBy, ask });
    await this.client.rpush(CALLS, envelope);
    let taken = false;
    while (Date.now() < askedAt + this.timing.answerMs) {
      const raw = await this.client.getdel(replyKey(id));
      if (raw !== null) return answerIn(replySchema.parse(JSON.parse(raw)));
      if (!taken && Date.now() >= startBy) {
        if ((await this.client.lrem(CALLS, 1, envelope)) > 0) {
          throw new RogoToolRefused(
            'UNAVAILABLE',
            'Rogo’s tools do not answer just now; nothing was done. Try again later.',
          );
        }
        taken = true;
      }
      await sleep(this.timing.pollMs);
    }
    throw new RogoToolRefused(
      'NO_ANSWER',
      'Rogo took the call and has not answered. Whether an act took effect is not known: read its subject before asking again.',
    );
  }
}

function answerIn(reply: Reply): unknown {
  if (reply.ok) return reply.value ?? null;
  throw new RogoToolRefused(reply.code, reply.message);
}

const BLOCK_SECONDS = 1;
const RETRY_MS = 1000;
const DRAIN_MS = 3000;
const REPLY_TTL_MS = 60_000;

export function serveRogoTools(input: {
  readonly tools: IRogoTools;
  readonly client: Pick<Redis, 'set'>;
  readonly blocking: Pick<Redis, 'blpop' | 'disconnect'>;
  readonly logger: Pick<Logger, 'warn' | 'error'>;
}): () => Promise<void> {
  const { tools, client, blocking, logger } = input;
  const state = { stopped: false };
  const running = new Set<Promise<void>>();

  const answer = async (raw: string): Promise<void> => {
    try {
      const { id, startBy, ask } = envelopeSchema.parse(JSON.parse(raw));
      if (Date.now() > startBy) {
        logger.warn({ kind: ask.kind }, 'run_tools.call_expired');
        return;
      }
      const reply = await replyTo(tools, ask, logger);
      await client.set(replyKey(id), JSON.stringify(reply), 'PX', REPLY_TTL_MS);
    } catch (error) {
      logger.error({ err: error, bytes: raw.length }, 'run_tools.answer_failed');
    }
  };

  const serve = async (): Promise<void> => {
    while (!state.stopped) {
      try {
        const taken = await blocking.blpop(CALLS, BLOCK_SECONDS);
        if (taken === null) continue;
        const work = answer(taken[1]).finally(() => running.delete(work));
        running.add(work);
      } catch (error) {
        logger.warn({ err: error }, 'run_tools.read_failed');
        await sleep(RETRY_MS);
      }
    }
  };
  const serving = serve();

  return async () => {
    state.stopped = true;
    await serving;
    await Promise.race([Promise.all(running), sleep(DRAIN_MS, undefined, { ref: false })]);
    blocking.disconnect();
  };
}

async function replyTo(tools: IRogoTools, ask: Ask, logger: Pick<Logger, 'error'>): Promise<Reply> {
  try {
    return { ok: true, value: await answerOf(tools, ask) };
  } catch (error) {
    if (error instanceof RogoToolRefused) {
      return { ok: false, code: error.code, message: error.message };
    }
    logger.error({ err: error, kind: ask.kind }, 'run_tools.call_failed');
    return { ok: false, code: 'INTERNAL', message: 'The call failed inside Rogo.' };
  }
}

function answerOf(tools: IRogoTools, ask: Ask): Promise<unknown> {
  if (ask.kind === 'list') return tools.list(ask.run);
  return ask.kind === 'describe'
    ? tools.describe(ask.run, ask.tools)
    : tools.call(ask.run, ask.tool, ask.args);
}
