// The asks of a change request (_plans/mvp-rework/05-asking-the-person.md, "API"): read one, list
// them, and post the person's answers.

import type { PersonAskAnswerItem, PersonAskView } from '@rogo/api-schemas';

import { type BrowserApi, browserFetch } from '@/shared/lib/browserApi';

export function listPersonAsks(api: BrowserApi, crId: string): Promise<PersonAskView[]> {
  return browserFetch<{ data: PersonAskView[] }>(
    api,
    `/api/change-requests/${encodeURIComponent(crId)}/asks`,
  ).then((body) => body.data);
}

export function sendPersonAskAnswers(
  api: BrowserApi,
  crId: string,
  askId: string,
  answers: readonly PersonAskAnswerItem[],
): Promise<{ delivered: boolean }> {
  return browserFetch<{ data: { delivered: boolean } }>(
    api,
    `/api/change-requests/${encodeURIComponent(crId)}/asks/${encodeURIComponent(askId)}/answers`,
    { method: 'POST', body: JSON.stringify({ answers }) },
  ).then((body) => body.data);
}
