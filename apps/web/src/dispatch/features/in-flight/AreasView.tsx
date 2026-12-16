'use client';

// The Functional areas view (_plans/initiatives-and-epics/detailed-design-stage3.md,
// 6d "The Functional areas view"): what open work touches each functional
// area, placed on each repository's code map.
//
// - Repositories as tabs, each with its count of open work; one with no code
//   map says so and offers `/rogo-code-map`.
// - The tree: each functional area under its parent, cross-cutting ones last;
//   its count of distinct work, itself and under it, with a short bar; and its
//   own touches as chips (`AreaTouches`). Changed files no functional area
//   claims are a last row, "No functional area". A row with functional areas
//   under it folds (`foldTree`): the third level and below start hidden, the
//   picked one's ancestors open, and its count holds what it hides
//   (_plans/functional-areas/functional-area-hierarchy.md, 4.5).
// - The answer in the right column (`AreaAnswer`): the picked area and
//   everything under it; with none picked, the whole repository.
// - In the URL: `?view=areas&repo=&area=` (the page writes it through
//   `onSelect`). State, Type, Project and the search apply (`areasModel`);
//   Done adds finished work. Live with the line: each of its re-reads reads
//   these again (`revision`).
// - Across repositories, the first tab (stage 4, 10, `repo=across&area=<capability>`):
//   the customer's capabilities, each a functional area in several
//   repositories counted as one, with its count of open work and its chips,
//   each naming its repository; the answer is the capability's.

import type { InFlightAreas, InFlightLiveView as InFlightView } from '@rogo/api-schemas';
import { countOf } from '@rogo/api-schemas/primitives';
import Link from 'next/link';
import { type ReactNode, useState } from 'react';
import {
  AreaTouches,
  ChangeRequestChip,
  WorkItemChip,
} from '@/dispatch/components/in-flight/AreaTouches';
import { type FlightFilters, wantedDone } from '@/dispatch/lib/flightFilters';
import { Banner } from '@/shared/components/ui/banner';
import { Button } from '@/shared/components/ui/button';
import { EmptyState } from '@/shared/components/ui/empty-state';
import { FILL_REMAINING, REGION_MARK } from '@/shared/components/ui/fitted-page';
import { ChevronRightIcon } from '@/shared/components/ui/icons';
import { cn } from '@/shared/lib/utils';
import { AreaAnswer, CapabilityAnswer } from './AreaAnswer';
import {
  ACROSS_REPOSITORIES,
  type AreaTree,
  areaTree,
  type CapabilityList,
  capabilityList,
  capabilityShown,
  foldTree,
  keepWork,
  type PlacedTouch,
  repositoriesShown,
} from './areasModel';
import { useInFlightAreas } from './useInFlightAreas';

export interface AreasViewProps {
  readonly customerId: string;
  /** The product picked in the header; null: the whole customer. */
  readonly productId?: string | null;
  /** The line's read: the kinds of the work items the change requests come from. */
  readonly view: InFlightView;
  readonly filters: FlightFilters;
  /**
   * The repository and area picked, from the URL (`repo`, `area`); `repo` is
   * `across` for Across repositories, and `area` then names the capability.
   */
  readonly repositoryId: string | null;
  readonly areaId: string | null;
  /** Moves on every re-read of the line: read again. */
  readonly revision: number;
  /** Pick a repository, or an area in it; null: the whole repository. */
  readonly onSelect: (repositoryId: string | null, areaId: string | null) => void;
}

const NO_REFS: Pick<InFlightAreas, 'workItems' | 'changeRequests'> = {
  workItems: {},
  changeRequests: {},
};

const ROW_GRID =
  'grid grid-cols-[minmax(11rem,16rem)_3.25rem_minmax(0,1fr)] items-center gap-x-4 px-3 max-[700px]:grid-cols-[minmax(8rem,1fr)_2.5rem]';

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

function AreasIcon() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.4}
      className="size-3.25 shrink-0"
    >
      <rect x="2.5" y="2.5" width="4.5" height="4.5" rx=".8" />
      <rect x="9" y="2.5" width="4.5" height="4.5" rx=".8" />
      <rect x="2.5" y="9" width="4.5" height="4.5" rx=".8" />
      <rect x="9" y="9" width="4.5" height="4.5" rx=".8" />
    </svg>
  );
}

function Legend() {
  return (
    <span
      aria-hidden="true"
      className="ml-auto flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground max-[900px]:hidden"
    >
      <span className="inline-flex items-center gap-1.5">
        <WorkItemChip item={{ displayNumber: 'E-7', title: 'A work item', kind: 'epic' }} />
        targets it
      </span>
      <span className="inline-flex items-center gap-1.5">
        <ChangeRequestChip
          item={{ displayNumber: 'CR-46', title: 'A change request', state: 'moving' }}
          how="declared"
        />
        declared it
      </span>
      <span className="inline-flex items-center gap-1.5">
        <ChangeRequestChip
          item={{ displayNumber: 'CR-41', title: 'A change request', state: 'moving' }}
          how="changed"
          files={12}
        />
        changed files in it
      </span>
    </span>
  );
}

function Count({ count, max }: { readonly count: number; readonly max: number }) {
  return (
    <span
      data-slot="area-count"
      className={cn(
        'flex items-center gap-1.5 text-[13px] tabular-nums',
        count === 0 ? 'font-medium text-muted-foreground/55' : 'font-semibold',
      )}
    >
      {count}
      {count === 0 ? null : (
        <span
          aria-hidden="true"
          className="inline-block h-1.5 rounded-full bg-foreground/70"
          style={{ width: `${String((count / max) * 1.5)}rem` }}
        />
      )}
    </span>
  );
}

function Tree({
  tree,
  refs,
  repositoryName,
  areaId,
  open,
  onPick,
}: {
  readonly tree: AreaTree;
  /** The work the chips name. */
  readonly refs: Pick<InFlightAreas, 'workItems' | 'changeRequests'>;
  readonly repositoryName: string;
  readonly areaId: string | null;
  readonly open: boolean;
  readonly onPick: (areaId: string | null) => void;
}) {
  // The person's chevron clicks, by id; the default fold holds for every other row.
  const [toggled, setToggled] = useState<ReadonlyMap<string, boolean>>(new Map());
  const rows = foldTree(tree.rows, toggled, areaId);
  return (
    <>
      <div
        aria-hidden="true"
        className={cn(
          ROW_GRID,
          'sticky top-0 z-[2] min-h-8 bg-card text-xs text-muted-foreground shadow-[0_1px_0_var(--color-border)]',
        )}
      >
        <span>Functional area</span>
        <span>{open ? 'Open' : 'Work'}</span>
        <span className="max-[700px]:hidden">
          {open ? 'The open work that touches it, and how' : 'The work that touches it, and how'}
        </span>
      </div>
      <ul aria-label={`Functional areas of ${repositoryName}`}>
        {rows.map(({ row, touches, count, hasChildren, open: unfolded }) => {
          const picked = row.id === areaId;
          return (
            <li
              key={row.id}
              data-slot="area-row"
              data-area={row.id}
              className={cn(
                ROW_GRID,
                'relative min-h-10 border-t py-1 hover:bg-muted/40',
                picked &&
                  'bg-accent/10 shadow-[inset_2px_0_0_var(--color-ring)] hover:bg-accent/10',
              )}
            >
              <span
                className="flex min-w-0 items-center gap-1.5 text-[13px]"
                style={{ paddingLeft: `${String(row.depth * 1.25)}rem` }}
              >
                {row.depth > 0 ? (
                  <span
                    aria-hidden="true"
                    className="-mt-1.5 h-3.5 w-2.5 shrink-0 rounded-bl-[3px] border-b border-l"
                  />
                ) : null}
                {/* Above the name's stretched click, so it folds rather than picks. */}
                {hasChildren ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    aria-expanded={unfolded}
                    aria-label={`${unfolded ? 'Hide' : 'Show'} the functional areas under ${row.name}`}
                    className="relative z-[1] size-4.5 shrink-0 rounded-sm text-muted-foreground hover:text-foreground"
                    onClick={() => {
                      setToggled((was) => new Map(was).set(row.id, !unfolded));
                    }}
                  >
                    <ChevronRightIcon
                      className={cn(
                        'transition-transform motion-reduce:transition-none',
                        unfolded && 'rotate-90',
                      )}
                    />
                  </Button>
                ) : (
                  <span aria-hidden="true" className="w-4.5 shrink-0" />
                )}
                {/* The name picks the functional area; stretched over the row, so a click anywhere does. */}
                <Button
                  type="button"
                  variant="ghost"
                  aria-pressed={picked}
                  title={picked ? 'Show the whole repository' : `What touches ${row.name}`}
                  className="h-auto min-w-0 justify-start truncate p-0 text-[13px] font-normal after:absolute after:inset-0 hover:bg-transparent"
                  onClick={() => {
                    onPick(picked ? null : row.id);
                  }}
                >
                  {row.name}
                </Button>
                {row.crossCutting ? (
                  <span className="shrink-0 font-mono text-[11px] text-muted-foreground">
                    cross-cutting
                  </span>
                ) : null}
              </span>
              <Count count={count} max={tree.max} />
              <AreaTouches
                touches={touches}
                workItems={refs.workItems}
                changeRequests={refs.changeRequests}
                className="max-[700px]:col-span-full"
              />
            </li>
          );
        })}
        {tree.unclaimed.length === 0 ? null : (
          <li data-slot="area-row" data-area="" className={cn(ROW_GRID, 'min-h-10 border-t py-1')}>
            <span className="text-[13px] text-muted-foreground">No functional area</span>
            <Count count={tree.unclaimed.length} max={tree.max} />
            <AreaTouches
              touches={tree.unclaimed}
              workItems={refs.workItems}
              changeRequests={refs.changeRequests}
              className="max-[700px]:col-span-full"
            />
          </li>
        )}
      </ul>
      <div className="h-8" />
    </>
  );
}

type Repository = InFlightAreas['repositories'][number];

function NoCodeMap({ name }: { readonly name: string }) {
  return (
    <p
      data-slot="no-code-map"
      className="max-w-[40rem] px-4 py-6 text-[13px] text-muted-foreground"
    >
      <b className="font-medium text-foreground">{`${name} has no code map yet`}</b>
      {
        ', so its work cannot be placed in functional areas. Its change requests still show on the line. '
      }
      <code className="rounded-sm bg-muted px-1 font-mono text-xs text-foreground">
        /rogo-code-map
      </code>
      {' drafts one, run in the repository.'}
    </p>
  );
}

const TAB =
  'h-7.5 gap-1.5 px-2.5 text-[13px] font-normal text-muted-foreground hover:text-foreground';

function Tabs({
  tabs,
  current,
  across,
  capabilities,
  onPick,
  onAcross,
}: {
  readonly tabs: readonly Repository[];
  readonly current: Repository | null;
  /** Across repositories is the tab shown. */
  readonly across: boolean;
  /** How many capabilities the customer has; null before the first read. */
  readonly capabilities: number | null;
  readonly onPick: (repositoryId: string) => void;
  readonly onAcross: () => void;
}) {
  return (
    <div role="tablist" aria-label="Repository" className="flex flex-wrap items-center gap-1">
      <Button
        type="button"
        role="tab"
        variant="ghost"
        size="sm"
        aria-selected={across}
        className={cn(TAB, 'font-medium', across && 'bg-muted text-foreground')}
        onClick={onAcross}
      >
        <AreasIcon />
        Across repositories
        {capabilities === null ? null : (
          <span className="text-[11px] font-normal text-muted-foreground tabular-nums">
            {capabilities}
          </span>
        )}
      </Button>
      <span aria-hidden="true" className="mx-1 h-4 w-px bg-border" />
      {tabs.map((repo) => {
        const selected = !across && repo.id === current?.id;
        return (
          <Button
            key={repo.id}
            type="button"
            role="tab"
            variant="ghost"
            size="sm"
            aria-selected={selected}
            className={cn(TAB, selected && 'bg-muted font-medium text-foreground')}
            onClick={() => {
              onPick(repo.id);
            }}
          >
            <RepositoryIcon />
            {repo.name}
            <span className="text-[11px] text-muted-foreground tabular-nums">
              {repo.hasCodeMap ? repo.count : 'no map'}
            </span>
          </Button>
        );
      })}
    </div>
  );
}

// A capability's chips: each touch with the repository it is in.
function CapabilityTouches({
  touches,
  refs,
  repositoryNames,
}: {
  readonly touches: readonly PlacedTouch[];
  readonly refs: Pick<InFlightAreas, 'workItems' | 'changeRequests'>;
  readonly repositoryNames: ReadonlyMap<string, string>;
}) {
  return (
    <span className="flex min-w-0 flex-wrap gap-1 max-[700px]:col-span-full">
      {touches.map((touch) => {
        const key = `${touch.kind}:${touch.id}:${touch.how}:${touch.repositoryId}:${touch.functionalAreaId}`;
        const repository = repositoryNames.get(touch.repositoryId);
        if (touch.kind === 'work_item') {
          const item = refs.workItems[touch.id];
          return item === undefined ? null : (
            <WorkItemChip key={key} item={item} repository={repository} />
          );
        }
        const item = refs.changeRequests[touch.id];
        if (item === undefined || touch.how === 'targets') return null;
        return (
          <ChangeRequestChip
            key={key}
            item={item}
            how={touch.how}
            files={touch.files}
            undeclared={touch.undeclared}
            repository={repository}
          />
        );
      })}
    </span>
  );
}

function CapabilityRows({
  list,
  refs,
  repositoryNames,
  shownId,
  open,
  onPick,
}: {
  readonly list: CapabilityList;
  readonly refs: Pick<InFlightAreas, 'workItems' | 'changeRequests'>;
  readonly repositoryNames: ReadonlyMap<string, string>;
  readonly shownId: string | null;
  readonly open: boolean;
  readonly onPick: (capabilityId: string) => void;
}) {
  if (list.rows.length === 0) {
    return (
      <EmptyState
        className="px-4 py-6"
        title="No capabilities yet"
        description="A capability counts the same functional area in several repositories as one. Make one on the Capabilities page, or from a suggestion there."
        actions={
          <Button asChild variant="outline" size="sm">
            <Link href="/capabilities">Open Capabilities</Link>
          </Button>
        }
      />
    );
  }
  return (
    <>
      <div
        aria-hidden="true"
        className={cn(
          ROW_GRID,
          'sticky top-0 z-[2] min-h-8 bg-card text-xs text-muted-foreground shadow-[0_1px_0_var(--color-border)]',
        )}
      >
        <span>Capability</span>
        <span>{open ? 'Open' : 'Work'}</span>
        <span className="max-[700px]:hidden">
          {open
            ? 'The open work on its members, in every repository'
            : 'The work on its members, in every repository'}
        </span>
      </div>
      <ul aria-label="Capabilities">
        {list.rows.map(({ capability, touches, count, repositories }) => {
          const picked = capability.id === shownId;
          return (
            <li
              key={capability.id}
              data-slot="capability-row"
              data-capability={capability.id}
              className={cn(
                ROW_GRID,
                'relative min-h-10 border-t py-1 hover:bg-muted/40',
                picked &&
                  'bg-accent/10 shadow-[inset_2px_0_0_var(--color-ring)] hover:bg-accent/10',
              )}
            >
              <span className="flex min-w-0 items-center gap-1.5 text-[13px]">
                {/* The name picks the capability; stretched over the row, so a click anywhere does. */}
                <Button
                  type="button"
                  variant="ghost"
                  aria-pressed={picked}
                  title={`What touches ${capability.name}`}
                  className="h-auto min-w-0 justify-start truncate p-0 text-[13px] font-normal after:absolute after:inset-0 hover:bg-transparent"
                  onClick={() => {
                    onPick(capability.id);
                  }}
                >
                  {capability.name}
                </Button>
                <span className="shrink-0 font-mono text-[11px] text-muted-foreground">
                  {`${countOf(capability.members.length, 'member')}, ${countOf(repositories, 'repository', 'repositories')}`}
                </span>
              </span>
              <Count count={count} max={list.max} />
              <CapabilityTouches touches={touches} refs={refs} repositoryNames={repositoryNames} />
            </li>
          );
        })}
      </ul>
      <p className="max-w-[40rem] px-4 py-6 text-[13px] text-muted-foreground">
        {
          'A capability counts each member with everything under it. Make one on the Capabilities page, or from a suggestion there. '
        }
        <Link
          href="/capabilities"
          className="rounded-sm text-foreground underline decoration-foreground/35 underline-offset-2 outline-none hover:decoration-foreground focus-visible:ring-2 focus-visible:ring-ring/50"
        >
          Capabilities
        </Link>
      </p>
    </>
  );
}

// What the tab shows: the tree, or why there is none.
function Body({
  props,
  areas,
  current,
  shown,
  failed,
  across,
}: {
  readonly props: AreasViewProps;
  readonly areas: InFlightAreas | null;
  readonly current: Repository | null;
  readonly shown: boolean;
  readonly failed: boolean;
  readonly across: boolean;
}) {
  if (areas === null) {
    return failed ? null : (
      <p className="px-3.5 py-4 text-[13px] text-muted-foreground">Reading the code maps…</p>
    );
  }
  if (across) {
    const { filters, view, areaId, onSelect } = props;
    return (
      <CapabilityRows
        list={capabilityList(areas.capabilities, keepWork(filters, areas, view))}
        refs={areas}
        repositoryNames={new Map(areas.repositories.map((repo) => [repo.id, repo.name]))}
        shownId={capabilityShown(areas.capabilities, areaId)?.id ?? null}
        open={wantedDone(filters) === null}
        onPick={(capabilityId) => {
          onSelect(ACROSS_REPOSITORIES, capabilityId);
        }}
      />
    );
  }
  if (current === null) {
    return (
      <EmptyState
        title="No repositories for this customer"
        description="Work is placed on a repository's code map. Add a repository under Org first."
      />
    );
  }
  if (!shown) {
    return (
      <p className="px-3.5 py-4 text-[13px] text-muted-foreground">
        {`${current.name} is not in the projects picked. Pick a repository above.`}
      </p>
    );
  }
  if (!areas.hasCodeMap) return <NoCodeMap name={current.name} />;
  const { filters, view, areaId, onSelect } = props;
  return (
    // Keyed by the repository: another one's tree starts from its own default fold.
    <Tree
      key={current.id}
      tree={areaTree(areas, keepWork(filters, areas, view))}
      refs={areas}
      repositoryName={current.name}
      areaId={areaId}
      open={wantedDone(filters) === null}
      onPick={(picked) => {
        onSelect(current.id, picked);
      }}
    />
  );
}

export function AreasView(props: AreasViewProps) {
  const { customerId, view, filters, repositoryId, areaId, revision, onSelect } = props;
  const productId = props.productId ?? null;
  const done = wantedDone(filters);
  const across = repositoryId === ACROSS_REPOSITORIES;
  const read = useInFlightAreas({
    customerId,
    productId,
    repositoryId,
    areaId,
    done,
    revision,
    across,
  });
  const { areas, answer } = read;
  const tabs = areas === null ? [] : repositoriesShown(areas.repositories, filters.projects, view);
  const current = areas?.repositories.find((repo) => repo.id === areas.repositoryId) ?? null;
  const shown = current !== null && tabs.some((repo) => repo.id === current.id);
  const answering = !across && areas?.hasCodeMap === true && current !== null && shown;

  let aside: ReactNode;
  if (across) {
    aside =
      areas !== null && areas.capabilities.length === 0 ? (
        <p className="px-3.5 py-4 text-[13px] text-muted-foreground">No capability yet.</p>
      ) : (
        <CapabilityAnswer
          answer={read.capabilityAnswer}
          keep={keepWork(filters, read.capabilityAnswer ?? NO_REFS, view)}
          open={done === null}
        />
      );
  } else if (answering) {
    aside = (
      <AreaAnswer
        answer={answer}
        goneArea={read.goneArea}
        keep={keepWork(filters, answer ?? areas, view)}
        open={done === null}
        names={new Map(areas.areas.map((area) => [area.id, area.name]))}
        onWhole={() => {
          onSelect(current.id, null);
        }}
      />
    );
  } else {
    aside = (
      <p className="px-3.5 py-4 text-[13px] text-muted-foreground">
        Pick a repository with a code map.
      </p>
    );
  }

  return (
    <div
      {...REGION_MARK}
      className={cn(
        FILL_REMAINING,
        'grid grid-cols-1 grid-rows-[minmax(0,1fr)_minmax(0,1fr)] gap-3.5 min-[1180px]:grid-cols-[minmax(0,1fr)_25rem] min-[1180px]:grid-rows-1',
      )}
    >
      <section
        aria-label="Functional areas"
        data-slot="areas-view"
        className="flex min-h-0 flex-col overflow-hidden rounded-lg border bg-card"
      >
        <div className="flex flex-wrap items-center gap-1 border-b px-3 py-2">
          <Tabs
            tabs={tabs}
            current={current}
            across={across}
            capabilities={areas === null ? null : areas.capabilities.length}
            onPick={(repo) => {
              onSelect(repo, null);
            }}
            onAcross={() => {
              onSelect(ACROSS_REPOSITORIES, null);
            }}
          />
          <Legend />
        </div>
        {read.unknownRepository && !across ? (
          <Banner tone="info" role="status" className="mx-3 mt-2 py-1.5 text-[13px]">
            {`The repository in the link is not this customer's; showing ${current?.name ?? 'the first'}.`}
          </Banner>
        ) : null}
        {read.failed === null ? null : (
          <Banner tone="warning" role="status" className="mx-3 mt-2 py-1.5 text-[13px]">
            {`The functional areas cannot be read right now: ${read.failed}`}
          </Banner>
        )}
        <div
          role="tabpanel"
          aria-label={across ? 'Across repositories' : (current?.name ?? 'Repository')}
          className="min-h-0 flex-1 overflow-auto"
        >
          <Body
            props={props}
            areas={areas}
            current={current}
            shown={shown}
            failed={read.failed !== null}
            across={across}
          />
        </div>
      </section>
      <aside aria-label="The answer" className="min-h-0 overflow-auto rounded-lg border bg-card">
        {aside}
      </aside>
    </div>
  );
}
