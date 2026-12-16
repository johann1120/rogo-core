'use client';

// The CR page's Skip on one open plan step (_plans/agent-cr-wait-note-and-step-handoff.md 5.2):
// asks for the reason, then sends it (`skipPlanStep`) — the act `skip_step` sends too. Rogo records
// the skip and makes it happen (a running developer told, a park on the phase run again); the live
// snapshot then shows the step skipped. The answer, or the api's refusal, is said under the row.

import { errorMessage } from '@rogo/api-schemas/primitives';
import { useId, useState } from 'react';

import { Button } from '@/shared/components/ui/button';
import { Input } from '@/shared/components/ui/input';
import { Label } from '@/shared/components/ui/label';
import type { BrowserApi } from '@/shared/lib/browserApi';

import { skipPlanStep } from '../../lib/crControlClient';

export function SkipStepAction({
  api,
  changeRequestId,
  planPhaseId,
  stepId,
}: {
  readonly api: BrowserApi;
  readonly changeRequestId: string;
  readonly planPhaseId: string;
  readonly stepId: string;
}) {
  const reasonId = useId();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [sending, setSending] = useState(false);
  const [said, setSaid] = useState<string | null>(null);

  async function send(): Promise<void> {
    setSending(true);
    try {
      const done = await skipPlanStep(api, changeRequestId, {
        planPhaseId,
        stepId,
        reason: reason.trim(),
      });
      setSaid(done.says);
      setOpen(false);
    } catch (error) {
      setSaid(errorMessage(error, 'The skip was refused.'));
    } finally {
      setSending(false);
    }
  }

  if (!open) {
    return (
      <div className="flex flex-col gap-0.5">
        <Button
          variant="ghost"
          size="sm"
          className="h-6 self-start px-1.5"
          onClick={() => {
            setSaid(null);
            setOpen(true);
          }}
          data-testid="plan-step-skip"
        >
          Skip
        </Button>
        {said !== null && (
          <span className="text-muted-foreground" data-testid="plan-step-skip-said">
            {said}
          </span>
        )}
      </div>
    );
  }
  return (
    <form
      className="mt-1 flex flex-col gap-1"
      data-testid="plan-step-skip-form"
      onSubmit={(event) => {
        event.preventDefault();
        void send();
      }}
    >
      <Label htmlFor={reasonId}>Why skip {stepId}?</Label>
      <Input
        id={reasonId}
        value={reason}
        onChange={(event) => {
          setReason(event.target.value);
        }}
        placeholder="The reason, shown where the step is"
        maxLength={2000}
      />
      {said !== null && (
        <span className="text-destructive" data-testid="plan-step-skip-said">
          {said}
        </span>
      )}
      <div className="flex gap-1">
        <Button type="submit" size="sm" disabled={sending || reason.trim() === ''}>
          Skip step
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={() => {
            setOpen(false);
          }}
        >
          Cancel
        </Button>
      </div>
    </form>
  );
}
