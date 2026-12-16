// One ioredis client's connection state on the log (run-logging 15.1), the same for every client
// the api and the worker open. A Redis outage makes each client emit `error` and `reconnecting` on
// every retry; logged per event that is a storm of ~17 clients × one line per retry. So a line is
// written on a state change only ("Repeats" in the logging contract):
//
//   redis.error         warn  the first error since the client was last ready, with `err`
//   redis.reconnecting  warn  the first reconnect attempt since the client was last ready
//   redis.ready         info  the client is ready — at boot, and after an outage with how long it
//                             was down and how many errors and reconnects it saw meanwhile
//
// Every line names the client (`client`), so a reader can tell which connection is down.

import type { Redis } from 'ioredis';
import type { Logger } from 'pino';

import { getLogger } from '../../../../logger.js';

type RedisEvents = Pick<Redis, 'on'>;

export function attachRedisLogging<C extends RedisEvents>(
  client: C,
  name: string,
  log: Pick<Logger, 'info' | 'warn'> = getLogger(),
): C {
  let ready = false;
  let downSince: number | null = null;
  let errors = 0;
  let reconnects = 0;

  const down = (): void => {
    downSince ??= Date.now();
    ready = false;
  };

  client.on('ready', () => {
    if (ready) return;
    ready = true;
    log.info(
      {
        client: name,
        ...(downSince !== null && { downMs: Date.now() - downSince, errors, reconnects }),
      },
      'redis.ready',
    );
    downSince = null;
    errors = 0;
    reconnects = 0;
  });

  client.on('error', (error: unknown) => {
    errors += 1;
    down();
    if (errors === 1) log.warn({ client: name, err: error }, 'redis.error');
  });

  client.on('reconnecting', (delayMs: unknown) => {
    reconnects += 1;
    down();
    if (reconnects === 1) {
      log.warn(
        { client: name, ...(typeof delayMs === 'number' && { delayMs }) },
        'redis.reconnecting',
      );
    }
  });

  return client;
}
