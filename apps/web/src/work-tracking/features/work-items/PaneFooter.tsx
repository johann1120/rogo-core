'use client';

// The pane's footer (_plans/initiatives-and-epics/detailed-design-stage1.md,
// chunk 2, "Footer"). A stored work item: "Created <date> by <person>", or by
// a system, "Created <date> by Postmortems (a system)" (stage 4, 11),
// "Updated <time ago>", and the `SaveBar` once something changed. A new one:
// "Create another", Discard, and "Create <kind>" (⌘↵) — disabled while Assist
// suggestions wait (CR-13), with "N suggestions to accept or dismiss" before
// Discard, which jumps to the first. A short word on what just happened
// ("Saved", "Created B-31") shows beside them for a moment.

import type { WorkItem, WorkItemCreatedBy, WorkItemKind } from '@rogo/api-schemas';
import { useSyncExternalStore } from 'react';
import { Person } from '@/organization/components/people/PersonInput';
import { Button } from '@/shared/components/ui/button';
import { Checkbox } from '@/shared/components/ui/checkbox';
import { Kbd } from '@/shared/components/ui/kbd';
import { RelativeTime } from '@/shared/components/ui/relative-time';
import { SaveBar } from '@/shared/components/ui/save-bar';
import { useModKeyLabel } from '@/shared/hooks/useShortcuts';
import { WORK_ITEM_KIND } from '@/shared/lib/status';
import { cn } from '@/shared/lib/utils';

import { waitingNote } from './paneWaiting';

const FOOT = 'flex min-h-13 flex-none flex-wrap items-center gap-2 border-t py-2 pr-3 pl-5 text-xs';

// A date in the viewer's timezone can only be written once hydrated: the
// server and the first client render show nothing (as `LocalTime` does).
function unsubscribe(): void {
  // hydration happens once; nothing to unsubscribe
}

function subscribe(): () => void {
  return unsubscribe;
}

function getHydrated(): boolean {
  return true;
}

function getServerHydrated(): boolean {
  return false;
}

function useHydrated(): boolean {
  return useSyncExternalStore(subscribe, getHydrated, getServerHydrated);
}

function CreatedOn({ iso }: { readonly iso: string }) {
  const hydrated = useHydrated();
  const date = new Date(iso);
  if (!hydrated || Number.isNaN(date.getTime())) return null;
  return (
    <time
      dateTime={iso}
      title={date.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}
    >
      {date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}
    </time>
  );
}

// Who created it: a person as the reporter is written, a system by its name.
function CreatedBy({ by }: { readonly by: WorkItemCreatedBy | null }) {
  if (by === null || by.name.trim() === '') return null;
  if (by.kind === 'system') {
    return (
      <>
        {' by '}
        <span className="font-medium text-foreground">{by.name}</span>
        {' (a system)'}
      </>
    );
  }
  return (
    <>
      {' by '}
      <Person value={by.name} />
    </>
  );
}

function Flash({ text }: { readonly text: string | null }) {
  if (text === null) return null;
  return (
    <span role="status" className="font-medium text-success">
      {text}
    </span>
  );
}

export function StoredFooter({
  item,
  dirty,
  saving,
  flash,
  onSave,
  onDiscard,
}: {
  readonly item: WorkItem;
  readonly dirty: boolean;
  readonly saving: boolean;
  readonly flash: string | null;
  readonly onSave: () => void;
  readonly onDiscard: () => void;
}) {
  return (
    <div
      data-dirty={dirty ? 'true' : undefined}
      className={cn(FOOT, dirty ? 'bg-accent/7' : 'bg-card')}
    >
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-muted-foreground">
        <span>
          Created <CreatedOn iso={item.createdAt} />
          <CreatedBy by={item.createdBy} />
        </span>
        <span>
          Updated <RelativeTime iso={item.updatedAt} fallback="" />
        </span>
      </div>
      <span className="flex-1" />
      <Flash text={flash} />
      {dirty ? <SaveBar saving={saving} onSave={onSave} onDiscard={onDiscard} /> : null}
    </div>
  );
}

export function NewFooter({
  kind,
  createAnother,
  onCreateAnother,
  saving,
  waiting,
  flash,
  onCreate,
  onJump,
  onDiscard,
}: {
  readonly kind: WorkItemKind;
  readonly createAnother: boolean;
  readonly onCreateAnother: (checked: boolean) => void;
  readonly saving: boolean;
  // How many Assist suggestions wait to be accepted or dismissed: Create waits for none.
  readonly waiting: number;
  readonly flash: string | null;
  readonly onCreate: () => void;
  // Take the person to the first waiting suggestion.
  readonly onJump: () => void;
  readonly onDiscard: () => void;
}) {
  const mod = useModKeyLabel();
  // eslint-disable-next-line security/detect-object-injection -- closed literal map
  const noun = WORK_ITEM_KIND[kind].label.toLowerCase();
  return (
    <div className={cn(FOOT, 'bg-card')}>
      <Checkbox label="Create another" checked={createAnother} onCheckedChange={onCreateAnother} />
      <span className="flex-1" />
      <Flash text={flash} />
      {waiting > 0 ? (
        <Button type="button" variant="link" size="sm" className="h-auto px-0" onClick={onJump}>
          {waitingNote(waiting)}
        </Button>
      ) : null}
      <Button type="button" variant="ghost" size="sm" disabled={saving} onClick={onDiscard}>
        Discard
      </Button>
      {/* The key cap is for the eye; `aria-keyshortcuts` says it to a screen
          reader and keeps the button's name "Create <kind>". */}
      <Button
        type="button"
        size="sm"
        disabled={saving || waiting > 0}
        aria-keyshortcuts={mod === '⌘' ? 'Meta+Enter' : 'Control+Enter'}
        onClick={onCreate}
      >
        {`Create ${noun}`}
        <Kbd
          aria-hidden="true"
          className="border-current/35 bg-transparent text-current opacity-70"
        >
          {mod === '⌘' ? '⌘↵' : `${mod} ↵`}
        </Kbd>
      </Button>
    </div>
  );
}
