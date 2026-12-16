// The thrown-value reader shared by the api, the web and the editor bridge
// (_plans/one-citation-reader-and-shared-helpers.md, Phase 2). Not the cause-chain reader: that is
// `describeFailure`, whose semantics differ. Zod-free (eslint.config.js).

// `String(value)`, or the `[object …]` tag when `String` throws (a null-prototype object, a
// `toString` that throws): reading an error never throws.
function stringOf(value: unknown): string {
  try {
    return String(value);
  } catch {
    return Object.prototype.toString.call(value);
  }
}

/**
 * The message of a thrown value: `e.message` when `e` is an `Error` (any subclass), otherwise
 * `fallback`, which defaults to `String(e)` (so `'boom'` for a thrown string, `'undefined'` for a
 * thrown `undefined`). An Error's message is used as it is, even when empty; its cause is not
 * read. The default is only computed for a non-Error, and never throws.
 */
export function errorMessage(e: unknown, fallback?: string): string {
  if (e instanceof Error) return e.message;
  return fallback ?? stringOf(e);
}

// JSON-RPC failures have their useful reason in `data`, separate from the generic message.
// The full text serves provider classifiers; the details-only form is a readable display message.
function rpcDataText(data: unknown): string {
  if (typeof data === 'string') return data;
  if (typeof data !== 'object' || data === null) return '';
  try {
    return JSON.stringify(data);
  } catch {
    return stringOf(data);
  }
}

export function rpcErrorText(error: unknown, options: { detailsOnly?: boolean } = {}): string {
  const rpc: { message?: unknown; data?: unknown } =
    typeof error === 'object' && error !== null ? error : {};
  const message = typeof rpc.message === 'string' ? rpc.message : errorMessage(error);
  const data = rpc.data;
  const details =
    typeof data === 'object' &&
    data !== null &&
    'details' in data &&
    typeof data.details === 'string'
      ? data.details
      : '';
  const extra = options.detailsOnly === true ? details : rpcDataText(data);
  return extra === '' ? message : `${message}: ${extra}`;
}
