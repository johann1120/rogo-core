'use client';

// The Capabilities page (_plans/initiatives-and-epics/detailed-design-stage4.md, 10, "The page"),
// for the customer in the header: one functional area across repositories. Suggested above the
// list, each one click to make; the list, each capability with its purpose and its members by
// repository; Add and Edit in a dialog, Delete after a question.
//
// Every write answers with the whole page (`/api/capabilities`), shown at once; the page then
// reads itself again on the server for the counts of open work, which the Dashboard's read
// gives. What was done is said in one status line beside Add; what failed says what happened.

import type {
  Capability,
  CapabilitySuggestion,
  RepositoryFunctionalAreas,
} from '@rogo/api-schemas';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import {
  type CapabilityProblem,
  capabilityProblem,
  createCapability,
  deleteCapability,
  makeSuggestion,
  type CapabilitiesPage as Page,
  updateCapability,
} from '@/dispatch/lib/capabilitiesClient';
import { AdminPage } from '@/shared/components/admin/AdminPage';
import { Banner } from '@/shared/components/ui/banner';
import { Button } from '@/shared/components/ui/button';
import { ConfirmDialog } from '@/shared/components/ui/confirm-dialog';
import { EmptyState } from '@/shared/components/ui/empty-state';
import { PlusIcon } from '@/shared/components/ui/icons';
import { BrowserApiError, useBrowserApi } from '@/shared/lib/browserApi';
import { CapabilityCard } from './CapabilityCard';
import { CapabilityDialog } from './CapabilityDialog';
import { type CapabilityDraft, PURPOSE } from './capabilitiesModel';
import { Suggestions } from './Suggestions';

export interface CapabilitiesPageProps {
  readonly customerId: string;
  readonly customerName: string;
  readonly initial: Page;
  /** The customer's repositories and their code maps: the picker, and what is under a member. */
  readonly repositories: readonly RepositoryFunctionalAreas[];
  /** Each capability's count of open work; null when the Dashboard's read did not answer. */
  readonly openCounts: Readonly<Record<string, number>> | null;
}

type Editing =
  | { readonly mode: 'add' }
  | { readonly mode: 'edit'; readonly capability: Capability };

// The capability a write made or changed, by its name in the page after.
function byName(page: Page, name: string): Capability | undefined {
  const wanted = name.trim().toLowerCase();
  return page.capabilities.find((c) => c.name.trim().toLowerCase() === wanted);
}

export function CapabilitiesPage({
  customerId,
  customerName,
  initial,
  repositories,
  openCounts,
}: CapabilitiesPageProps) {
  const api = useBrowserApi();
  const router = useRouter();
  const [page, setPage] = useState(initial);
  const [shownInitial, setShownInitial] = useState(initial);
  const [editing, setEditing] = useState<Editing | null>(null);
  const [deleting, setDeleting] = useState<Capability | null>(null);
  const [making, setMaking] = useState<string | null>(null);
  const [status, setStatus] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const [fresh, setFresh] = useState<string | null>(null);
  const counts = openCounts === null ? null : new Map(Object.entries(openCounts));

  // A new read from the server (after a write, or another customer picked) is the page.
  if (shownInitial !== initial) {
    setShownInitial(initial);
    setPage(initial);
  }

  const landed = (next: Page, message: string, made?: string): void => {
    setPage(next);
    setStatus(message);
    setProblem(null);
    setFresh(made ?? null);
    router.refresh();
  };

  const bodyOf = (draft: CapabilityDraft) => ({
    customerId,
    name: draft.name.trim(),
    purpose: draft.purpose.trim() === '' ? null : draft.purpose.trim(),
    members: [...draft.members],
  });

  const save = async (draft: CapabilityDraft): Promise<CapabilityProblem | null> => {
    const current = editing;
    if (current === null) return null;
    try {
      if (current.mode === 'add') {
        const next = await createCapability(api, bodyOf(draft));
        const name = draft.name.trim();
        landed(next, `${name} added.`, byName(next, name)?.id);
      } else {
        const next = await updateCapability(api, current.capability.id, bodyOf(draft));
        landed(next, 'Saved.');
      }
      setEditing(null);
      return null;
    } catch (error) {
      return capabilityProblem(error, customerName);
    }
  };

  const make = async (suggestion: CapabilitySuggestion): Promise<void> => {
    setMaking(suggestion.functionalAreaId);
    try {
      const next = await makeSuggestion(api, customerId, suggestion);
      setMaking(null);
      landed(
        next,
        `${suggestion.name} is a capability: its members count as one.`,
        byName(next, suggestion.name)?.id,
      );
    } catch (error) {
      setMaking(null);
      const found = capabilityProblem(error, customerName);
      setStatus('');
      setProblem(
        found.field === 'name'
          ? `${customerName} already has a capability called ${suggestion.name}. Add this one with Add capability and another name, or edit ${suggestion.name} to take these functional areas.`
          : found.message,
      );
    }
  };

  const remove = async (capability: Capability): Promise<void> => {
    setDeleting(null);
    const without: Page = {
      ...page,
      capabilities: page.capabilities.filter((c) => c.id !== capability.id),
    };
    try {
      await deleteCapability(api, customerId, capability.id);
      landed(
        without,
        `${capability.name} deleted. Its functional areas count per repository again.`,
      );
    } catch (error) {
      // Someone else deleted it first: what was asked for is done.
      if (error instanceof BrowserApiError && error.code === 'NOT_FOUND') {
        landed(without, `${capability.name} was already deleted.`);
        return;
      }
      setStatus('');
      setProblem(
        `${capability.name} was not deleted: ${capabilityProblem(error, customerName).message}`,
      );
    }
  };

  // Each suggestion's name in each repository, from the code maps.
  const names = new Map(
    repositories.flatMap((repository) =>
      repository.areas.map((area) => [`${repository.repositoryId}:${area.id}`, area.name] as const),
    ),
  );

  return (
    <AdminPage
      title="Capabilities"
      purpose={PURPOSE}
      action={
        <div className="flex flex-wrap items-center justify-end gap-3">
          <p role="status" className="text-[13px] text-muted-foreground">
            {status}
          </p>
          <Button
            type="button"
            size="sm"
            onClick={() => {
              setEditing({ mode: 'add' });
            }}
          >
            <PlusIcon className="size-3.25" />
            Add capability
          </Button>
        </div>
      }
    >
      <div className="flex flex-col gap-6">
        {problem === null ? null : (
          <Banner tone="destructive" role="alert" className="text-[13px]">
            {problem}
          </Banner>
        )}
        <Suggestions
          suggestions={page.suggestions}
          making={making}
          names={names}
          onMake={(suggestion) => {
            void make(suggestion);
          }}
        />
        {page.capabilities.length === 0 ? (
          <EmptyState
            className="px-0 py-4"
            title="No capabilities yet"
            description={
              page.suggestions.length === 0
                ? 'A capability counts the same functional area in several repositories as one. Add one with Add capability.'
                : 'A capability counts the same functional area in several repositories as one. Make one from a suggestion above, or add one with Add capability.'
            }
          />
        ) : (
          <ul
            aria-label="Capabilities"
            className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,26rem),1fr))] gap-3.5"
          >
            {page.capabilities.map((capability) => (
              <li key={capability.id} className="flex min-w-0">
                <CapabilityCard
                  capability={capability}
                  repositories={repositories}
                  open={counts === null ? null : (counts.get(capability.id) ?? 0)}
                  fresh={fresh === capability.id}
                  onEdit={() => {
                    setEditing({ mode: 'edit', capability });
                  }}
                  onDelete={() => {
                    setDeleting(capability);
                  }}
                />
              </li>
            ))}
          </ul>
        )}
      </div>
      {editing === null ? null : (
        <CapabilityDialog
          editing={editing.mode === 'edit' ? editing.capability : null}
          capabilities={page.capabilities}
          repositories={repositories}
          customerName={customerName}
          onClose={() => {
            setEditing(null);
          }}
          onSave={save}
        />
      )}
      <ConfirmDialog
        open={deleting !== null}
        title={`Delete ${deleting?.name ?? 'this capability'}?`}
        onClose={() => {
          setDeleting(null);
        }}
        actions={[
          {
            label: 'Cancel',
            variant: 'outline',
            autoFocus: true,
            onClick: () => {
              setDeleting(null);
            },
          },
          {
            label: 'Delete',
            variant: 'destructive',
            onClick: () => {
              if (deleting !== null) void remove(deleting);
            },
          },
        ]}
      >
        <p className="text-muted-foreground">
          Its members count per repository again, in overlaps, what landed and the Functional areas
          view. No work item changes: a work item targets functional areas, never capabilities.
        </p>
      </ConfirmDialog>
    </AdminPage>
  );
}
