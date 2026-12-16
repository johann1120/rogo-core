// Each hook attempt is logged (_plans/run-logging/run-logging-and-error-handling.md, 12.2): a 2xx
// at debug, a refusal at warn with its status and the bot's answer bounded and scrubbed as
// `evidence`, a network error at warn with `err` — in the frame of the change request the event is
// about. The sender reads a refusal's body up to its bound and never a 2xx's.

import pino from 'pino';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { currentRunIds } from '../../../src/run-context.js';
import { BotHookDispatcher } from '../../../src/run-insights/core/bot-hooks/Dispatcher.js';
import type { DueDelivery } from '../../../src/run-insights/core/bot-hooks/domain.js';
import { InMemoryBotHookStore } from '../../../src/run-insights/core/bot-hooks/ports/__fakes__/InMemoryBotHookStore.js';
import type { HookAnswer } from '../../../src/run-insights/core/bot-hooks/ports/HookSender.port.js';
import { SecretBox } from '../../../src/run-insights/core/bot-hooks/secrets.js';
import { HttpHookSender } from '../../../src/run-insights/infrastructure/events/bot-hooks/HttpHookSender.js';
import { FAILURE_EVIDENCE_MAX_CHARS } from '../../../src/shared/core/domain/failure-evidence.js';
import { closeLoopbackServers, onLoopback } from '../../_helpers/loopback.js';

const CR = '00000000-0000-4000-8000-0000000000c7';
// A credential's shape, not a credential.
const TOKEN_SHAPED = `ghs_${'A'.repeat(36)}`;

// A loopback server answering every POST with `status` and `body`.
function serving(status: number, body: string): string {
  const server = onLoopback((_req, res) => {
    res.writeHead(status, { 'content-type': 'text/plain' });
    res.end(body);
  });
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('no address');
  return `http://127.0.0.1:${String(address.port)}/hook`;
}

function request(url: string) {
  return { url, headers: {}, body: '{}', timeoutMs: 5000 };
}

describe('bot hook attempts are logged', () => {
  const logged: Record<string, unknown>[] = [];
  const logger = pino(
    { level: 'debug' },
    {
      write: (line: string) => {
        logged.push(JSON.parse(line) as Record<string, unknown>);
      },
    },
  );
  const secrets = new SecretBox('a key of the right length');
  let answer: () => Promise<HookAnswer>;
  let framed: string | undefined;
  let dispatcher: BotHookDispatcher;

  function aDelivery(): DueDelivery {
    const at = new Date('2026-10-05T12:00:00.000Z');
    return {
      id: 'delivery-1',
      subscriptionId: 'sub-1',
      eventId: 'event-1',
      redelivery: 0,
      type: 'cr.run_record.sealed',
      body: {
        id: 'event-1',
        type: 'cr.run_record.sealed',
        occurredAt: at.toISOString(),
        changeRequestId: CR,
        customerId: null,
        changeRequest: null,
        data: {},
        links: {},
      },
      attempts: 0,
      nextAt: at,
      deliveredAt: null,
      givenUpAt: null,
      lastAttemptAt: null,
      lastStatus: null,
      lastError: null,
      createdAt: at,
      url: 'https://bot.example/hooks/rogo',
      secretSealed: secrets.seal('the secret'),
      subscriptionActive: true,
    };
  }

  beforeEach(() => {
    logged.length = 0;
    framed = undefined;
    dispatcher = new BotHookDispatcher({
      store: new InMemoryBotHookStore(() => new Date()),
      secrets,
      logger,
      sender: {
        send: () => {
          framed = currentRunIds().changeRequestId;
          return answer();
        },
      },
    });
  });

  it('a refusal: warn with its status and the bot’s answer, bounded and scrubbed', async () => {
    const body = `token ${TOKEN_SHAPED} ${'x'.repeat(10_000)} the end`;
    answer = () => Promise.resolve({ status: 502, body });
    const outcome = await dispatcher.attempt(aDelivery());

    expect(outcome).toMatchObject({ lastStatus: 502, lastError: 'HTTP 502', deliveredAt: null });
    const line = logged.find((l) => l['msg'] === 'bot_hooks.attempt.failed');
    expect(line).toMatchObject({
      level: 40,
      status: 502,
      deliveryId: 'delivery-1',
      subscriptionId: 'sub-1',
      type: 'cr.run_record.sealed',
      attempts: 1,
    });
    expect(typeof line?.['ms']).toBe('number');
    const evidence = String(line?.['evidence']);
    expect(evidence.length).toBeLessThanOrEqual(FAILURE_EVIDENCE_MAX_CHARS);
    expect(evidence).toContain('characters cut');
    expect(evidence).toContain('the end');
    expect(evidence).not.toContain(TOKEN_SHAPED);
    // In the frame of the change request the event is about.
    expect(framed).toBe(CR);
  });

  it('a network error: warn with err; a 2xx: debug', async () => {
    answer = () => Promise.reject(new Error('ECONNREFUSED'));
    await dispatcher.attempt(aDelivery());
    const failed = logged.find((l) => l['msg'] === 'bot_hooks.attempt.failed');
    expect(failed).toMatchObject({ level: 40, status: null, err: { message: 'ECONNREFUSED' } });
    expect(failed).not.toHaveProperty('evidence');

    logged.length = 0;
    answer = () => Promise.resolve({ status: 204 });
    await dispatcher.attempt(aDelivery());
    expect(logged.map((l) => [l['msg'], l['level']])).toEqual([['bot_hooks.attempt', 20]]);
    expect(logged[0]).toMatchObject({ status: 204, deliveryId: 'delivery-1', attempts: 1 });
  });

  describe('HttpHookSender', () => {
    afterEach(() => {
      closeLoopbackServers();
    });

    it('reads a refusal’s body up to its bound', async () => {
      const url = serving(500, `boom ${'y'.repeat(20_000)}`);
      const answered = await new HttpHookSender().send(request(url));
      expect(answered.status).toBe(500);
      expect(answered.body?.startsWith('boom ')).toBe(true);
      expect(answered.body?.length).toBeLessThanOrEqual(8 * 1024);
    });

    it('never reads a 2xx answer’s body', async () => {
      const url = serving(200, 'fine');
      expect(await new HttpHookSender().send(request(url))).toEqual({ status: 200 });
    });
  });
});
