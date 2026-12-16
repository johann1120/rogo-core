// Next's instrumentation hook (run-logging 17.3). `register()` runs once when
// the server starts, before it serves: on the Node runtime it turns the
// server's console into one JSON line per write with a `level`, so Alloy lifts
// the level and `pnpm logs errors` sees web server errors. `onRequestError` logs
// a request Next failed to render as `web.request.failed` with its path, route
// and digest (the digest is what the browser's error boundary shows and
// reports, so the two lines meet on it).

import type { Instrumentation } from 'next';

export async function register(): Promise<void> {
  if (process.env['NEXT_RUNTIME'] !== 'nodejs') return;
  const { installJsonConsole } = await import('./src/platform/lib/serverLog');
  installJsonConsole();
}

const CORRELATION_ID = /^[\w.:-]{1,128}$/;

export const onRequestError: Instrumentation.onRequestError = async (error, request, context) => {
  if (process.env['NEXT_RUNTIME'] !== 'nodejs') return;
  const { writeServerLog } = await import('./src/platform/lib/serverLog');
  const header = request.headers['x-correlation-id'];
  const correlationId = typeof header === 'string' && CORRELATION_ID.test(header) ? header : null;
  writeServerLog(
    'error',
    'web.request.failed',
    {
      method: request.method,
      path: request.path,
      routePath: context.routePath,
      routeType: context.routeType,
      routerKind: context.routerKind,
      ...(correlationId !== null && { correlationId }),
    },
    error,
  );
};
