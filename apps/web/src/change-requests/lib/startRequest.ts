// A Start as the api built its href, and the same Start repeated as Start anyway
// (_plans/functional-areas/functional-area-hierarchy.md, Phase 5, 5.3): with the Dispatcher
// switched off, a start that overlaps started work is refused `OVERLAP_WARNING` once, and the
// person may go on. The work-items route takes `anyway` in its query, beside the customer; the
// change request route (a draft with no work item) takes it in its body. Pure.

/** Options a `post` takes: `anyway` acknowledges what the api warned of (a Start only). */
export interface PostOptions {
  readonly anyway?: boolean | undefined;
}

/** The path and body to post for `href`; `anyway` on a start says Start anyway. */
export function startRequest(
  href: string,
  options: PostOptions = {},
): { readonly path: string; readonly body: Record<string, boolean> } {
  if (options.anyway !== true) return { path: href, body: {} };
  const at = href.indexOf('?');
  const path = at === -1 ? href : href.slice(0, at);
  if (!path.endsWith('/start')) return { path: href, body: {} };
  if (path.startsWith('/api/work-items/')) {
    const query = new URLSearchParams(at === -1 ? '' : href.slice(at + 1));
    query.set('anyway', 'true');
    return { path: `${path}?${query.toString()}`, body: {} };
  }
  return { path: href, body: { anyway: true } };
}
