// The browser's next-actions client (_plans/next-actions.md 2.1): a subject's offers, and one act
// on an offer, through the one route (`/api/next-actions`), as the signed-in person. A refusal is
// an answer (`status: 'refused'` with the current offers), never a thrown error.

import {
  type ActionOffer,
  type ActRequest,
  type ActResult,
  type CommandOffer,
  type NextActionsView,
  nextActionsViewSchema,
  type SubjectRef,
} from '@rogo/api-schemas';

import { type BrowserApi, browserFetch } from './browserApi';

// An answer that does not read as offers is none: the page shows no offer rather than a guess.
export async function fetchOffers(api: BrowserApi, ref: SubjectRef): Promise<NextActionsView> {
  const query = new URLSearchParams({ type: ref.type, id: ref.id });
  const res = await browserFetch<{ data?: unknown } | undefined>(api, `/api/next-actions?${query}`);
  const parsed = nextActionsViewSchema.safeParse(res?.data);
  return parsed.success ? parsed.data : { subject: null, offers: [] };
}

export async function actOn(
  api: BrowserApi,
  offer: CommandOffer,
  args?: Record<string, unknown>,
  reason?: string,
): Promise<ActResult> {
  const body: ActRequest = {
    subject: offer.subject,
    kind: offer.kind,
    ...(args === undefined ? {} : { args }),
    ...(reason === undefined ? {} : { reason }),
  };
  const res = await browserFetch<{ data: ActResult }>(api, '/api/next-actions/act', {
    method: 'POST',
    body: JSON.stringify(body),
  });
  return res.data;
}

// The primary offer of a list: the first that keeps work; null when none does.
export function primaryOf(offers: readonly ActionOffer[]): ActionOffer | null {
  return offers.find((offer) => offer.primary) ?? null;
}
