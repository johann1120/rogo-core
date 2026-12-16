// A spec's recording logger that sees what the api logger's mixin writes (`logger.ts`): the
// current frame's ids (`currentRunIds()`), with the call's own fields over them — the same
// precedence the mixin gives a line (run-logging 3.2: a run's ids come from its frame).

import type { Logger } from 'pino';

import { currentRunIds } from '../../src/run-context.js';

type Sink = (fields: Record<string, unknown>, msg: string) => void;

export function framed(sink: Sink): Sink {
  return (fields, msg) => {
    // `requestId` is the frame's bookkeeping, not an id a line is read by.
    const ids: Record<string, unknown> = { ...currentRunIds() };
    delete ids['requestId'];
    sink({ ...ids, ...fields }, msg);
  };
}

// `{ debug, info, warn, error }`, each recording through `framed`.
export function framedLogger(sinks: { debug: Sink; info: Sink; warn: Sink; error: Sink }): Logger {
  return {
    debug: framed(sinks.debug),
    info: framed(sinks.info),
    warn: framed(sinks.warn),
    error: framed(sinks.error),
  } as unknown as Logger;
}
