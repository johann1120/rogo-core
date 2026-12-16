'use client';

// Saving the pane's draft, and what came back
// (_plans/initiatives-and-epics/detailed-design-stage1.md, chunk 2, "Behaviour").
//
// - **Checked before it is sent:** the draft runs through `workItemInputSchema`
//   first; nothing is sent while it fails. From the first attempt on, its
//   problems are computed from the draft on every render, so a message goes
//   the moment its field is fixed.
// - **A 422** maps to the fields as well. Each of the api's problems stays
//   while its field still holds what was sent.
// - Either way the first field in error takes focus.
// - **A 409 STALE** keeps the draft and says so: Reload takes the current
//   version and drops the draft; Keep mine saves the draft over it.
// - A new work item is created instead; with "Create another" the pane starts
//   a fresh one of the same kind and project (the caller remounts the editor).

import type { WorkItem, WorkItemInput, WorkItemProblem } from '@rogo/api-schemas';
import { errorMessage } from '@rogo/api-schemas/primitives';
import { useState } from 'react';

import type { BrowserApi } from '@/shared/lib/browserApi';
import {
  createWorkItem,
  problemsOf,
  staleCurrentOf,
  updateWorkItem,
} from '@/work-tracking/lib/workItemsClient';

import { inputOf } from './draft';
import {
  checkDraft,
  fieldsInOrder,
  focusField,
  messagesByField,
  type PaneField,
  problemsStillSent,
} from './paneModel';
import type { PaneDraft } from './usePaneDraft';

// A host may ask for a final review before creating. Returning to the draft is not a failed save.
export class WorkItemCreateCanceled extends Error {
  constructor() {
    super('Returned to the draft');
    this.name = 'WorkItemCreateCanceled';
  }
}

interface Refusal {
  readonly problems: readonly WorkItemProblem[];
  // What was sent, field by field, to tell whether a problem still applies.
  readonly sent: Readonly<Record<string, unknown>>;
}

export interface SubmitOptions {
  // The version to save over: Keep mine's, the current one's.
  readonly version?: string;
  // Leaving the pane after this (the unsaved guard's Save): no "Create another".
  readonly leaving?: boolean;
}

export interface PaneSave {
  readonly saving: boolean;
  // Messages by the control they are shown under (`form` for the rest).
  readonly errors: ReadonlyMap<string, string>;
  // A save that failed for a reason no field owns.
  readonly failure: string | null;
  // The current version a save was refused over (409 STALE).
  readonly stale: WorkItem | null;
  readonly submit: (options?: SubmitOptions) => Promise<boolean>;
  readonly reload: () => void;
  readonly keepMine: () => void;
  // Forget every message: Discard, a kind switch.
  readonly clear: () => void;
}

type Outcome =
  | { readonly ok: true; readonly item: WorkItem }
  | { readonly ok: false; readonly error: unknown };

// Create the work item, or save it over `version` (the one it was read at by
// default). Outside the hook, so the hook itself holds no try block the React
// Compiler would have to skip.
async function send(
  api: BrowserApi,
  current: WorkItem | null,
  input: WorkItemInput,
  version: string | undefined,
  onCreate?: (input: WorkItemInput) => Promise<WorkItem>,
): Promise<Outcome> {
  try {
    const item =
      current === null
        ? await createThroughPane(api, input, onCreate)
        : await updateWorkItem(api, current.id, input, version ?? current.updatedAt);
    return { ok: true, item };
  } catch (error) {
    return { ok: false, error };
  }
}

export function usePaneSave({
  onCreate,
  api,
  pane,
  ids,
  createAnother,
  onCreated,
  onSaved,
}: {
  readonly api: BrowserApi;
  readonly pane: PaneDraft;
  readonly ids: Readonly<Record<PaneField, string>>;
  readonly onCreate?: (input: WorkItemInput) => Promise<WorkItem>;
  readonly createAnother: boolean;
  readonly onCreated: (item: WorkItem, createAnother: boolean) => void;
  readonly onSaved: (item: WorkItem) => void;
}): PaneSave {
  const [attempted, setAttempted] = useState(false);
  const [refusal, setRefusal] = useState<Refusal | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [stale, setStale] = useState<WorkItem | null>(null);
  const [saving, setSaving] = useState(false);
  const { draft, current } = pane;

  const checked = checkDraft(draft);
  const problems = [
    ...(attempted && !checked.ok ? checked.problems : []),
    ...(refusal === null ? [] : problemsStillSent(refusal.problems, refusal.sent, draft)),
  ];

  const focusFirst = (list: readonly WorkItemProblem[]): void => {
    // eslint-disable-next-line security/detect-object-injection -- a PaneField, the record's own keys
    fieldsInOrder(list).some((field) => focusField(ids[field]));
  };

  const refused = (error: unknown, sent: Record<string, unknown>): false => {
    if (error instanceof WorkItemCreateCanceled) return false;
    const currentVersion = staleCurrentOf(error);
    if (currentVersion !== null) {
      setStale(currentVersion);
      return false;
    }
    const answer = problemsOf(error);
    if (answer === null) {
      setFailure(errorMessage(error, 'The save did not go through.'));
    } else {
      setRefusal({ problems: answer, sent });
      focusFirst(answer);
    }
    return false;
  };

  const submit = async ({ version, leaving = false }: SubmitOptions = {}): Promise<boolean> => {
    if (saving) return false;
    setAttempted(true);
    if (!checked.ok) {
      focusFirst(checked.problems);
      return false;
    }
    const sent = draft;
    setSaving(true);
    setFailure(null);
    const outcome = await send(api, current, checked.input, version, onCreate);
    setSaving(false);
    if (!outcome.ok) return refused(outcome.error, inputOf(sent));
    if (current === null) {
      onCreated(outcome.item, createAnother && !leaving);
    } else {
      pane.saved(outcome.item, sent);
      setAttempted(false);
      setRefusal(null);
      setStale(null);
      onSaved(outcome.item);
    }
    return true;
  };

  const clear = (): void => {
    setAttempted(false);
    setRefusal(null);
    setFailure(null);
    setStale(null);
  };

  return {
    saving,
    errors: messagesByField(problems),
    failure,
    stale,
    submit,
    reload: () => {
      if (stale === null) return;
      pane.reload(stale);
      clear();
    },
    keepMine: () => {
      if (stale === null) return;
      pane.rebase(stale);
      setStale(null);
      void submit({ version: stale.updatedAt });
    },
    clear,
  };
}

function createThroughPane(
  api: BrowserApi,
  input: WorkItemInput,
  onCreate: ((input: WorkItemInput) => Promise<WorkItem>) | undefined,
) {
  return onCreate === undefined ? createWorkItem(api, input) : onCreate(input);
}
