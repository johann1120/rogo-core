// Run retrospectives from the browser (_plans/cr-retro/run-retrospective-service.md, Phase 7): a
// CR's page of them, running a type, a follow-up question, deciding on a finding, and the
// session source a person's follow-up streams from (`run-analysis:<conversationId>`).

import type {
  FindingDecidedWire,
  RetrospectiveFollowUpRefWire,
  RunRetrospectivesPageWire,
  RunRetrospectiveWire,
  SessionEvent,
} from '@rogo/api-schemas';

import { type BrowserApi, browserFetch } from '../../shared/lib/browserApi';

interface Envelope<T> {
  data: T;
}

const q = encodeURIComponent;
const crPath = (crId: string): string => `/api/change-requests/${q(crId)}/run-retrospectives`;

export async function fetchRunRetrospectives(
  api: BrowserApi,
  crId: string,
): Promise<RunRetrospectivesPageWire> {
  const envelope = await browserFetch<Envelope<RunRetrospectivesPageWire>>(api, crPath(crId));
  return envelope.data;
}

// A type, by hand (with an optional note) or picked from the offer on a failed or cancelled CR.
export async function runRetrospective(
  api: BrowserApi,
  crId: string,
  input: { typeId: string; note?: string; offered?: boolean },
): Promise<RunRetrospectiveWire> {
  const note = input.note?.trim() ?? '';
  const envelope = await browserFetch<Envelope<RunRetrospectiveWire>>(api, crPath(crId), {
    method: 'POST',
    body: JSON.stringify({
      typeId: input.typeId,
      ...(note !== '' && { note }),
      ...(input.offered === true && { offered: true }),
    }),
  });
  return envelope.data;
}

export async function askFollowUp(
  api: BrowserApi,
  crId: string,
  retroId: string,
  question: string,
): Promise<RetrospectiveFollowUpRefWire> {
  const envelope = await browserFetch<Envelope<RetrospectiveFollowUpRefWire>>(
    api,
    `${crPath(crId)}/${q(retroId)}/follow-ups`,
    { method: 'POST', body: JSON.stringify({ question: question.trim() }) },
  );
  return envelope.data;
}

export async function decideFinding(
  api: BrowserApi,
  findingId: string,
  decision: 'accepted' | 'not_now' | 'fixed',
  note?: string,
  // Where it was fixed (a commit or a CR): with `fixed`, and only with it.
  fixedIn?: string,
): Promise<FindingDecidedWire> {
  const trimmed = note?.trim() ?? '';
  const where = fixedIn?.trim() ?? '';
  const envelope = await browserFetch<Envelope<FindingDecidedWire>>(
    api,
    `/api/run-findings/${q(findingId)}/decision`,
    {
      method: 'POST',
      body: JSON.stringify({
        decision,
        ...(trimmed !== '' && { note: trimmed }),
        ...(where !== '' && { fixedIn: where }),
      }),
    },
  );
  return envelope.data;
}

// "File it": an accept whose filing did not finish.
export async function fileFinding(api: BrowserApi, findingId: string): Promise<FindingDecidedWire> {
  const envelope = await browserFetch<Envelope<FindingDecidedWire>>(
    api,
    `/api/run-findings/${q(findingId)}/decision/file`,
    { method: 'POST' },
  );
  return envelope.data;
}

// A conversation about runs, as `useSession` follows it: its key is the room the api relays the
// session to, and its transcript is read through the analysis route.
export interface ConversationSource {
  readonly key: string;
  readonly loadEvents: (opts: { limit: number }) => Promise<{ events: readonly SessionEvent[] }>;
}

export function runConversationSource(api: BrowserApi, conversationId: string): ConversationSource {
  return {
    key: `run-analysis:${conversationId}`,
    loadEvents: async (opts) => {
      const envelope = await browserFetch<Envelope<{ events: SessionEvent[] }>>(
        api,
        `/api/runs/conversations/${q(conversationId)}/session/events?limit=${String(opts.limit)}`,
      );
      return { events: envelope.data.events };
    },
  };
}
