'use client';

// Override the review gate a change request is parked on
// (_plans/review-override.md). The gate counts as passed and the run moves to
// the next step. The reviewers' verdicts stand; the reason is recorded in the
// operator's name beside each of them, so it is required.

import { useId, useState } from 'react';

import { Button } from '@/shared/components/ui/button';
import { Field, FieldHint } from '@/shared/components/ui/field';
import { Label } from '@/shared/components/ui/label';
import type { OfferFormProps } from '@/shared/components/ui/offered-actions';
import { Textarea } from '@/shared/components/ui/textarea';
import type { ParkedGateView, PhaseCloserBlock } from '../../lib/snapshotTypes';

// The override's form for the park's `override` offer (_plans/next-actions.md 4.5): what passing
// the gate or accepting the phase means, the closer's step statuses, and the reason it is sent
// with. The offer is sent by `<OfferedActions>` through the park subject; the version the offer
// was made on is the closer attempt the person saw.
export function OverrideOfferForm({
  offer,
  pending,
  onSubmit,
  onCancel,
  gateLabel,
  parkedGate = null,
}: OfferFormProps & {
  // The gate's name, e.g. "Final review".
  readonly gateLabel: string;
  readonly parkedGate?: ParkedGateView | null;
}) {
  const id = useId();
  const [reason, setReason] = useState('');
  const closer = parkedGate?.closer;
  const empty = reason.trim() === '';
  const copy = acceptanceCopy(closer !== undefined, pending);

  return (
    <div
      className="flex basis-full flex-col gap-3 rounded-md border bg-card p-4 text-sm"
      data-testid="override-review-form"
      title={offer.meaning}
    >
      <AcceptanceSummary closer={closer} gateLabel={gateLabel} />
      <Field>
        <Label htmlFor={id}>{copy.question}</Label>
        <Textarea
          id={id}
          value={reason}
          onChange={(e) => {
            setReason(e.target.value);
          }}
          rows={3}
          maxLength={2000}
        />
        <FieldHint>{copy.hint}</FieldHint>
      </Field>
      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          size="sm"
          onClick={() => {
            onSubmit({ reason: reason.trim() });
          }}
          disabled={empty || pending}
          data-testid="override-review-submit"
        >
          {copy.submit}
        </Button>
        <Button type="button" variant="ghost" size="sm" onClick={onCancel} disabled={pending}>
          Keep blocked
        </Button>
      </div>
    </div>
  );
}

function acceptanceCopy(accepting: boolean, sending: boolean) {
  if (accepting)
    return {
      question: 'Why accept this unfinished phase?',
      hint: 'Recorded in your name with these step statuses.',
      submit: sending ? 'Accepting…' : 'Accept blocked steps and carry on',
    };
  return {
    question: 'Why is the review wrong?',
    hint: 'Recorded in your name beside each verdict it overrides.',
    submit: sending ? 'Overriding…' : 'Approve anyway',
  };
}

function AcceptanceSummary({
  closer,
  gateLabel,
}: {
  readonly closer: PhaseCloserBlock | undefined;
  readonly gateLabel: string;
}) {
  if (closer === undefined)
    return (
      <p>
        Pass <span className="font-medium">{gateLabel}</span> without its reviewers' approval. Their
        verdicts stay as given; the run moves on to the next step.
      </p>
    );
  return (
    <>
      <p>
        Accept this phase with unfinished steps. Your acceptance and these statuses are recorded.
      </p>
      {closer.statusesReadable ? (
        <ul className="list-inside list-disc">
          {closer.steps.map((step) => (
            <li key={step.step}>
              <span className="font-medium">{step.step}</span> — {step.note}
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-warning">
          The developer’s final step statuses could not be read. Accepting carries on without
          confirmed statuses.
        </p>
      )}
    </>
  );
}
