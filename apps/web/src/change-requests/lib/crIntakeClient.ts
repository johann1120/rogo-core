// Change request intake from the browser: the routes under `/api/cr-intake`
// (_plans/initiatives-and-epics/detailed-design-stage2.md, chunks 4e and 4f).
// Every call carries `customerId`, a filter as in stage 1. Each takes the api
// from `useBrowserApi()`.

import type {
  ApprovedChangeRequest,
  BaseMovementView,
  IntakeAnswerView,
  IntakeCommentView,
  IntakeDetail,
  IntakeQuestionView,
  IntakeView,
  ProposalVersionView,
} from '@rogo/api-schemas';

import { type BrowserApi, BrowserApiError, browserFetch } from '../../shared/lib/browserApi';

interface Envelope<T> {
  data: T;
}

async function dataOf<T>(pending: Promise<Envelope<T>>): Promise<T> {
  const envelope = await pending;
  return envelope.data;
}

const q = (value: string): string => encodeURIComponent(value);

function post(body: unknown): RequestInit {
  return { method: 'POST', body: JSON.stringify(body) };
}

// With `rework`, an intake that reworks an Epic's plan for its reason (stage 4, 9b).
export function startIntake(
  api: BrowserApi,
  customerId: string,
  workItemId: string,
  rework?: { readonly reason: string },
): Promise<IntakeView> {
  return dataOf(
    browserFetch<Envelope<IntakeView>>(
      api,
      '/api/cr-intake/intakes',
      post({
        customerId,
        workItemId,
        ...(rework !== undefined && { purpose: 'rework', reason: rework.reason }),
      }),
    ),
  );
}

export function fetchIntakes(
  api: BrowserApi,
  customerId: string,
  workItemId: string,
): Promise<IntakeView[]> {
  return dataOf(
    browserFetch<Envelope<IntakeView[]>>(
      api,
      `/api/cr-intake/intakes?customerId=${q(customerId)}&workItemId=${q(workItemId)}`,
    ),
  );
}

// An open intake as the work items list reads it: enough to say which work
// item it is on and whether it waits for the person.
export type OpenIntakeView = Pick<
  IntakeView,
  'id' | 'workItemId' | 'number' | 'status' | 'verdict'
>;

// Every open intake of the customer, in one read, in the order they started.
export function fetchOpenIntakes(api: BrowserApi, customerId: string): Promise<OpenIntakeView[]> {
  return dataOf(
    browserFetch<Envelope<OpenIntakeView[]>>(
      api,
      `/api/cr-intake/intakes/open?customerId=${q(customerId)}`,
    ),
  );
}

export function fetchIntake(
  api: BrowserApi,
  customerId: string,
  id: string,
): Promise<IntakeDetail> {
  return dataOf(
    browserFetch<Envelope<IntakeDetail>>(
      api,
      `/api/cr-intake/intakes/${q(id)}?customerId=${q(customerId)}`,
    ),
  );
}

export function fetchProposalVersion(
  api: BrowserApi,
  customerId: string,
  id: string,
  version: number,
): Promise<ProposalVersionView> {
  return dataOf(
    browserFetch<Envelope<ProposalVersionView>>(
      api,
      `/api/cr-intake/intakes/${q(id)}/proposals/${String(version)}?customerId=${q(customerId)}`,
    ),
  );
}

export function fetchBehind(
  api: BrowserApi,
  customerId: string,
  id: string,
): Promise<BaseMovementView[]> {
  return dataOf(
    browserFetch<Envelope<BaseMovementView[]>>(
      api,
      `/api/cr-intake/intakes/${q(id)}/behind?customerId=${q(customerId)}`,
    ),
  );
}

// One answer as the screen sends it.
export interface AnswerItem {
  questionId: string;
  optionId?: string;
  text?: string;
  useRecommendation?: true;
}

export async function sendAnswers(
  api: BrowserApi,
  customerId: string,
  id: string,
  answers: readonly AnswerItem[],
): Promise<void> {
  await browserFetch<unknown>(
    api,
    `/api/cr-intake/intakes/${q(id)}/answers`,
    post({ customerId, answers }),
  );
}

export function changeAnswer(
  api: BrowserApi,
  customerId: string,
  id: string,
  questionId: string,
  answer: IntakeAnswerView,
): Promise<IntakeQuestionView | null> {
  return dataOf(
    browserFetch<Envelope<IntakeQuestionView | null>>(
      api,
      `/api/cr-intake/intakes/${q(id)}/answers/${q(questionId)}`,
      { method: 'PUT', body: JSON.stringify({ customerId, answer }) },
    ),
  );
}

export function addComment(
  api: BrowserApi,
  customerId: string,
  id: string,
  anchor: string,
  text: string,
): Promise<IntakeCommentView | null> {
  return dataOf(
    browserFetch<Envelope<IntakeCommentView | null>>(
      api,
      `/api/cr-intake/intakes/${q(id)}/comments`,
      post({ customerId, anchor, text }),
    ),
  );
}

async function act(api: BrowserApi, customerId: string, id: string, action: string, body = {}) {
  await browserFetch<unknown>(
    api,
    `/api/cr-intake/intakes/${q(id)}/${action}`,
    post({ customerId, ...body }),
  );
}

export function sendMessage(api: BrowserApi, customerId: string, id: string, text: string) {
  return act(api, customerId, id, 'messages', { text });
}

export function skipQuestions(api: BrowserApi, customerId: string, id: string, text: string) {
  return act(api, customerId, id, 'skip', { text });
}

export function resumeIntake(api: BrowserApi, customerId: string, id: string) {
  return act(api, customerId, id, 'resume');
}

// "Run the analyst again" (_plans/intake-reruns-and-ask-about-intake.md, 2.4).
export function rerunIntake(api: BrowserApi, customerId: string, id: string) {
  return act(api, customerId, id, 'rerun');
}

// The person decides the shape (_plans/intake-reruns-and-ask-about-intake.md, 3.4): "Keep as one
// change request". The analyst runs again, held to it.
export function decideIntakeShape(
  api: BrowserApi,
  customerId: string,
  id: string,
  shape: 'one' | 'epic',
) {
  return act(api, customerId, id, 'shape', { shape });
}

export function cancelIntake(api: BrowserApi, customerId: string, id: string) {
  return act(api, customerId, id, 'cancel');
}

export function closeIntake(api: BrowserApi, customerId: string, id: string): Promise<IntakeView> {
  return dataOf(
    browserFetch<Envelope<IntakeView>>(
      api,
      `/api/cr-intake/intakes/${q(id)}/close`,
      post({ customerId }),
    ),
  );
}

export function continueAsEpic(
  api: BrowserApi,
  customerId: string,
  id: string,
): Promise<IntakeView> {
  return dataOf(
    browserFetch<Envelope<IntakeView>>(
      api,
      `/api/cr-intake/intakes/${q(id)}/continue-as-epic`,
      post({ customerId }),
    ),
  );
}

export function approveIntake(
  api: BrowserApi,
  customerId: string,
  id: string,
  version: number,
  titles?: Record<string, string>,
): Promise<ApprovedChangeRequest[]> {
  return dataOf(
    browserFetch<Envelope<ApprovedChangeRequest[]>>(
      api,
      `/api/cr-intake/intakes/${q(id)}/approve`,
      post({ customerId, version, ...(titles !== undefined && { titles }) }),
    ),
  );
}

export function fetchIntakeOfChangeRequest(
  api: BrowserApi,
  changeRequestId: string,
): Promise<IntakeView | null> {
  return dataOf(
    browserFetch<Envelope<IntakeView | null>>(
      api,
      `/api/cr-intake/by-change-request/${q(changeRequestId)}`,
    ),
  );
}

// The refusal's code, when the api refused: 'STALE', 'APPROVING', 'WORK_ITEM_CHANGED'…
export function refusalOf(
  error: unknown,
): { code: string; message: string; details?: unknown } | null {
  if (!(error instanceof BrowserApiError)) return null;
  return { code: error.code, message: error.message, details: error.details };
}
