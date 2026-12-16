'use client';

// One capability on the Capabilities page (_plans/initiatives-and-epics/detailed-design-stage4.md,
// 10): its name, how many members in how many repositories, its purpose, and its members by
// repository — each with its id and how many functional areas under it count with it. A member
// no longer in its code map is kept and marked, so a rename is fixed by a person rather than
// lost. Its footer: the open work on it, when it last changed, and the way to that work on the
// Functional areas view. Edit and Delete sit in its ⋯ menu.

import type { Capability, RepositoryFunctionalAreas } from '@rogo/api-schemas';
import Link from 'next/link';
import { useRef, useState } from 'react';

import { Button } from '@/shared/components/ui/button';
import { MoreIcon } from '@/shared/components/ui/icons';
import { Menu } from '@/shared/components/ui/menu';
import { Popover } from '@/shared/components/ui/popover';
import { RelativeTime } from '@/shared/components/ui/relative-time';
import { cn } from '@/shared/lib/utils';

import {
  type MemberView,
  membersByRepository,
  membersLine,
  openWorkHref,
  underWords,
} from './capabilitiesModel';

export interface CapabilityCardProps {
  readonly capability: Capability;
  readonly repositories: readonly RepositoryFunctionalAreas[];
  /** Its count of open work; null when the Dashboard's read did not answer. */
  readonly open: number | null;
  /** Just made: it arrives with a short entrance. */
  readonly fresh: boolean;
  readonly onEdit: () => void;
  readonly onDelete: () => void;
}

function RepositoryIcon() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.4}
      strokeLinecap="round"
      strokeLinejoin="round"
      className="size-3.25 shrink-0"
    >
      <path d="M4 2.75h7.25a.75.75 0 0 1 .75.75v8.75H4.5a1 1 0 0 0-1 1V3.5a.75.75 0 0 1 .5-.75Z" />
      <path d="M3.5 13.25a1 1 0 0 0 1 1H12v-2" />
    </svg>
  );
}

const STALE_TITLE =
  'Kept so a rename is fixed by a person: pick its new functional area, or remove it.';

function MemberChip({ member }: { readonly member: MemberView }) {
  if (member.name === null) {
    return (
      <span
        data-slot="capability-member"
        data-stale="true"
        title={STALE_TITLE}
        className="inline-flex h-6 max-w-full items-center gap-1.5 whitespace-nowrap rounded-sm bg-warning/10 px-2 text-xs text-warning outline-1 -outline-offset-1 outline-dashed outline-warning/45"
      >
        <code className="font-mono text-[11px]">{member.functionalAreaId}</code>
        not in the code map
      </span>
    );
  }
  const under = underWords(member.under);
  return (
    <span
      data-slot="capability-member"
      className="inline-flex h-6 max-w-full min-w-0 items-center gap-1.5 whitespace-nowrap rounded-sm bg-muted px-2 text-xs"
    >
      <span className="min-w-0 truncate">{member.name}</span>
      <code className="font-mono text-[11px] text-muted-foreground">{member.functionalAreaId}</code>
      {under === '' ? null : <span className="text-muted-foreground">{under}</span>}
    </span>
  );
}

export function CapabilityCard({
  capability,
  repositories,
  open,
  fresh,
  onEdit,
  onDelete,
}: CapabilityCardProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const moreRef = useRef<HTMLButtonElement>(null);
  const headingId = `capability-${capability.id}`;
  const actions = `Actions for ${capability.name}`;

  return (
    <article
      aria-labelledby={headingId}
      data-slot="capability"
      data-capability={capability.id}
      className={cn(
        'flex min-w-0 flex-col gap-2.5 rounded-lg border bg-card p-4',
        fresh && 'motion-safe:animate-[rogo-fade-in_200ms_ease-out]',
      )}
    >
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
        <h2 id={headingId} className="min-w-0 truncate text-base font-semibold">
          {capability.name}
        </h2>
        <span className="text-xs whitespace-nowrap text-muted-foreground">
          {membersLine(capability)}
        </span>
        <Button
          ref={moreRef}
          type="button"
          variant="ghost"
          size="icon"
          aria-label={actions}
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          className="ml-auto size-7"
          onClick={() => {
            setMenuOpen((was) => !was);
          }}
        >
          <MoreIcon className="size-3.75" />
        </Button>
        <Popover
          open={menuOpen}
          onOpenChange={setMenuOpen}
          anchorRef={moreRef}
          align="end"
          width={200}
        >
          <Menu
            aria-label={actions}
            items={[
              { id: 'edit', label: 'Edit' },
              { kind: 'separator', id: 'sep' },
              { id: 'delete', label: 'Delete', danger: true },
            ]}
            onSelect={(id) => {
              setMenuOpen(false);
              if (id === 'edit') onEdit();
              if (id === 'delete') onDelete();
            }}
          />
        </Popover>
      </div>
      {capability.purpose === null || capability.purpose.trim() === '' ? null : (
        <p className="text-[13px] leading-5 text-muted-foreground">{capability.purpose}</p>
      )}
      <dl className="grid grid-cols-[max-content_minmax(0,1fr)] items-center gap-x-3 gap-y-1.5 text-[13px] max-[480px]:grid-cols-1">
        {membersByRepository(capability, repositories).map((group) => (
          <div key={group.repositoryId} className="contents">
            <dt className="inline-flex items-center gap-1.5 whitespace-nowrap text-muted-foreground">
              <RepositoryIcon />
              {group.repositoryName}
            </dt>
            <dd className="flex min-w-0 flex-wrap gap-1">
              {group.members.map((member) => (
                <MemberChip key={member.functionalAreaId} member={member} />
              ))}
            </dd>
          </div>
        ))}
      </dl>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 pt-0.5 text-xs text-muted-foreground">
        {open === null ? null : (
          <span data-slot="capability-open" className="text-foreground tabular-nums">
            {`${String(open)} open`}
          </span>
        )}
        <span>
          Changed <RelativeTime iso={capability.updatedAt} fallback="recently" />
        </span>
        <Link
          href={openWorkHref(capability.id)}
          className="rounded-sm text-foreground underline decoration-foreground/35 underline-offset-2 outline-none hover:decoration-foreground focus-visible:ring-2 focus-visible:ring-ring/50"
        >
          What open work touches it
        </Link>
      </div>
    </article>
  );
}
