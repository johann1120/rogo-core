// The Next server's output as one JSON line per write (run-logging 17.3), so Alloy's `stage.json`
// lifts `level` into a label and `pnpm logs errors` sees a web server error like an api one.
//
// Next (its own `⨯` render errors, its warnings) and our server code write through `console`;
// `installJsonConsole()` (called once from `instrumentation.ts`'s `register()`, Node runtime only)
// replaces the five console methods with writers of `{ level, time, service, msg, err? }`. The
// level names are pino's, as the api writes them (`logger.ts`'s `formatters.level`). Next's
// startup banner is printed before `register()` runs and stays plain text.

import { format } from 'node:util';

import { truncate } from '@rogo/api-schemas/primitives';

export type ServerLogLevel = 'debug' | 'info' | 'warn' | 'error';

export const WEB_SERVICE = 'rogo-web';

// A line is a log line, not a dump: a message past this is cut and marked.
const MAX_MSG_CHARS = 8000;
const MAX_STACK_CHARS = 4000;

interface SerializedError {
  readonly type: string;
  readonly message: string;
  readonly stack?: string;
  readonly digest?: string;
}

function serializeError(error: Error): SerializedError {
  const digest = (error as { digest?: unknown }).digest;
  return {
    type: error.name,
    message: error.message,
    ...(error.stack !== undefined && { stack: error.stack.slice(0, MAX_STACK_CHARS) }),
    ...(typeof digest === 'string' && { digest }),
  };
}

// One line for one console call. The first Error among the arguments goes under `err` (with its
// stack); the message is the other arguments as `console` would have printed them, or the
// error's `Name: message` when it came alone.
export function jsonLogLine(
  level: ServerLogLevel,
  args: readonly unknown[],
  now: number = Date.now(),
  fields: Record<string, unknown> = {},
): string {
  const error = args.find((arg): arg is Error => arg instanceof Error);
  const rest = args.filter((arg) => !(arg instanceof Error));
  const printed =
    rest.length > 0 || error === undefined ? format(...rest) : `${error.name}: ${error.message}`;
  const line = {
    ...fields,
    level,
    time: now,
    service: WEB_SERVICE,
    msg: truncate(printed, MAX_MSG_CHARS, { noting: true }),
    ...(error !== undefined && { err: serializeError(error) }),
  };
  return `${JSON.stringify(line)}\n`;
}

const METHODS: readonly (readonly ['debug' | 'log' | 'info' | 'warn' | 'error', ServerLogLevel])[] =
  [
    ['debug', 'debug'],
    ['log', 'info'],
    ['info', 'info'],
    ['warn', 'warn'],
    ['error', 'error'],
  ];

let installed = false;

// Replaces the console's writers with JSON-line writers on stdout (debug, info) and stderr (warn,
// error), as the container's log driver reads both. Once per process.
export function installJsonConsole(): void {
  if (installed) return;
  installed = true;
  for (const [method, level] of METHODS) {
    const stream = level === 'warn' || level === 'error' ? process.stderr : process.stdout;
    // eslint-disable-next-line security/detect-object-injection -- `method` is a closed literal union
    console[method] = (...args: unknown[]): void => {
      stream.write(jsonLogLine(level, args));
    };
  }
}

// One server line written directly, with fields: what `instrumentation.ts`'s `onRequestError`
// writes for a request Next failed to render.
export function writeServerLog(
  level: ServerLogLevel,
  msg: string,
  fields: Record<string, unknown>,
  error?: unknown,
): void {
  const stream = level === 'warn' || level === 'error' ? process.stderr : process.stdout;
  stream.write(
    jsonLogLine(level, error instanceof Error ? [msg, error] : [msg], Date.now(), fields),
  );
}
