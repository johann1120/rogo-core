// The systems that may call the api, from the browser: `/api/systems`
// (_plans/initiatives-and-epics/detailed-design-stage4.md, 11 "The page"). The Systems page
// reads the list on the server; from here it adds one, edits one, and deactivates or
// reactivates one (an edit of `active`). A system is never deleted: the work items it filed keep
// its name.

import type { System, SystemCreateBody, SystemUpdateBody } from '@rogo/api-schemas';
import { z } from 'zod';

import { type BrowserApi, BrowserApiError, browserFetch } from '../../shared/lib/browserApi';

interface Envelope<T> {
  data: T;
}

export async function addSystem(api: BrowserApi, body: SystemCreateBody): Promise<System> {
  const envelope = await browserFetch<Envelope<System>>(api, '/api/systems', {
    method: 'POST',
    body: JSON.stringify(body),
  });
  return envelope.data;
}

// What is sent changes, the rest stays; `{ active: false }` deactivates it.
export async function changeSystem(
  api: BrowserApi,
  id: string,
  body: SystemUpdateBody,
): Promise<System> {
  const envelope = await browserFetch<Envelope<System>>(
    api,
    `/api/systems/${encodeURIComponent(id)}`,
    { method: 'PATCH', body: JSON.stringify(body) },
  );
  return envelope.data;
}

// ── What a refusal says about the form ──────────────────────────────────────

export type SystemField = 'name' | 'auth0ClientId' | 'customerId' | 'proposesForCustomerId';

export type SystemProblems = Partial<Record<SystemField, string>>;

const FIELDS: readonly SystemField[] = [
  'name',
  'auth0ClientId',
  'customerId',
  'proposesForCustomerId',
];

function fieldOf(value: unknown): SystemField | undefined {
  return FIELDS.find((field) => field === value);
}

// The route's own refusals carry `{ problems: [{ field, message }] }`; the body's validation
// carries zod's issues, `[{ path: [field], message }]`.
const problemsDetailsSchema = z.object({
  problems: z.array(z.object({ field: z.string(), message: z.string() })),
});
const issuesSchema = z.array(
  z.object({ path: z.array(z.union([z.string(), z.number()])), message: z.string() }),
);

/**
 * What a failed add or edit says about each field: the client id another system has, a
 * customer that is gone, a value the api refused. Null when the failure is not about the form.
 */
export function systemProblemsOf(error: unknown): SystemProblems | null {
  if (!(error instanceof BrowserApiError)) return null;
  if (error.code === 'CLIENT_ID_TAKEN') {
    return { auth0ClientId: 'Another system has this client id.' };
  }
  if (error.code !== 'VALIDATION_FAILED') return null;
  const pairs: [SystemField | undefined, string][] = [];
  const problems = problemsDetailsSchema.safeParse(error.details);
  if (problems.success) {
    pairs.push(
      ...problems.data.problems.map((p): [SystemField | undefined, string] => [
        fieldOf(p.field),
        p.message,
      ]),
    );
  }
  const issues = issuesSchema.safeParse(error.details);
  if (issues.success) {
    pairs.push(
      ...issues.data.map((i): [SystemField | undefined, string] => [fieldOf(i.path[0]), i.message]),
    );
  }
  const found: SystemProblems = {};
  for (const [field, message] of pairs) {
    // eslint-disable-next-line security/detect-object-injection -- a field from the closed list above
    if (field !== undefined && found[field] === undefined) found[field] = message;
  }
  return Object.keys(found).length === 0 ? null : found;
}
