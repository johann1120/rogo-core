// The Ask boundary resolves this once per hosted session. It is trusted server context, never
// a model tool argument. Other conversation purposes have no Ask access value.
export type AskAccess = 'full' | 'confined' | 'site';

export function askSiteOf(ref: unknown): string | null {
  if (ref === null || typeof ref !== 'object') return null;
  const siteId = (ref as { siteId?: unknown }).siteId;
  return typeof siteId === 'string' && siteId !== '' ? siteId : null;
}

export function hasFullAskAccess(caller: {
  readonly kind: string;
  readonly way?: string;
  readonly access?: AskAccess;
}): boolean {
  return (
    caller.kind === 'person_via_model' && caller.way === 'conversation' && caller.access === 'full'
  );
}
