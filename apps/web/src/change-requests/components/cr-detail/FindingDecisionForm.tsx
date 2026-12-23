'use client';

import type { CrStatePark } from '@rogo/api-schemas';
import { useId, useState } from 'react';
import { Button } from '@/shared/components/ui/button';
import { Field } from '@/shared/components/ui/field';
import { Label } from '@/shared/components/ui/label';
import type { OfferFormProps } from '@/shared/components/ui/offered-actions';
import { Select } from '@/shared/components/ui/select';
import { Textarea } from '@/shared/components/ui/textarea';

export function FindingDecisionForm({
  offer,
  pending,
  onCancel,
  onSubmit,
  finding,
}: OfferFormProps & { finding: CrStatePark['finding'] }) {
  const id = useId();
  const [decision, setDecision] = useState('');
  const [reason, setReason] = useState('');
  const initial = offer.args?.initial;
  if (
    !finding ||
    finding.findingId !== initial?.['origin'] ||
    finding.deliveryRecordId !== initial['deliveryRecordId']
  )
    return <p role="alert">This finding changed. Reopen the current decision.</p>;
  const ready =
    !pending &&
    reason.trim() !== '' &&
    (decision === 'require_fix' ||
      (finding.status === 'disputed' && decision === 'accept_dispute'));
  return (
    <form
      className="grid min-w-0 gap-3 text-sm"
      onSubmit={(event) => {
        event.preventDefault();
        if (ready)
          onSubmit({
            origin: finding.findingId,
            deliveryRecordId: finding.deliveryRecordId,
            decision,
            reason: reason.trim(),
          });
      }}
    >
      <div className="grid gap-1 break-words">
        <strong>
          {finding.obligationId} · {finding.problem}
        </strong>
        <p>Acceptance condition: {finding.toHold}</p>
        <p>
          Doer ({finding.status}): {finding.response}
        </p>
        <p>Reviewer: {finding.reviewerReason}</p>
        <p className="text-xs text-muted-foreground">
          Finding {finding.findingId} · Delivery {finding.deliveryRecordId}
        </p>
      </div>
      <Field>
        <Label htmlFor={id}>Decision for this finding only</Label>
        <Select
          id={id}
          value={decision}
          disabled={pending}
          onChange={(event) => {
            setDecision(event.target.value);
          }}
        >
          <option value="">Choose a decision</option>
          <option value="require_fix">Require a fix</option>
          {finding.status === 'disputed' && (
            <option value="accept_dispute">Accept the dispute</option>
          )}
        </Select>
      </Field>
      <Field>
        <Label htmlFor={`${id}-reason`}>
          {finding.status === 'blocked' ? 'How was the dependency resolved?' : 'Reason'}
        </Label>
        <Textarea
          id={`${id}-reason`}
          disabled={pending}
          value={reason}
          maxLength={2000}
          required
          onChange={(event) => {
            setReason(event.target.value);
          }}
        />
      </Field>
      <div className="flex gap-2">
        <Button type="submit" size="sm" disabled={!ready}>
          Record decision
        </Button>
        <Button type="button" size="sm" variant="ghost" disabled={pending} onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
