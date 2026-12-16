'use client';
import { useId, useState } from 'react';
import { Button } from '@/shared/components/ui/button';
import type { OfferFormProps } from '@/shared/components/ui/offered-actions';
import { Select } from '@/shared/components/ui/select';
import { Textarea } from '@/shared/components/ui/textarea';

export function WaiveCheckForm({ offer, onSubmit, onCancel, pending }: OfferFormProps) {
  const formId = useId();
  const initial = offer.args?.initial ?? {};
  const checks = Array.isArray(initial['checks'])
    ? initial['checks'].filter((value): value is string => typeof value === 'string')
    : [];
  const [checkId, setCheckId] = useState(
    typeof initial['checkId'] === 'string' ? initial['checkId'] : '',
  );
  const [reason, setReason] = useState('');
  return (
    <form
      className="space-y-2"
      onSubmit={(event) => {
        event.preventDefault();
        onSubmit({ checkId, reason });
      }}
    >
      <label className="block text-sm" htmlFor={`${formId}-check`}>
        Check
        <Select
          id={`${formId}-check`}
          className="mt-1 block w-full rounded border p-2"
          value={checkId}
          onChange={(event) => {
            setCheckId(event.target.value);
          }}
        >
          {checks.map((id) => (
            <option key={id} value={id}>
              {id}
            </option>
          ))}
        </Select>
      </label>
      <label className="block text-sm" htmlFor={`${formId}-reason`}>
        Reason
        <Textarea
          id={`${formId}-reason`}
          className="mt-1 block w-full rounded border p-2"
          value={reason}
          maxLength={4000}
          onChange={(event) => {
            setReason(event.target.value);
          }}
          required
        />
      </label>
      <div className="flex gap-2">
        <Button type="submit" disabled={pending || reason.trim() === '' || checkId === ''}>
          {offer.label}
        </Button>
        <Button type="button" variant="outline" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
