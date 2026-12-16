'use client';

// "Rework E-3’s plan" (_plans/initiatives-and-epics/detailed-design-stage4.md, 9b "The rework
// intake"): the reason, required, and what the rework will do. Start rework starts an intake with
// `purpose: 'rework'` and opens it; nothing on the Epic changes until its proposal is approved.
// Opened from the Epic's pane, or from the Dispatcher's suggestion with the reason filled in from
// its judgement (`useReworkPlan`). Presentational: the hook keeps the state and makes the call.

import Link from 'next/link';
import { useEffect, useId, useRef } from 'react';

import { Button } from '@/shared/components/ui/button';
import { Dialog } from '@/shared/components/ui/dialog';
import { Field, FieldHint } from '@/shared/components/ui/field';
import { Label } from '@/shared/components/ui/label';
import { Textarea } from '@/shared/components/ui/textarea';

// Why the rework did not start, and where to go when an intake is already open.
export interface ReworkRefusal {
  readonly text: string;
  readonly openIntake?: { readonly number: number; readonly href: string } | undefined;
}

export interface ReworkPlanDialogProps {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly workItemRef: string;
  readonly reason: string;
  readonly onReason: (reason: string) => void;
  // What the rework reads and does, under the reason.
  readonly hint: string;
  // "plan v1", or "the plan" while its version is unread.
  readonly planName: string;
  // "CR-7": the reason was filled in from the Dispatcher's finding on it.
  readonly filledFrom: string | null;
  // The Dispatcher's finding was asked for and could not be read.
  readonly findingUnread: boolean;
  // Said on Start rework with no reason.
  readonly missing: boolean;
  readonly refusal: ReworkRefusal | null;
  readonly busy: boolean;
  readonly onStart: () => void;
}

const REASON_ID = 'rework-reason';
const HINT_ID = 'rework-reason-hint';
const ERROR_ID = 'rework-reason-error';

export function ReworkPlanDialog(props: ReworkPlanDialogProps) {
  const { open, workItemRef, missing, refusal } = props;
  const reasonRef = useRef<HTMLTextAreaElement>(null);
  const titleId = useId();

  // `Dialog` has shown itself by now (a child's effects run first), with focus on its ×: the
  // reason is what the dialog is for.
  useEffect(() => {
    if (open) reasonRef.current?.focus();
  }, [open]);
  useEffect(() => {
    if (missing) reasonRef.current?.focus();
  }, [missing]);

  return (
    <Dialog
      open={open}
      onClose={props.onClose}
      title={<span id={titleId}>{`Rework ${workItemRef}’s plan`}</span>}
      aria-labelledby={titleId}
      className="w-[min(32rem,calc(100vw-2rem))]"
    >
      <form
        className="flex flex-col gap-4"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          props.onStart();
        }}
      >
        <Field>
          <Label htmlFor={REASON_ID}>Why</Label>
          <Textarea
            ref={reasonRef}
            id={REASON_ID}
            rows={5}
            value={props.reason}
            placeholder={`What changed since ${props.planName}, and what the plan should do about it`}
            aria-invalid={missing || undefined}
            aria-describedby={missing ? `${ERROR_ID} ${HINT_ID}` : HINT_ID}
            onChange={(event) => {
              props.onReason(event.target.value);
            }}
          />
          {missing ? (
            <FieldHint id={ERROR_ID} tone="error">
              Say why the plan is reworked.
            </FieldHint>
          ) : null}
          <FieldHint id={HINT_ID}>
            {props.filledFrom === null
              ? ''
              : `Filled in from the Dispatcher’s finding on ${props.filledFrom}. `}
            {props.findingUnread
              ? 'The Dispatcher’s finding could not be read: say why in your own words. '
              : ''}
            {props.hint}
          </FieldHint>
        </Field>
        {refusal === null ? null : (
          <p role="alert" className="text-sm text-destructive">
            {refusal.text}{' '}
            {refusal.openIntake === undefined ? null : (
              <Link
                href={refusal.openIntake.href}
                className="font-medium underline underline-offset-2"
              >
                {`Open intake ${String(refusal.openIntake.number)}`}
              </Link>
            )}
          </p>
        )}
        <div className="flex flex-wrap justify-end gap-2">
          <Button type="button" variant="outline" size="sm" onClick={props.onClose}>
            Cancel
          </Button>
          <Button type="submit" size="sm" disabled={props.busy}>
            Start rework
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

// "Rework plan" at the end of the Epic's plan line in its Change requests.
export function ReworkPlanButton({
  onClick,
  disabled = false,
}: {
  readonly onClick: () => void;
  readonly disabled?: boolean;
}) {
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      className="h-6.5 px-2 text-xs"
      disabled={disabled}
      onClick={onClick}
    >
      Rework plan
    </Button>
  );
}
