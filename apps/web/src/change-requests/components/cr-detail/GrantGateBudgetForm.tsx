'use client';

import type { CrState } from '@rogo/api-schemas';
import { useId, useState } from 'react';
import { gateBudgetLabel } from '@/change-requests/lib/gateBudget';
import { Button } from '@/shared/components/ui/button';
import { Field, FieldHint } from '@/shared/components/ui/field';
import { Input } from '@/shared/components/ui/input';
import { Label } from '@/shared/components/ui/label';
import type { OfferFormProps } from '@/shared/components/ui/offered-actions';

// The round grant's form for the park's `grant_rounds` offer (_plans/next-actions.md 4.5): how
// many more of the exhausted lane, with the gate's budget as it stands. Sent by
// `<OfferedActions>` through the park subject (`grantGateBudget`, on the park the offer was made on).
export function GrantRoundsOfferForm({
  offer,
  pending,
  onSubmit,
  onCancel,
  state,
}: OfferFormProps & { readonly state: CrState }) {
  const inputId = useId();
  const [rounds, setRounds] = useState('1');
  const park = state.park;
  const gate = park === null ? undefined : state.gates[park.stepKey];
  const budget = park?.exhaustedBudget ?? 'review';
  const allowance = budget === 'review' ? (gate?.roundAllowance ?? 0) : (gate?.checkAllowance ?? 0);
  const count = Number(rounds);
  const valid = Number.isSafeInteger(count) && count > 0 && Number.isSafeInteger(allowance + count);
  const lane = budget === 'review' ? 'review rounds' : 'local check failures';
  return (
    <form
      className="basis-full flex flex-wrap items-end gap-3"
      data-testid="grant-rounds-form"
      onSubmit={(event) => {
        event.preventDefault();
        if (valid && !pending) onSubmit({ rounds: count });
      }}
    >
      <Field>
        <Label htmlFor={inputId}>Additional {lane}</Label>
        <Input
          id={inputId}
          type="number"
          min={1}
          max={Number.MAX_SAFE_INTEGER - allowance}
          step={1}
          value={rounds}
          onChange={(event) => {
            setRounds(event.target.value);
          }}
          disabled={pending}
          className="w-28"
        />
        {gate !== undefined && (
          <FieldHint>
            {gateBudgetLabel(gate.cycle, {
              ...gate,
              physicalCycle: gate.cycle,
              baseRoundAllowance: gate.baseRoundAllowance ?? null,
            })}
          </FieldHint>
        )}
      </Field>
      <Button type="submit" size="sm" disabled={pending || !valid}>
        {pending ? 'Granting…' : offer.label}
      </Button>
      <Button type="button" size="sm" variant="ghost" onClick={onCancel} disabled={pending}>
        Cancel
      </Button>
    </form>
  );
}
