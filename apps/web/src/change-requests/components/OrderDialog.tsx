'use client';

// The order dialog (_plans/initiatives-and-epics/detailed-design-stage4.md, 7a "Screens"): what a
// change request, or a work item, comes after. Pick the earlier one — any change request of the
// customer, in any work item and any repository, through the search with `scope=customer`; or
// any work item of the customer but an Initiative —, write the note to the later one, save.
// Opened on a link it edits that link's note, or removes it.
//
// What would close a cycle is refused before it can be picked, as far as the work item's order
// (`GET /api/work-items/:id/order`) shows it: the change requests of this work item, what they
// come after and what comes after them. Past that, the api decides, and its refusal
// (`ChainRefusedError`) is said here in plain words. Only a draft can gain or lose what it comes
// after; the api says so too.
//
// The caller opens it for a draft (or a work item) and hands it the order it read; the dialog
// saves and answers what it said ("CR-8 now comes after CR-9.") with the order as it now is.

import {
  type ChangeRequestReadiness,
  type ChangeRequestSearchResult,
  type CrStatus,
  ORDER_NOTE_MAX,
  type WorkItemKind,
  type WorkItemOrderView,
  type WorkItemRef,
} from '@rogo/api-schemas';
import { errorMessage, listOf } from '@rogo/api-schemas/primitives';
import { type ReactNode, useEffect, useEffectEvent, useId, useRef, useState } from 'react';

import { Banner } from '@/shared/components/ui/banner';
import { Button } from '@/shared/components/ui/button';
import { Combobox, type ComboboxOption } from '@/shared/components/ui/combobox';
import { Dialog } from '@/shared/components/ui/dialog';
import { Field, FieldHint } from '@/shared/components/ui/field';
import { Label } from '@/shared/components/ui/label';
import { Textarea } from '@/shared/components/ui/textarea';
import { useBrowserApi } from '@/shared/lib/browserApi';
import { WORK_ITEM_KIND } from '@/shared/lib/status';
import { cn } from '@/shared/lib/utils';
import { KindIcon } from '@/work-tracking/components/work-items/KindIcon';
import { workItemOption } from '@/work-tracking/components/work-items/WorkItemPicker';
import {
  type ChainRefusal,
  chainRefusalOf,
  findChangeRequestOfCustomer,
  putChangeRequestOrder,
  putWorkItemOrder,
  removeChangeRequestOrder,
  removeWorkItemOrder,
} from '@/work-tracking/lib/workItemsClient';

import { useChangeRequestSearch } from './ChangeRequestPicker';
import { crStateWords } from './ChangeRequestRef';
import { type ComesAfterItem, changeRequestsComeAfter, workItemComesAfter } from './ComesAfter';
import { CrStateIcon } from './CrStateIcon';

/** The later one: a draft change request, or a work item. */
export type OrderSubject =
  | {
      readonly kind: 'change_request';
      readonly id: string;
      readonly displayNumber: string;
      readonly title: string;
      readonly status: CrStatus;
      /** Where it is: "E-3, ledgerly-api". */
      readonly context: string;
      /** Its readiness as the api said it, for what the dialog foretells; null when unknown. */
      readonly readiness?: ChangeRequestReadiness | null | undefined;
    }
  | {
      readonly kind: 'work_item';
      readonly id: string;
      readonly displayNumber: string;
      readonly title: string;
      readonly workItemKind: WorkItemKind;
    };

/** What the dialog opens on: a new link, its earlier one maybe picked already; or one to edit. */
export type OrderStart =
  | { readonly kind: 'add'; readonly pick?: string | null | undefined }
  | { readonly kind: 'edit'; readonly afterId: string };

/** A work item it may come after: the customer's, with its change requests when known. */
export type OrderWorkItem = WorkItemRef & { readonly changeRequestIds?: readonly string[] };

export interface OrderDialogProps {
  readonly customerId: string;
  /** The later one's work item (itself, for a work item): the search goes through it. */
  readonly workItemId: string;
  readonly subject: OrderSubject;
  /** The work item's order, as last read; null when it could not be. */
  readonly order: WorkItemOrderView | null;
  readonly start: OrderStart;
  /** The customer's work items: what a work item may come after. */
  readonly workItems?: readonly OrderWorkItem[] | undefined;
  readonly onClose: () => void;
  /** Saved or removed: what to say, and the order as it now is when the api answered it. */
  readonly onSaved: (outcome: {
    readonly said: string;
    readonly view: WorkItemOrderView | null;
  }) => void;
}

// The earlier one as picked: enough to name it and to foretell.
interface Chosen {
  readonly id: string;
  readonly displayNumber: string;
  readonly title: string;
  /** A change request that completed; null for a work item. */
  readonly done: boolean | null;
  /** A work item with no change request yet. */
  readonly empty: boolean;
}

// ── words ───────────────────────────────────────────────────────────────────

/** What a refusal of the chain means, and what to do about it. */
export function refusalWords(
  refusal: ChainRefusal,
  subject: string,
  pick: string | null,
  removing: boolean,
): string {
  const earlier = pick ?? 'that one';
  switch (refusal) {
    case 'OUTSIDE_CUSTOMER': {
      return `${pick ?? 'That one'} belongs to another customer. Pick one of this customer's.`;
    }
    case 'NOT_A_DRAFT': {
      return `${subject} has started, so what it comes after is history now. Only a draft can gain or lose what it comes after.`;
    }
    case 'ORDER_CYCLE': {
      return `That would go round in a circle: ${earlier} already comes after ${subject}, directly or through its work item. Pick another, or remove that link first.`;
    }
    case 'NOT_A_SOURCE': {
      return 'An Initiative takes no order: its Epics do. Pick one of its Epics instead.';
    }
    case 'NOT_LINKED': {
      return `${subject} has no work item, and what comes after what is kept on work items. Link it to one first.`;
    }
    case 'NO_SUCH_ORDER': {
      return removing
        ? `${subject} no longer comes after ${earlier}: someone removed it already. Close this to see the order as it is now.`
        : `${pick ?? 'It'} is gone: it may have been deleted. Close this and look again.`;
    }
  }
}

function failureWords(
  error: unknown,
  subject: string,
  pick: string | null,
  removing: boolean,
): string {
  const refusal = chainRefusalOf(error);
  if (refusal !== null) return refusalWords(refusal, subject, pick, removing);
  const what = removing ? 'removed' : 'saved';
  const message = errorMessage(error, '');
  const why = message === '' ? '' : ` ${message}`;
  return `It was not ${what}.${why} Try again.`;
}

// ── what would close a cycle, as far as the order shows ─────────────────────

// Later → the earlier ones, from every row the work item's order names.
function edgesOf(order: WorkItemOrderView | null): Map<string, Set<string>> {
  const edges = new Map<string, Set<string>>();
  const add = (later: string, earlier: string): void => {
    const set = edges.get(later) ?? new Set<string>();
    set.add(earlier);
    edges.set(later, set);
  };
  for (const entry of order?.changeRequests ?? []) {
    for (const after of entry.comesAfter) add(entry.changeRequestId, after.changeRequest.id);
    for (const before of entry.comesBefore) add(before.changeRequest.id, entry.changeRequestId);
  }
  return edges;
}

// Whether `from` comes after `to`, through the rows known.
function reaches(edges: ReadonlyMap<string, ReadonlySet<string>>, from: string, to: string) {
  const seen = new Set<string>();
  const stack = [from];
  while (stack.length > 0) {
    const node = stack.pop();
    if (node === undefined || seen.has(node)) continue;
    if (node === to) return true;
    seen.add(node);
    stack.push(...(edges.get(node) ?? []));
  }
  return false;
}

// ── the earlier change request ──────────────────────────────────────────────

function crChosen(result: ChangeRequestSearchResult): Chosen {
  return {
    id: result.id,
    displayNumber: result.displayNumber,
    title: result.title,
    done: result.status === 'completed',
    empty: false,
  };
}

function ChangeRequestChoices({
  customerId,
  workItemId,
  subjectId,
  existing,
  order,
  chosen,
  inputId,
  autoFocus = true,
  pinned,
  onChoose,
}: {
  readonly customerId: string;
  readonly workItemId: string;
  readonly subjectId: string;
  readonly existing: ReadonlySet<string>;
  readonly order: WorkItemOrderView | null;
  readonly chosen: Chosen | null;
  readonly inputId: string;
  /** Focus the search box when it opens (the default). */
  readonly autoFocus?: boolean | undefined;
  /** The one a link picked already, when the search does not list it. */
  readonly pinned: ChangeRequestSearchResult | null;
  readonly onChoose: (chosen: Chosen) => void;
}) {
  const { results, onQuery } = useChangeRequestSearch(customerId, workItemId, 'customer');
  const edges = edgesOf(order);
  const why = (id: string): string | null => {
    if (id === subjectId) return 'this change request';
    if (existing.has(id)) return 'already before it';
    if (reaches(edges, id, subjectId)) return 'would make a cycle';
    return null;
  };
  const listed = results ?? [];
  const all =
    pinned === null || listed.some((result) => result.id === pinned.id)
      ? listed
      : [pinned, ...listed];
  const offered = all.filter((result) => result.status !== 'cancelled');
  const options = offered.map((result): ComboboxOption => {
    const reason = why(result.id);
    return {
      value: result.id,
      label: result.title,
      group:
        result.workItem === null
          ? 'No work item'
          : `${result.workItem.displayNumber} ${result.workItem.title}`,
      icon: (
        <span className="inline-flex shrink-0 items-center gap-1.5">
          <CrStateIcon status={result.status} size={12} labelled />{' '}
          <span className="font-mono text-xs text-muted-foreground">
            {result.displayNumber}
          </span>{' '}
        </span>
      ),
      aside: reason ?? `${crStateWords(result)}, ${result.repositoryName}`,
      disabled: reason !== null,
    };
  });
  return (
    <Combobox
      id={inputId}
      options={options}
      value={chosen?.id ?? null}
      label="Comes after"
      placeholder="Find a change request by number or title"
      // eslint-disable-next-line jsx-a11y/no-autofocus -- Combobox's own: its search box takes focus when the dialog opens, unless the note does
      autoFocus={autoFocus}
      emptyText={results === null ? 'Searching…' : 'No change request of this customer matches.'}
      onQueryChange={onQuery}
      onValueChange={(id) => {
        const result = all.find((found) => found.id === id);
        if (result !== undefined) onChoose(crChosen(result));
      }}
    />
  );
}

// ── the earlier work item ───────────────────────────────────────────────────

function wiChosen(item: OrderWorkItem): Chosen {
  return {
    id: item.id,
    displayNumber: item.displayNumber,
    title: item.title,
    done: null,
    empty: item.changeRequestIds?.length === 0,
  };
}

function WorkItemChoices({
  items,
  subjectId,
  existing,
  order,
  chosen,
  inputId,
  autoFocus = true,
  onChoose,
}: {
  readonly items: readonly OrderWorkItem[];
  readonly subjectId: string;
  readonly existing: ReadonlySet<string>;
  readonly order: WorkItemOrderView | null;
  readonly chosen: Chosen | null;
  readonly inputId: string;
  /** Focus the search box when it opens (the default). */
  readonly autoFocus?: boolean | undefined;
  readonly onChoose: (chosen: Chosen) => void;
}) {
  const after = new Set((order?.comesBefore ?? []).map((entry) => entry.workItem.id));
  const why = (item: OrderWorkItem): string | null => {
    if (item.id === subjectId) return 'this work item';
    if (existing.has(item.id)) return 'already before it';
    if (item.kind === 'initiative') return 'an Initiative takes no order';
    if (after.has(item.id)) return 'would make a cycle';
    return null;
  };
  const options = items.map((item): ComboboxOption => {
    const reason = why(item);
    const option = workItemOption(item);
    return reason === null ? option : { ...option, aside: reason, disabled: true };
  });
  return (
    <Combobox
      id={inputId}
      options={options}
      value={chosen?.id ?? null}
      label="Comes after"
      placeholder="Find a work item by number or title"
      // eslint-disable-next-line jsx-a11y/no-autofocus -- Combobox's own: its search box takes focus when the dialog opens, unless the note does
      autoFocus={autoFocus}
      emptyText="No work item matches."
      onValueChange={(id) => {
        const item = items.find((found) => found.id === id);
        if (item !== undefined) onChoose(wiChosen(item));
      }}
    />
  );
}

// ── what it will mean ───────────────────────────────────────────────────────

function Foretold({
  subject,
  others,
  chosen,
  workItems,
}: {
  readonly subject: OrderSubject;
  readonly others: readonly ComesAfterItem[];
  readonly chosen: Chosen | null;
  readonly workItems: readonly OrderWorkItem[];
}) {
  const S = subject.displayNumber;
  if (subject.kind === 'work_item') {
    const numbers = [
      ...others.map((item) => item.displayNumber),
      ...(chosen === null ? [] : [chosen.displayNumber]),
    ];
    if (numbers.length === 0) return null;
    const emptyIds = new Set(
      workItems.filter((item) => item.changeRequestIds?.length === 0).map((item) => item.id),
    );
    const someEmpty = others.some((item) => emptyIds.has(item.id)) || chosen?.empty === true;
    return (
      <p className="text-[13px] text-muted-foreground">
        {`Then ${S}’s first change requests wait until all of ${listOf(numbers)}’s are done`}
        {someEmpty ? '; one with no change request yet counts as waiting' : ''}.
      </p>
    );
  }
  const before = [
    ...others.map((item) => ({
      id: item.id,
      n: item.displayNumber,
      done: item.changeRequest?.status === 'completed',
    })),
    ...(chosen === null ? [] : [{ id: chosen.id, n: chosen.displayNumber, done: chosen.done }]),
  ];
  if (before.length === 0) return null;
  const open = before.filter((b) => b.done !== true).map((b) => b.n);
  if (open.length > 0) {
    return (
      <p className="text-[13px] text-muted-foreground">
        {`Then ${S} `}
        <b className="font-medium text-foreground">{`waits on ${listOf(open)}`}</b>
        {`, and starts when ${open.length > 1 ? 'they finish' : 'it finishes'}.`}
      </p>
    );
  }
  // Ready only when nothing else holds it: its work item's order, one that ended.
  const listed = new Set(before.map((b) => b.id));
  const readiness = subject.readiness ?? null;
  const held =
    readiness === null ||
    readiness.kind === 'ended' ||
    (readiness.kind === 'waits' && readiness.on.some((ref) => !listed.has(ref.id)));
  if (held) return null;
  return (
    <p className="text-[13px] text-muted-foreground">
      {`Then ${S} is `}
      <b className="font-medium text-foreground">ready</b>
      {': everything before it is done.'}
    </p>
  );
}

// ── the dialog ──────────────────────────────────────────────────────────────

// The one a link picked already (the Dispatcher's "Order them"), when the dialog does not know
// it: read once.
function usePinned(customerId: string, workItemId: string, pick: string | null) {
  const api = useBrowserApi();
  const [pinned, setPinned] = useState<ChangeRequestSearchResult | null | 'missing'>(null);
  const read = useEffectEvent(() => {
    if (pick === null) return;
    void findChangeRequestOfCustomer(api, customerId, workItemId, pick).then(
      (found) => {
        setPinned(found ?? 'missing');
      },
      () => {
        setPinned('missing');
      },
    );
  });
  useEffect(() => {
    read();
  }, []);
  return pinned;
}

// What the later one comes after now, as the order shows it.
function existingOf(
  order: WorkItemOrderView | null,
  subject: OrderSubject,
  workItemId: string,
): readonly ComesAfterItem[] {
  if (order === null) return [];
  if (subject.kind === 'work_item') return workItemComesAfter(order);
  return changeRequestsComeAfter(order, workItemId).get(subject.id) ?? [];
}

function editedChosen(item: ComesAfterItem): Chosen {
  return {
    id: item.id,
    displayNumber: item.displayNumber,
    title: item.title,
    done: item.changeRequest === null ? null : item.changeRequest.status === 'completed',
    empty: false,
  };
}

// Save and Remove: the api's calls, and what went wrong in words.
function useOrderWrite({
  customerId,
  subject,
  onSaved,
}: Pick<OrderDialogProps, 'customerId' | 'subject' | 'onSaved'>) {
  const api = useBrowserApi();
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const S = subject.displayNumber;
  const isCr = subject.kind === 'change_request';

  const save = async (chosen: Chosen | null, note: string, edit: boolean): Promise<void> => {
    if (chosen === null) {
      setProblem(`Pick what ${S} comes after.`);
      return;
    }
    setBusy(true);
    setProblem(null);
    const text = note.trim() === '' ? null : note.trim();
    const outcome = await (isCr
      ? putChangeRequestOrder(api, customerId, subject.id, chosen.id, text)
      : putWorkItemOrder(api, customerId, subject.id, chosen.id, text)
    ).then(
      (view) => ({ ok: true as const, view }),
      (error: unknown) => ({ ok: false as const, error }),
    );
    setBusy(false);
    if (!outcome.ok) {
      setProblem(failureWords(outcome.error, S, chosen.displayNumber, false));
      return;
    }
    let said = `${S} now comes after ${chosen.displayNumber}.`;
    if (edit && isCr) said = `Note saved. ${S} reads it when it starts.`;
    if (edit && !isCr) said = `Note saved. ${S}’s first change requests read it when they start.`;
    onSaved({ said, view: outcome.view });
  };

  const remove = async (earlier: ComesAfterItem): Promise<void> => {
    setBusy(true);
    setProblem(null);
    const outcome = await (isCr
      ? removeChangeRequestOrder(api, customerId, subject.id, earlier.id)
      : removeWorkItemOrder(api, customerId, subject.id, earlier.id)
    ).then(
      () => ({ ok: true as const }),
      (error: unknown) => ({ ok: false as const, error }),
    );
    setBusy(false);
    if (!outcome.ok) {
      setProblem(failureWords(outcome.error, S, earlier.displayNumber, true));
      return;
    }
    onSaved({ said: `${S} no longer comes after ${earlier.displayNumber}.`, view: null });
  };

  return {
    problem,
    busy,
    save,
    remove,
    clear: () => {
      setProblem(null);
    },
  };
}

function SubjectLine({ subject }: { readonly subject: OrderSubject }) {
  const where =
    subject.kind === 'change_request'
      ? subject.context
      : WORK_ITEM_KIND[subject.workItemKind].label;
  return (
    <div
      data-slot="order-subject"
      className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 rounded-md bg-muted/45 px-2.5 py-2"
    >
      {subject.kind === 'change_request' ? (
        <CrStateIcon status={subject.status} size={13} labelled />
      ) : (
        <KindIcon kind={subject.workItemKind} size={13} labelled />
      )}
      <span className="shrink-0 font-mono text-xs text-muted-foreground">
        {subject.displayNumber}
      </span>
      <span className="min-w-0 truncate">{subject.title}</span>
      <span className="ml-auto shrink-0 text-xs text-muted-foreground">{where}</span>
    </div>
  );
}

// An edit keeps its earlier one: it shows, and only the note changes.
function EditedEarlier({ id, item }: { readonly id: string; readonly item: ComesAfterItem }) {
  let icon: ReactNode = null;
  if (item.changeRequest !== null) {
    icon = <CrStateIcon status={item.changeRequest.status} size={13} labelled />;
  } else if (item.workItem !== null) {
    icon = <KindIcon kind={item.workItem.kind} size={13} labelled />;
  }
  return (
    <output id={id} className="flex min-w-0 items-center gap-2 rounded-md border px-2.5 py-2">
      {icon}
      <span className="shrink-0 font-mono text-xs text-muted-foreground">{item.displayNumber}</span>
      <span className="min-w-0 truncate">{item.title}</span>
      {item.elsewhere && item.workItem !== null ? (
        <span className="ml-auto shrink-0 text-xs text-muted-foreground">
          {item.workItem.displayNumber}
        </span>
      ) : null}
    </output>
  );
}

// "Comes after": the search over what it may come after, or the one an edit keeps; its hints.
function EarlierField({
  customerId,
  workItemId,
  subject,
  order,
  workItems,
  inputId,
  editing,
  existing,
  shown,
  pinned,
  searchFocus,
  invalid,
  pickMissing,
  onChoose,
}: Pick<OrderDialogProps, 'customerId' | 'workItemId' | 'subject' | 'order'> & {
  readonly workItems: readonly OrderWorkItem[];
  readonly inputId: string;
  readonly editing: ComesAfterItem | null;
  readonly existing: ReadonlySet<string>;
  readonly shown: Chosen | null;
  readonly pinned: ChangeRequestSearchResult | null;
  readonly searchFocus: boolean;
  readonly invalid: boolean;
  readonly pickMissing: boolean;
  readonly onChoose: (chosen: Chosen) => void;
}) {
  const isCr = subject.kind === 'change_request';
  let choices: ReactNode;
  if (editing !== null) {
    choices = <EditedEarlier id={inputId} item={editing} />;
  } else if (isCr) {
    choices = (
      <ChangeRequestChoices
        customerId={customerId}
        workItemId={workItemId}
        subjectId={subject.id}
        existing={existing}
        order={order}
        chosen={shown}
        inputId={inputId}
        pinned={pinned}
        onChoose={onChoose}
        // eslint-disable-next-line jsx-a11y/no-autofocus -- Combobox's own: its search box takes focus when the dialog opens, unless the note does
        autoFocus={searchFocus}
      />
    );
  } else {
    choices = (
      <WorkItemChoices
        items={workItems}
        subjectId={subject.id}
        existing={existing}
        order={order}
        chosen={shown}
        inputId={inputId}
        onChoose={onChoose}
        // eslint-disable-next-line jsx-a11y/no-autofocus -- as above
        autoFocus={searchFocus}
      />
    );
  }
  return (
    <Field>
      <Label htmlFor={inputId}>Comes after</Label>
      {editing === null ? (
        <div className={cn('overflow-hidden rounded-md border', invalid && 'border-destructive')}>
          {choices}
        </div>
      ) : (
        choices
      )}
      {pickMissing ? (
        <FieldHint tone="error">
          The change request this link names is not one of this customer&apos;s. Pick another.
        </FieldHint>
      ) : null}
      <FieldHint>
        {isCr
          ? 'Any change request of this customer, in any work item and any repository. Only a draft can gain or lose what it comes after.'
          : 'Any work item of this customer but an Initiative: its work is its Epics.'}
      </FieldHint>
    </Field>
  );
}

export function OrderDialog(props: OrderDialogProps) {
  const { customerId, workItemId, subject, order, start, workItems = [], onClose } = props;
  const ids = useId();
  const inputId = `${ids}-after`;
  const noteId = `${ids}-note`;
  const noteHintId = `${ids}-note-hint`;
  const S = subject.displayNumber;
  const isCr = subject.kind === 'change_request';

  const existingItems = existingOf(order, subject, workItemId);
  const editing =
    start.kind === 'edit'
      ? (existingItems.find((item) => item.id === start.afterId) ?? null)
      : null;
  const others = existingItems.filter((item) => item.id !== editing?.id);
  const existing = new Set(others.map((item) => item.id));

  const initialPick = start.kind === 'add' ? (start.pick ?? null) : null;
  const pinned = usePinned(customerId, workItemId, isCr ? initialPick : null);
  const [chosen, setChosen] = useState<Chosen | null>(() => {
    if (editing !== null) return editedChosen(editing);
    const known = isCr ? undefined : workItems.find((item) => item.id === initialPick);
    return known === undefined ? null : wiChosen(known);
  });
  // The link's pick, once read, stands until the person picks another.
  const pinnedResult = pinned === null || pinned === 'missing' ? null : pinned;
  const shown = chosen ?? (pinnedResult === null ? null : crChosen(pinnedResult));
  const [note, setNote] = useState(editing?.note ?? '');
  const write = useOrderWrite(props);

  // A link that names the earlier one already, or an edit: the note is what is left to write.
  const prefilled = editing !== null || initialPick !== null;
  const noteRef = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (prefilled) noteRef.current?.focus();
  }, [prefilled]);

  const choose = (next: Chosen): void => {
    setChosen(next);
    write.clear();
  };
  return (
    <Dialog
      open
      onClose={onClose}
      title={editing === null ? `What ${S} comes after` : `Edit what ${S} comes after`}
    >
      <form
        className="flex w-[min(40rem,85vw)] flex-col gap-4 text-[13px]"
        onSubmit={(event) => {
          event.preventDefault();
          void write.save(shown, note, editing !== null);
        }}
      >
        <SubjectLine subject={subject} />

        <EarlierField
          {...props}
          workItems={workItems}
          inputId={inputId}
          editing={editing}
          existing={existing}
          shown={shown}
          pinned={pinnedResult}
          // The search box takes focus when the dialog opens, unless the note does.
          searchFocus={!prefilled}
          invalid={write.problem !== null && shown === null}
          pickMissing={initialPick !== null && isCr && pinned === 'missing' && chosen === null}
          onChoose={choose}
        />

        <Field>
          <Label htmlFor={noteId}>{`Note to ${S}`}</Label>
          <Textarea
            ref={noteRef}
            id={noteId}
            rows={3}
            maxLength={ORDER_NOTE_MAX}
            value={note}
            aria-describedby={noteHintId}
            placeholder={
              isCr
                ? `What ${S} should know about it: read what it changed and adapt`
                : `What ${S} should know about it`
            }
            onChange={(event) => {
              setNote(event.target.value);
            }}
          />
          <FieldHint id={noteHintId}>
            {isCr
              ? `Written into ${S}’s brief when it starts, under “Before you begin: what this comes after”, with what the earlier one changed and its PR.`
              : 'Written into the brief of each of its first change requests when they start.'}
          </FieldHint>
        </Field>

        <Foretold subject={subject} others={others} chosen={shown} workItems={workItems} />

        {write.problem === null ? null : (
          <Banner tone="destructive" role="alert" className="text-[13px]">
            {write.problem}
          </Banner>
        )}

        <div className="flex flex-wrap items-center justify-end gap-2">
          {editing === null ? null : (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="mr-auto"
              disabled={write.busy}
              onClick={() => {
                void write.remove(editing);
              }}
            >
              Remove
            </Button>
          )}
          <Button type="button" variant="outline" size="sm" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" size="sm" disabled={write.busy}>
            Save
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
