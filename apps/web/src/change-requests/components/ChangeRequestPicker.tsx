'use client';

// Link an existing change request to a work item by hand
// (_plans/initiatives-and-epics/detailed-design-stage2.md, chunk 4d): a CR
// made before work items existed, or one that turns out to do what a work
// item asks. Two steps in one dialog:
//
//   1. a `Combobox` over the CRs of the work item's product's repositories, searched
//      by the api (by number, `51` or `CR-51`, or by words of the title),
//      each with its number, repository, title and state. One that belongs
//      to a work item already is shown, not offered
//   2. the "Done when" lines it delivers, and on an Epic the CRs it comes
//      after (the plan's last wave to start with); then Link
//
// A refusal (it has a CR already, it changed since it was opened) is said in
// the dialog, and nothing is linked.

import type {
  ChangeRequestSearchResult,
  DoneWhenLine,
  WorkItemLinkResponse,
} from '@rogo/api-schemas';
import { errorMessage } from '@rogo/api-schemas/primitives';
import { useEffect, useEffectEvent, useRef, useState } from 'react';

import { Banner } from '@/shared/components/ui/banner';
import { Button } from '@/shared/components/ui/button';
import { Checkbox } from '@/shared/components/ui/checkbox';
import { Combobox, type ComboboxOption } from '@/shared/components/ui/combobox';
import { Dialog } from '@/shared/components/ui/dialog';
import { useBrowserApi } from '@/shared/lib/browserApi';
import {
  linkChangeRequest,
  searchLinkableChangeRequests,
} from '@/work-tracking/lib/workItemsClient';

import { crNumber, crStateWords, spansRepositories } from './ChangeRequestRef';
import { CrStateIcon } from './CrStateIcon';

// How long typing pauses before the api is asked.
const SEARCH_PAUSE_MS = 200;

/** On an Epic: the CRs a new one may come after, in its order, and those chosen to start with. */
export interface LinkOrder {
  readonly choices: readonly { readonly id: string; readonly label: string }[];
  readonly defaultAfter: readonly string[];
}

export interface ChangeRequestPickerProps {
  readonly workItem: {
    readonly id: string;
    readonly customerId: string;
    readonly displayNumber: string;
    /** The version the link is made from; an older one is refused. */
    readonly updatedAt: string;
  };
  /** Its "Done when" lines, numbered. */
  readonly doneWhen: readonly DoneWhenLine[];
  /** Only on an Epic. */
  readonly order?: LinkOrder | null | undefined;
  readonly onClose: () => void;
  /** Linked: the work item as it now is, and its change requests. */
  readonly onLinked: (response: WorkItemLinkResponse) => void;
}

function without(values: readonly string[], value: string): string[] {
  return values.filter((v) => v !== value);
}

// Why a CR is shown and not offered: it has a work item already.
function takenBy(result: ChangeRequestSearchResult, workItemId: string): string | null {
  if (result.workItem === null) return null;
  return result.workItem.id === workItemId
    ? 'linked here'
    : `${result.workItem.displayNumber} has it`;
}

function optionOf(
  result: ChangeRequestSearchResult,
  multi: boolean,
  workItemId: string,
): ComboboxOption {
  const taken = takenBy(result, workItemId);
  return {
    value: result.id,
    label: result.title,
    icon: (
      <span className="inline-flex shrink-0 items-center gap-1.5">
        <CrStateIcon status={result.status} size={13} labelled />{' '}
        <span className="font-mono text-xs text-muted-foreground">
          {crNumber(result, multi)}
        </span>{' '}
      </span>
    ),
    aside: taken ?? crStateWords(result),
    disabled: taken !== null,
  };
}

/**
 * The api's search as a person types, the newest answer winning: the change requests of the
 * work item's product's repositories, or with `scope: 'customer'` every repository of the customer (what a
 * change request may come after, stage 4, 7a). `results` is null until the first answer.
 */
export function useChangeRequestSearch(
  customerId: string,
  workItemId: string,
  scope: 'work_item' | 'customer' = 'work_item',
) {
  const api = useBrowserApi();
  // Null until the first answer.
  const [results, setResults] = useState<ChangeRequestSearchResult[] | null>(null);
  const inFlight = useRef<AbortController | null>(null);
  const pause = useRef<ReturnType<typeof setTimeout> | null>(null);

  const search = (query: string): void => {
    inFlight.current?.abort();
    const request = new AbortController();
    inFlight.current = request;
    void searchLinkableChangeRequests(
      api,
      customerId,
      workItemId,
      query,
      request.signal,
      scope,
    ).then(
      (found) => {
        if (inFlight.current === request) setResults(found);
      },
      () => {
        // Failed, or aborted by a newer search: only the latest one answers.
        if (inFlight.current === request) setResults([]);
      },
    );
  };

  const searchFirst = useEffectEvent(() => {
    search('');
  });
  useEffect(() => {
    searchFirst();
    return () => {
      inFlight.current?.abort();
      if (pause.current !== null) clearTimeout(pause.current);
    };
  }, []);

  const onQuery = (query: string): void => {
    if (pause.current !== null) clearTimeout(pause.current);
    pause.current = setTimeout(() => {
      search(query);
    }, SEARCH_PAUSE_MS);
  };

  return { results, onQuery };
}

export function ChangeRequestPicker({
  workItem,
  doneWhen,
  order,
  onClose,
  onLinked,
}: ChangeRequestPickerProps) {
  const api = useBrowserApi();
  const { results, onQuery } = useChangeRequestSearch(workItem.customerId, workItem.id);
  const [chosen, setChosen] = useState<ChangeRequestSearchResult | null>(null);
  const [covers, setCovers] = useState<string[]>([]);
  const [after, setAfter] = useState<string[]>(() => [...(order?.defaultAfter ?? [])]);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const multi = spansRepositories(results ?? []);

  // No try/finally: the React Compiler leaves a component with one unoptimised.
  const link = async (): Promise<void> => {
    if (chosen === null) return;
    setBusy(true);
    setFailure(null);
    const outcome = await linkChangeRequest(api, workItem.id, {
      customerId: workItem.customerId,
      changeRequestId: chosen.id,
      // In line order, whatever order they were ticked in.
      covers: doneWhen.filter((line) => covers.includes(line.id)).map((line) => line.id),
      ...(order === null || order === undefined ? {} : { after }),
      updatedAt: workItem.updatedAt,
    }).then(
      (response) => ({ ok: true as const, response }),
      (error: unknown) => ({ ok: false as const, error }),
    );
    setBusy(false);
    if (outcome.ok) {
      onLinked(outcome.response);
      return;
    }
    setFailure(errorMessage(outcome.error, 'The link failed.'));
  };

  const title = `Link a change request to ${workItem.displayNumber}`;
  const number = chosen === null ? '' : crNumber(chosen, multi);

  return (
    <Dialog open onClose={onClose} title={title}>
      <div className="flex w-[min(34rem,85vw)] flex-col gap-4 text-[13px]">
        {chosen === null ? (
          <div className="overflow-hidden rounded-md border">
            <Combobox
              options={(results ?? []).map((result) => optionOf(result, multi, workItem.id))}
              value={null}
              label="Search change requests"
              placeholder="Search by number or title"
              emptyText={
                results === null ? 'Searching…' : 'No change request of its repositories matches.'
              }
              footer="The change requests of the work item's product. One that has a work item already cannot be linked again."
              onQueryChange={onQuery}
              onValueChange={(id) => {
                const picked = results?.find((result) => result.id === id);
                if (picked !== undefined) setChosen(picked);
              }}
            />
          </div>
        ) : (
          <>
            <div className="flex items-center gap-2 rounded-md border px-3 py-2">
              <CrStateIcon status={chosen.status} labelled />
              <span className="shrink-0 font-mono text-xs text-muted-foreground">{number}</span>
              <span className="min-w-0 flex-1 truncate">{chosen.title}</span>
              <span className="shrink-0 text-xs text-muted-foreground">{crStateWords(chosen)}</span>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-7 px-2 text-xs"
                onClick={() => {
                  setChosen(null);
                  setFailure(null);
                }}
              >
                Choose another
              </Button>
            </div>

            <fieldset className="m-0 flex flex-col gap-1.5 border-0 p-0">
              <legend className="mb-1.5 text-xs font-medium text-muted-foreground">
                The &ldquo;Done when&rdquo; lines it delivers
              </legend>
              {doneWhen.length === 0 ? (
                <p className="text-muted-foreground">
                  {`${workItem.displayNumber} has no "Done when" lines.`}
                </p>
              ) : (
                doneWhen.map((line) => (
                  <Checkbox
                    key={line.id}
                    checked={covers.includes(line.id)}
                    onCheckedChange={(on) => {
                      setCovers((was) =>
                        on ? [...without(was, line.id), line.id] : without(was, line.id),
                      );
                    }}
                    label={
                      <span className="flex gap-2">
                        <span className="font-mono text-xs text-muted-foreground">{line.id}</span>
                        <span>{line.text}</span>
                      </span>
                    }
                  />
                ))
              )}
            </fieldset>

            {order === null || order === undefined || order.choices.length === 0 ? null : (
              <fieldset className="m-0 flex flex-col gap-1.5 border-0 p-0">
                <legend className="mb-1.5 text-xs font-medium text-muted-foreground">
                  It comes after
                </legend>
                {order.choices.map((choice) => (
                  <Checkbox
                    key={choice.id}
                    checked={after.includes(choice.id)}
                    onCheckedChange={(on) => {
                      setAfter((was) =>
                        on ? [...without(was, choice.id), choice.id] : without(was, choice.id),
                      );
                    }}
                    label={choice.label}
                  />
                ))}
              </fieldset>
            )}

            {failure === null ? null : (
              <Banner tone="destructive" role="alert" className="text-[13px]">
                {failure}
              </Banner>
            )}
          </>
        )}

        <div className="flex flex-wrap justify-end gap-2">
          <Button type="button" variant="outline" size="sm" onClick={onClose}>
            Cancel
          </Button>
          {chosen === null ? null : (
            <Button
              type="button"
              size="sm"
              disabled={busy}
              onClick={() => {
                void link();
              }}
            >
              {`Link ${number}`}
            </Button>
          )}
        </div>
      </div>
    </Dialog>
  );
}
