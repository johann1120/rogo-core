// An error's message in the web, as each named copy words one fixed set of thrown values today
// (Phase 0, step 0.1 of _plans/one-citation-reader-and-shared-helpers.md; how a row works and how it
// changes later: ./baseline.ts). Phase 6.1 moved them onto `@rogo/api-schemas/primitives`
// `errorMessage(e, fallback)`: a deleted copy's row calls it with that site's fallback (`shared`), or,
// where the copy read an empty message as none, as its callers now write it,
// `errorMessage(e, '') || fallback` (`sharedNonEmpty`). A copy that frames the message (a prefix, a
// tone, a refusal reader, a thrown string kept as a reason) stays, built on `errorMessage`, and is
// still cut out of its file.
//
// The thrown values: an Error, an empty-message Error, a TypeError, non-ASCII and CRLF messages, a
// string, an empty string, null, undefined, a number, a plain object with a `message`, and the
// api's refusals as `BrowserApiError`s — a 409, a 404, validation problems and issues, a stale
// write, an order cycle, an intake's refusals. A copy that reads a refusal's details answers those
// by its own rules; the rest read them as any Error.
//
// Not rows here: the inline `e instanceof Error ? e.message : …` expressions that were inside
// handlers, hooks and render code (56 lines in apps/web matched `instanceof Error \? \w+\.message :`
// before Phase 6.1, these rows' own among them; all are `errorMessage` now, and that `rg` sweep is the
// phase's check), and the refusal readers that return a code or details rather than words
// (`chainRefusalOf`, `problemsOf`, `refusalOf`, `startRefusalOf`, `capabilityProblem`, …).

import { errorMessage } from '@rogo/api-schemas/primitives';
import { describe, expect, it } from 'vitest';

import { reworkRefusalOf } from '../../../src/change-requests/features/cr-intake/useReworkPlan';
import { refusalOf } from '../../../src/change-requests/lib/crIntakeClient';
import { failureWords as providersFailureWords } from '../../../src/models/lib/providersClient';
import { settingProblemOf } from '../../../src/platform/lib/settingsClient';
import { BrowserApiError } from '../../../src/shared/lib/browserApi';
import { chainRefusalOf, staleCurrentOf } from '../../../src/work-tracking/lib/workItemsClient';
import { baseline, type Cases, cut, type Site, site } from './baseline';

const THROWN: Cases<unknown> = {
  error: new Error('The api refused it.'),
  // eslint-disable-next-line unicorn/error-message -- an Error with no message is the case
  emptyMessage: new Error(''),
  typeError: new TypeError('x is not a function'),
  nonAscii: new Error('Риски — ü 日本'),
  crlf: new Error('line one\r\nline two\n'),
  string: 'a thrown string',
  emptyString: '',
  null: null,
  undefined: undefined,
  number: 42,
  objectWithMessage: { message: 'not an Error' },
  conflict409: new BrowserApiError('Someone else changed it.', 409, 'CONFLICT'),
  notFound404: new BrowserApiError('Not found', 404, 'NOT_FOUND'),
  validationProblems: new BrowserApiError('Validation failed', 422, 'VALIDATION_FAILED', {
    problems: [
      { field: 'title', message: 'Title is required.' },
      { field: 'kind', message: 'Pick a kind.' },
    ],
  }),
  validationIssues: new BrowserApiError('Validation failed', 422, 'VALIDATION_FAILED', [
    { path: ['value'], message: 'Too big.' },
  ]),
  validationEmpty: new BrowserApiError('', 422, 'VALIDATION_FAILED', { problems: [] }),
  stale: new BrowserApiError('Stale', 409, 'STALE', { current: { id: 'w-1' } }),
  orderCycle: new BrowserApiError('Cycle', 409, 'ORDER_CYCLE'),
  approving: new BrowserApiError('Approving', 409, 'APPROVING'),
  approveIncomplete: new BrowserApiError('Half of it was created.', 409, 'APPROVE_INCOMPLETE'),
  intakeOpen: new BrowserApiError('Open', 409, 'INTAKE_OPEN', { intake: { number: 3 } }),
};

const APP = 'apps/web/app/(authed)';
const SRC = 'apps/web/src';

// A copy with no fallback argument.
function bare(id: string, provide: Readonly<Record<string, unknown>> = {}): Site {
  const fn = cut<(error: unknown) => unknown>(id, provide);
  return site(id, THROWN, (error) => fn(error));
}

// A deleted copy: `errorMessage` with that site's fallback.
function shared(id: string, fallback: string): Site {
  return site(id, THROWN, (error) => errorMessage(error, fallback));
}

// A deleted copy that read an empty message as none: what its callers now write.
function sharedNonEmpty(id: string, fallback: string): Site {
  return site(id, THROWN, (error) => errorMessage(error, '') || fallback);
}

const SUBSCRIPTIONS = `${APP}/(admin)/(models)/subscriptions/SubscriptionsView.tsx:failureNotice`;
const subscriptionsNotice = cut<(error: unknown, prefix?: string) => unknown>(SUBSCRIPTIONS, {
  BrowserApiError,
  errorMessage,
});
const WORK_ITEM_LIST = `${SRC}/work-tracking/features/work-items/WorkItemList.tsx:failureNotice`;
const workItemListNotice = cut<(row: { displayNumber: string }, error: unknown) => string>(
  WORK_ITEM_LIST,
  { staleCurrentOf, errorMessage },
);
const ORDER_DIALOG = `${SRC}/change-requests/components/OrderDialog.tsx:failureWords`;
const orderFailureWords = cut<
  (error: unknown, subject: string, pick: string | null, removing: boolean) => string
>(ORDER_DIALOG, { chainRefusalOf, errorMessage });

const table = baseline('error-message', [
  // `{ tone, text }`: a 409 a warning; with a prefix, `prefix: why`.
  site(SUBSCRIPTIONS, THROWN, (error) => ({
    bare: subscriptionsNotice(error),
    prefixed: subscriptionsNotice(error, 'The refresh failed'),
  })),
  // The copy's fallback was `Could not attach <name>.`; its caller now words it.
  sharedNonEmpty(
    `${SRC}/work-tracking/components/attachments/usePasteDrop.ts:messageOf`,
    'Could not attach notes.txt.',
  ),
  sharedNonEmpty(
    `${SRC}/work-tracking/components/target-chat/PoppedOutTargetChat.tsx:messageOf`,
    'The chat could not be read.',
  ),
  sharedNonEmpty(
    `${SRC}/work-tracking/components/target-chat/useTargetChat.ts:messageOf`,
    'It was not sent.',
  ),
  bare(`${APP}/(admin)/(organization)/systems/SystemDialog.tsx:failureWords`, { errorMessage }),
  // A stale write says so; anything else is `B-11's status was not saved: why`.
  site(WORK_ITEM_LIST, THROWN, (error) => workItemListNotice({ displayNumber: 'B-11' }, error)),
  shared(
    `${SRC}/work-tracking/features/work-items/usePaneIntakes.ts:messageOf`,
    'The intake did not start.',
  ),
  shared(
    `${SRC}/work-tracking/features/work-items/usePaneChangeRequests.ts:messageOf`,
    'It was not linked.',
  ),
  sharedNonEmpty(
    `${SRC}/agent-execution/components/conversation/useConversation.ts:reasonOf`,
    'the api did not take it',
  ),
  sharedNonEmpty(
    `${SRC}/agent-execution/components/interactive-session/useTicketActions.ts:messageOf`,
    'It was not done.',
  ),
  sharedNonEmpty(
    `${SRC}/agent-execution/components/agent-session/Composer.tsx:reasonOf`,
    'It was not sent.',
  ),
  site(`${SRC}/models/lib/providersClient.ts:failureWords`, THROWN, (error) =>
    providersFailureWords(error),
  ),
  // A validation refusal's problems (or issues) joined; else the message; else a fallback.
  site(`${SRC}/platform/lib/settingsClient.ts:settingProblemOf`, THROWN, (error) =>
    settingProblemOf(error),
  ),
  shared(
    `${SRC}/dispatch/features/in-flight/useInFlightAreas.ts:messageOf`,
    'The api did not answer.',
  ),
  // A chain refusal in its own words; else `It was not saved. why Try again.`
  site(ORDER_DIALOG, THROWN, (error) => ({
    saving: orderFailureWords(error, 'CR-5', 'CR-9', false),
    removing: orderFailureWords(error, 'CR-5', null, true),
  })),
  // A non-empty message, else a non-empty thrown string, else "The server did not answer."
  bare(`${SRC}/shared/components/ui/load-error.tsx:loadErrorMessage`, { errorMessage }),
  sharedNonEmpty(
    `${SRC}/agent-execution/components/assist/AskButton.tsx:messageOf`,
    'It could not be opened.',
  ),
  // An intake refusal by its code; else the message, else "Something went wrong."
  bare(`${SRC}/change-requests/features/cr-intake/IntakeWorkspace.tsx:messageOf`, {
    refusalOf,
    errorMessage,
  }),
  sharedNonEmpty(
    `${SRC}/change-requests/components/cr-detail/base-conflict/MergeConflictTool.tsx:messageOf`,
    'The request failed.',
  ),
  shared(
    `${SRC}/change-requests/components/cr-detail/step-in/useStepInConversation.ts:messageOf`,
    'The request failed',
  ),
  shared(
    `${SRC}/change-requests/components/cr-detail/step-in/PoppedOutRunThread.tsx:messageOf`,
    'The run could not be read',
  ),
  // A rework refusal by its code; else `The rework did not start: why`.
  site(
    `${SRC}/change-requests/features/cr-intake/useReworkPlan.ts:reworkRefusalOf`,
    THROWN,
    (error) => reworkRefusalOf(error, 'E-3'),
  ),
]);

describe('error-message: every copy as it answers today', () => {
  it('stores exactly the sites of the table, each once', () => {
    expect(table.storedIds()).toEqual(table.ids());
  });

  for (const row of table.sites) {
    it(row.id, async () => {
      const { now, stored } = await table.outputs(row);
      expect(now).toEqual(stored);
    });
  }
});
