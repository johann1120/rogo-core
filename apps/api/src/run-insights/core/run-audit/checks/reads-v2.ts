// What `run.numbers@2` reads off a RecordView (CR-17): each sealed session row normalised into
// the inputs the shared session rule takes (`models/core/domain/session-cost.ts`) — its recorded
// auth mode and cached count where the record holds them, its legacy route hints, its cost and
// tokens — and the attempt's own requests of that session, joined by its id. `@1`'s session reads
// (`sessionFacts`, `cachedTokensBySession` in `reads.ts`) are not used, so `@1` stays as sealed.
//
// Pure: it reads only the view. A value the record does not hold, or holds in a shape it cannot
// read, is null — unknown — never a 0 and never a throw.

import type { CostedRequest, CostedSession } from '../../../../models/core/domain/session-cost.js';
import type { AttemptView } from '../../run-analysis/checks/record-view.js';
import { childOf, decimalOf, numberOf, type Row, textOf } from './reads.js';

export interface SessionEvidence {
  id: string | null;
  // The model that answered, else the one asked for.
  model: string | null;
  // The link's harness when it ran on a subscription chain, else the session's.
  harness: string | null;
  // The subscription link's harness, null when the row names none.
  linkHarness: string | null;
  startedAt: string | null;
  endedAt: string | null;
  session: CostedSession;
  requests: CostedRequest[];
}

// A count the record holds as a whole number; anything else is unknown.
function countOf(row: Row | null, key: string): number | null {
  const value = numberOf(row, key);
  return value !== null && Number.isInteger(value) ? value : null;
}

function requestOf(row: Row): CostedRequest {
  return {
    costUsd: decimalOf(row, 'costUsd'),
    costSource: textOf(row, 'costSource'),
    tokensCachedInput: countOf(row, 'tokensCachedInput'),
  };
}

export function sessionEvidenceOf(row: Row, requests: readonly Row[]): SessionEvidence {
  const link = childOf(childOf(row, 'metadata'), 'subscription');
  const id = textOf(row, 'id');
  const linkHarness = textOf(link, 'harness');
  return {
    id,
    model: textOf(row, 'answeredModel') ?? textOf(row, 'model'),
    harness: linkHarness ?? textOf(row, 'harness'),
    linkHarness,
    startedAt: textOf(row, 'startedAt'),
    endedAt: textOf(row, 'endedAt'),
    session: {
      authMode: textOf(row, 'authMode'),
      hasSubscriptionLink: link !== null,
      provider: textOf(row, 'provider'),
      model: textOf(row, 'answeredModel') ?? textOf(row, 'model'),
      apiCostUsd: decimalOf(row, 'apiCostUsd'),
      tokensInput: countOf(row, 'tokensInput') ?? 0,
      tokensOutput: countOf(row, 'tokensOutput') ?? 0,
      tokensCachedInput: countOf(row, 'tokensCachedInput'),
    },
    // A request with no session id, or another session's, is no part of this one.
    requests:
      id === null
        ? []
        : requests.filter((r) => textOf(r, 'agentSessionId') === id).map((r) => requestOf(r)),
  };
}

// Every session the attempt filed, each with its own requests.
export function attemptSessionsOf(attempt: AttemptView): SessionEvidence[] {
  return attempt.sessions.map((row) => sessionEvidenceOf(row, attempt.modelRequests));
}
