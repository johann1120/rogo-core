'use client';

// What a change request waits for, in one line with its way on
// (_plans/functional-areas/functional-area-hierarchy.md, Phase 5, 1.7 and 5.4): the started work
// it overlaps, each by number (a link to it) with where they meet, and the buttons — Allow
// together (the permission for each pair) and, on a warning, Start anyway. One component for
// every surface that says it: the Dispatcher's Next, a refused Start anywhere, the Work Items
// pane's readiness line, the change request page and the Dashboard's card.
//
// `tone` says who speaks: the report (`held`), or a Start the api answered `OVERLAP_HELD`
// (`refused`) or `OVERLAP_WARNING` (`warned`). The words are `dispatchWords.waitsNoteWords`.

import { errorMessage } from '@rogo/api-schemas/primitives';
import Link from 'next/link';
import { Fragment, type ReactNode, useState } from 'react';
import { changeRequestHref } from '@/change-requests/components/ChangeRequestRef';
import type { AllowPair } from '@/dispatch/lib/dispatchClient';
import { Button } from '@/shared/components/ui/button';
import { cn } from '@/shared/lib/utils';

import { type WaitsForNamed, type WaitsTone, waitsNoteWords } from './dispatchWords';
import type { HeldFacts } from './FindingMark';
import { type HoldReason, namedRefusal, type StartRefusal, startRefusalOf } from './startRefusal';

/** "CR-5 (Payments) and CR-7 (Ledger)", each number a link to its change request. */
export function WaitsForLinks({ waits }: { readonly waits: readonly WaitsForNamed[] }) {
  return (
    <>
      {waits.map((wait, index) => {
        let joint = ', ';
        if (index === 0) joint = '';
        else if (index === waits.length - 1) joint = ' and ';
        return (
          <Fragment key={wait.changeRequestId}>
            {joint}
            <Button asChild variant="link" className="h-auto p-0 text-xs whitespace-normal">
              <Link href={changeRequestHref(wait.changeRequestId)}>{wait.displayNumber}</Link>
            </Button>
            {wait.functionalAreas.length === 0 ? null : ` (${wait.functionalAreas.join(', ')})`}
          </Fragment>
        );
      })}
    </>
  );
}

export interface WaitsNoteProps {
  readonly tone: WaitsTone;
  readonly reason: HoldReason;
  readonly waitsFor: readonly WaitsForNamed[];
  /** What the buttons act on, for their names ("Start CR-52 anyway"); null: unnamed. */
  readonly subject?: string | null;
  /** Start anyway: repeat the start, acknowledging the warning. */
  readonly onAnyway?: (() => void) | undefined;
  /** Allow together: let it run beside each piece it waits for. */
  readonly onAllow?: (() => void) | undefined;
  /** A call is out: the buttons wait. */
  readonly busy?: boolean;
  /** `status` where it answers a click (a refused Start), so a screen reader hears it. */
  readonly role?: 'status' | undefined;
  readonly className?: string | undefined;
}

const BUTTON = 'h-6.5 shrink-0 px-2 text-xs';

export function WaitsNote({
  tone,
  reason,
  waitsFor,
  subject = null,
  onAnyway,
  onAllow,
  busy = false,
  role,
  className,
}: WaitsNoteProps) {
  const words = waitsNoteWords(tone, reason, waitsFor.length);
  return (
    <div
      role={role}
      data-slot="waits-note"
      data-tone={tone}
      data-reason={reason}
      className={cn(
        'relative z-[1] flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1 text-xs text-muted-foreground',
        className,
      )}
    >
      <span className="min-w-0">
        <span className={cn('font-medium', tone === 'warned' ? 'text-warning' : 'text-foreground')}>
          {words.lead}
        </span>
        {words.text === '' ? null : ` ${words.text}`}
        {words.before === null ? null : (
          <>
            {words.before === '' ? ' ' : ` ${words.before} `}
            <WaitsForLinks waits={waitsFor} />
          </>
        )}
        {words.after}
      </span>
      {onAnyway === undefined ? null : (
        <Button
          type="button"
          variant="outline"
          size="sm"
          className={BUTTON}
          aria-label={subject === null ? undefined : `Start ${subject} anyway`}
          disabled={busy}
          onClick={onAnyway}
        >
          Start anyway
        </Button>
      )}
      {onAllow === undefined ? null : (
        <Button
          type="button"
          variant="outline"
          size="sm"
          className={BUTTON}
          aria-label={subject === null ? undefined : `Allow ${subject} together`}
          disabled={busy}
          onClick={onAllow}
        >
          Allow together
        </Button>
      )}
    </div>
  );
}

/** A Start the api refused for overlapping started work, and what it can do about it. */
export interface RefusedStartProps {
  readonly refusal: StartRefusal;
  /** The change request refused: its number names the buttons, its id is what Allow together lets run. */
  readonly changeRequest: { readonly id: string; readonly displayNumber: string } | null;
  /** A functional area's name, for where they meet; its id when absent. */
  readonly areaName?: ((functionalAreaId: string) => string) | undefined;
  /** Start anyway: the same start, with `anyway`. */
  readonly onAnyway?: (() => Promise<void>) | undefined;
  /** Allow together: grant each pair. Absent: not offered here. */
  readonly onAllow?: ((pairs: readonly AllowPair[]) => Promise<void>) | undefined;
  /** It went through: the caller drops the note. */
  readonly onDone?: (() => void) | undefined;
  readonly className?: string | undefined;
}

/**
 * A refused Start in a note, with its way on: held (`OVERLAP_HELD`) offers Allow together, a
 * warning (`OVERLAP_WARNING`) Start anyway. It makes its own calls: one refused again says the new
 * refusal, one that fails says why, one that goes through hands back to the caller (`onDone`).
 */
export function RefusedStart({
  refusal: first,
  changeRequest,
  areaName,
  onAnyway,
  onAllow,
  onDone,
  className,
}: RefusedStartProps) {
  const [refusal, setRefusal] = useState(first);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const shown = areaName === undefined ? refusal : namedRefusal(refusal, areaName);

  const run = (call: () => Promise<void>, doing: string): void => {
    setBusy(true);
    setFailed(null);
    call().then(
      () => {
        setBusy(false);
        onDone?.();
      },
      (error: unknown) => {
        setBusy(false);
        const again = startRefusalOf(error);
        if (again !== null) {
          setRefusal(again);
          return;
        }
        const message = errorMessage(error, 'the api did not answer');
        setFailed(`${doing} did not go through: ${message}. Try again.`);
      },
    );
  };

  const anyway =
    refusal.held || onAnyway === undefined
      ? undefined
      : (): void => {
          run(onAnyway, 'Start anyway');
        };
  const allow =
    !refusal.held ||
    refusal.waitsFor.length === 0 ||
    changeRequest === null ||
    onAllow === undefined
      ? undefined
      : (): void => {
          const pairs = refusal.waitsFor.map((wait) => ({
            earlierChangeRequestId: wait.changeRequestId,
            laterChangeRequestId: changeRequest.id,
          }));
          run(() => onAllow(pairs), 'Allow together');
        };
  return (
    <div data-slot="refused-start" className={cn('flex flex-col gap-1', className)}>
      <WaitsNote
        tone={refusal.held ? 'refused' : 'warned'}
        reason={shown.reason}
        waitsFor={shown.waitsFor}
        subject={changeRequest?.displayNumber ?? null}
        onAnyway={anyway}
        onAllow={allow}
        busy={busy}
        role="status"
      />
      {failed === null ? null : (
        <p role="alert" className="text-xs text-destructive">
          {failed}
        </p>
      )}
    </div>
  );
}

/** A failed Start's note when the api refused it for overlapping started work; null otherwise. */
export function refusedStartNote(
  error: unknown,
  props: Omit<RefusedStartProps, 'refusal'>,
): ReactNode {
  const refusal = startRefusalOf(error);
  return refusal === null ? null : <RefusedStart refusal={refusal} {...props} />;
}

/**
 * What the Dispatcher's report says holds a change request (`heldOf`), with Allow together when
 * the caller can grant: the change request page, the Dashboard's card. It makes the call; the
 * report read again after it drops the note.
 */
export function HeldNote({
  held,
  subject = null,
  onAllow,
  className,
}: {
  readonly held: HeldFacts;
  /** Its number, for the button's name. */
  readonly subject?: string | null;
  readonly onAllow?: ((pairs: readonly AllowPair[]) => Promise<void>) | undefined;
  readonly className?: string | undefined;
}) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const allow =
    onAllow === undefined || held.allow.length === 0
      ? undefined
      : (): void => {
          setBusy(true);
          setFailed(null);
          onAllow(held.allow).then(
            () => {
              setBusy(false);
            },
            (error: unknown) => {
              setBusy(false);
              const message = errorMessage(error, 'the api did not answer');
              setFailed(`Allow together did not go through: ${message}. Try again.`);
            },
          );
        };
  return (
    <div data-slot="held-note" className={cn('flex flex-col gap-1', className)}>
      <WaitsNote
        tone="held"
        reason={held.reason}
        waitsFor={held.waitsFor}
        subject={subject}
        onAllow={allow}
        busy={busy}
      />
      {failed === null ? null : (
        <p role="alert" className="text-xs text-destructive">
          {failed}
        </p>
      )}
    </div>
  );
}
