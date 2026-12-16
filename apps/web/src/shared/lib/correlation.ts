// One `x-correlation-id` per user action, on every browser `fetch`
// (_plans/run-logging/run-logging-and-error-handling.md, 17.1).
//
// The api keeps whatever id a request carries (`correlationId.ts`) and writes it on every line
// the request causes, so an id the browser sends is how `pnpm logs corr <id>` follows one click
// from the browser to its api lines, and to the beacon the click's failure posted.
//
// What an "action" is, without touching every handler: the person's last gesture. A capture-phase
// listener on the document (`click`, `submit`, an Enter keydown) mints a new action id before any
// handler runs, so every request that gesture causes — the handler's fetch, the refetch its
// response triggers, the beacon its failure posts — carries the same id for ACTION_WINDOW_MS.
// Past the window (a poll, a timer, a socket-driven refetch long after the last click) a request
// carries the page's id, minted once per page load. `withAction(fn)` starts an action explicitly
// for code that is not under a gesture.
//
// On the server (an RSC importing a browser client by accident, a spec in node) there is no page
// and no person: each call gets a fresh id, never a module-level one shared across requests.

export const CORRELATION_HEADER = 'x-correlation-id';

// Long enough for a click's chain (request → response → follow-up refetch → failure beacon);
// short enough that a background poll a minute later is not attributed to that click.
export const ACTION_WINDOW_MS = 15_000;

let pageId: string | null = null;
let action: { id: string; at: number } | null = null;
let tracking = false;

export function newCorrelationId(): string {
  return `corr_${crypto.randomUUID()}`;
}

function inBrowser(): boolean {
  // TS's DOM lib types `window` as always present; the check has to be a runtime one.
  return 'window' in globalThis && 'document' in globalThis;
}

function pageCorrelationId(): string {
  pageId ??= newCorrelationId();
  return pageId;
}

// Starts a new action: every request from now until the next action (or the window's end)
// carries the id returned.
export function beginAction(now: number = Date.now()): string {
  action = { id: newCorrelationId(), at: now };
  return action.id;
}

// The id a request made now carries: the current action's, else the page's.
export function currentCorrelationId(now: number = Date.now()): string {
  if (!inBrowser()) return newCorrelationId();
  if (action !== null && now - action.at < ACTION_WINDOW_MS) return action.id;
  return pageCorrelationId();
}

// Runs `fn` as a new action: what it fetches shares one id.
export function withAction<T>(fn: () => T): T {
  beginAction();
  return fn();
}

function onGesture(event: Event): void {
  if (event instanceof KeyboardEvent && event.key !== 'Enter') return;
  beginAction();
}

// Installs the gesture listeners once. Called from module scope by `ClientHealthReporter` (before
// hydration, so the first click is seen) and by `correlatedFetch` as a fallback.
export function installActionTracking(): void {
  if (tracking || !inBrowser()) return;
  tracking = true;
  for (const type of ['click', 'submit', 'keydown'] as const) {
    document.addEventListener(type, onGesture, { capture: true, passive: true });
  }
}

// The request's headers with the action's id added, in the shape they came in (a record stays a
// record, so a caller's spec reading `init.headers.Authorization` still reads it). A caller's own
// `x-correlation-id` wins.
// eslint-disable-next-line sonarjs/function-return-type -- one HeadersInit back, in the shape it came in, on purpose
export function withCorrelationHeader(
  headers: HeadersInit | undefined,
  correlationId: string = currentCorrelationId(),
): HeadersInit {
  if (headers instanceof Headers) {
    const copy = new Headers(headers);
    if (!copy.has(CORRELATION_HEADER)) copy.set(CORRELATION_HEADER, correlationId);
    return copy;
  }
  if (Array.isArray(headers)) {
    const has = headers.some(([name]) => name.toLowerCase() === CORRELATION_HEADER);
    return has ? headers : [...headers, [CORRELATION_HEADER, correlationId]];
  }
  const record = headers ?? {};
  const has = Object.keys(record).some((name) => name.toLowerCase() === CORRELATION_HEADER);
  return has ? record : { ...record, [CORRELATION_HEADER]: correlationId };
}

// `fetch`, with the current action's correlation id. Every browser request goes through it.
export function correlatedFetch(
  input: RequestInfo | URL,
  init: RequestInit = {},
): Promise<Response> {
  installActionTracking();
  return fetch(input, { ...init, headers: withCorrelationHeader(init.headers) });
}

// For specs: a fresh page, no action, listeners forgotten.
export function resetCorrelationForTests(): void {
  pageId = null;
  action = null;
  tracking = false;
}
