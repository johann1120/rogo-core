// Settings, from the browser (_plans/settings-registry/settings-registry.md, 4.1, 4.2):
// `/api/settings`. The page reads the list at a scope on the server; from here it saves an
// override at that scope, resets it, and reads one setting's history when its list is opened. A
// refusal is a 422 `VALIDATION_FAILED` carrying `{ problems: [{ field, message }] }`, said under
// the setting's field.

import type {
  SettingChangeWire,
  SettingHistoryResponse,
  SettingScopeWire,
  SettingViewWire,
} from '@rogo/api-schemas';
import { errorMessage } from '@rogo/api-schemas/primitives';
import { z } from 'zod';

import { type BrowserApi, BrowserApiError, browserFetch } from '../../shared/lib/browserApi';

function settingPath(key: string): string {
  return `/api/settings/${encodeURIComponent(key)}`;
}

// A scope in a query string, as the api reads it (`settingScopeQuerySchema`): global takes no id.
export function settingScopeQuery(scope: SettingScopeWire): string {
  const query = new URLSearchParams({ level: scope.level });
  if (scope.id !== null) query.set('id', scope.id);
  return query.toString();
}

export async function saveSetting(
  api: BrowserApi,
  key: string,
  scope: SettingScopeWire,
  value: unknown,
): Promise<SettingViewWire> {
  const envelope = await browserFetch<{ data: SettingViewWire }>(api, settingPath(key), {
    method: 'PUT',
    body: JSON.stringify({ scope, value }),
  });
  return envelope.data;
}

// Removes the override at this scope; the api answers the setting with what it inherits now.
export async function resetSetting(
  api: BrowserApi,
  key: string,
  scope: SettingScopeWire,
): Promise<SettingViewWire> {
  const envelope = await browserFetch<{ data: SettingViewWire }>(
    api,
    `${settingPath(key)}?${settingScopeQuery(scope)}`,
    { method: 'DELETE' },
  );
  return envelope.data;
}

// Every set and reset of the setting, at every scope, newest first.
export async function settingHistory(
  api: BrowserApi,
  key: string,
  limit = 50,
): Promise<SettingChangeWire[]> {
  const envelope = await browserFetch<SettingHistoryResponse>(
    api,
    `${settingPath(key)}/history?limit=${String(limit)}`,
  );
  return envelope.data;
}

// The route's own refusals carry `{ problems: [{ field, message }] }`; the body's validation
// carries zod's issues, `[{ path, message }]`.
const problemsDetailsSchema = z.object({
  problems: z.array(z.object({ field: z.string(), message: z.string() })),
});
const issuesSchema = z.array(z.object({ message: z.string() }));

/** What a failed save or reset says, as one line for under the field. */
export function settingProblemOf(error: unknown): string {
  if (error instanceof BrowserApiError && error.code === 'VALIDATION_FAILED') {
    const problems = problemsDetailsSchema.safeParse(error.details);
    if (problems.success && problems.data.problems.length > 0)
      return problems.data.problems.map((p) => p.message).join(' ');
    const issues = issuesSchema.safeParse(error.details);
    if (issues.success && issues.data.length > 0)
      return issues.data.map((i) => i.message).join(' ');
  }
  return errorMessage(error, '') || 'The save did not go through.';
}
