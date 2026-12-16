'use client';

// Add agent: the Agents page's main action, top right like every page's
// (_plans/ui-consistency-pass.md). It opens the new-agent form in a dialog —
// the form used to sit at the bottom of the page, under the whole table.

import type {
  Agent,
  ExecutionProfileDto,
  HarnessCapabilitiesDto,
  Provider,
} from '@rogo/api-schemas';
import { useState } from 'react';

import { Button } from '@/shared/components/ui/button';
import { Dialog } from '@/shared/components/ui/dialog';
import { PlusIcon } from '@/shared/components/ui/icons';

import type { NewAgentInput } from './actions';
import { NewAgentForm } from './NewAgentForm';

export function AddAgent({
  profiles,
  harnesses,
  providers,
  onCreate,
}: {
  readonly profiles: readonly ExecutionProfileDto[];
  readonly harnesses: readonly HarnessCapabilitiesDto[];
  readonly providers: readonly Provider[];
  readonly onCreate: (input: NewAgentInput) => Promise<Agent>;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        type="button"
        size="sm"
        onClick={() => {
          setOpen(true);
        }}
      >
        <PlusIcon className="size-3.25" />
        Add agent
      </Button>
      <Dialog
        open={open}
        onClose={() => {
          setOpen(false);
        }}
        title="Add an agent"
      >
        {open ? (
          <NewAgentForm
            profiles={profiles}
            harnesses={harnesses}
            providers={providers}
            onCreate={onCreate}
            onCreated={() => {
              setOpen(false);
            }}
          />
        ) : null}
      </Dialog>
    </>
  );
}
