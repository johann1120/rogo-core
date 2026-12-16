'use client';

// "Apply the default policy": the Activities page's main action while some
// activity has no global assignment — top right like every page's
// (_plans/ui-consistency-pass.md), where it used to be a red button inside the
// warning above the table.

import { errorMessage } from '@rogo/api-schemas/primitives';
import { useState } from 'react';

import { Button } from '@/shared/components/ui/button';

import { applyGlobalDefaultsAction } from './actions';

export function ApplyDefaults() {
  const [applying, setApplying] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  async function apply(): Promise<void> {
    setApplying(true);
    setFailure(null);
    try {
      await applyGlobalDefaultsAction();
    } catch (error) {
      setFailure(errorMessage(error, 'apply failed'));
    } finally {
      setApplying(false);
    }
  }

  return (
    <>
      {failure === null ? null : (
        <span role="alert" className="text-sm text-destructive">
          {failure}
        </span>
      )}
      <Button
        type="button"
        size="sm"
        disabled={applying}
        onClick={() => {
          void apply();
        }}
      >
        {applying ? 'Applying…' : 'Apply the default policy'}
      </Button>
    </>
  );
}
