'use client';

// The change request's known facts (verified-review-cycle 10, `_docs/features/known-facts.md`):
// the facts its refuted claims proposed — a document's own words that showed a claim wrong — for
// a person to accept or decline, and the accepted facts its runs found contradicted by their own
// source, for a person to retire or keep. Read from `GET /api/known-facts?changeRequestId=<id>`;
// decided through `POST /api/known-facts/:id/decision` and `/retirement`.

import {
  type KnownFactDecisionBody,
  type KnownFactRetirementBody,
  type KnownFactWire,
  knownFactResponseSchema,
  knownFactsResponseSchema,
} from '@rogo/api-schemas';

import { correlatedFetch } from '@/shared/lib/correlation';

export interface KnownFactsApi {
  readonly apiUrl: string;
  readonly accessToken: string;
}

async function failure(res: Response, what: string): Promise<Error> {
  const body = await res.text();
  return new Error(`${what} failed (${String(res.status)}): ${body}`);
}

export async function fetchCrKnownFacts(
  api: KnownFactsApi,
  changeRequestId: string,
  signal?: AbortSignal,
): Promise<KnownFactWire[]> {
  const res = await correlatedFetch(
    `${api.apiUrl}/api/known-facts?changeRequestId=${encodeURIComponent(changeRequestId)}`,
    {
      headers: { authorization: `Bearer ${api.accessToken}` },
      credentials: 'include',
      ...(signal === undefined ? {} : { signal }),
    },
  );
  if (!res.ok) throw await failure(res, 'known facts');
  return knownFactsResponseSchema.parse(await res.json()).data;
}

async function postFact(
  api: KnownFactsApi,
  path: string,
  body: KnownFactDecisionBody | KnownFactRetirementBody,
  what: string,
): Promise<KnownFactWire> {
  const res = await correlatedFetch(`${api.apiUrl}/api/known-facts/${path}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${api.accessToken}`, 'content-type': 'application/json' },
    credentials: 'include',
    body: JSON.stringify(body),
  });
  if (!res.ok) throw await failure(res, what);
  return knownFactResponseSchema.parse(await res.json()).data;
}

/** The person accepts or declines a proposed fact. */
export function decideKnownFact(
  api: KnownFactsApi,
  factId: string,
  body: KnownFactDecisionBody,
): Promise<KnownFactWire> {
  return postFact(api, `${encodeURIComponent(factId)}/decision`, body, 'deciding the fact');
}

/** The person retires a flagged fact, or keeps it. */
export function decideKnownFactRetirement(
  api: KnownFactsApi,
  factId: string,
  body: KnownFactRetirementBody,
): Promise<KnownFactWire> {
  return postFact(api, `${encodeURIComponent(factId)}/retirement`, body, 'retiring the fact');
}
