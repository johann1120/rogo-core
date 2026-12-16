'use client';

// The answer (_plans/initiatives-and-epics/detailed-design-stage3.md, 6d "The
// Functional areas view"), in the right column: "What open work touches
// Orchestration in rogo-mvp, and the 1 area under it"; one sentence of
// counts; the work items that target it, each with its status and the areas
// it targets it through; the change requests that changed it, with the files
// per area, not declared marked; those that declared it and have not changed
// it yet. For the whole repository, also the change requests whose files no
// area claims. The filters narrow it as they narrow the tree (`KeepWork`).
//
// `CapabilityAnswer` asks the same of a capability (stage 4, 10): every member
// and everything under one, in every repository, as one answer; each
// functional area named with its repository.

import type {
  AreaChangeRequestRef,
  InFlightAreaAnswer,
  InFlightCapabilityAnswer,
} from '@rogo/api-schemas';
import { countOf } from '@rogo/api-schemas/primitives';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { changeRequestHref } from '@/change-requests/components/ChangeRequestRef';
import { StateMark } from '@/dispatch/components/in-flight/StateMark';
import { Button } from '@/shared/components/ui/button';
import { EmptyState } from '@/shared/components/ui/empty-state';
import { formatStamp } from '@/shared/lib/formatDuration';
import { IN_FLIGHT_STATE, WORK_ITEM_STATUS } from '@/shared/lib/status';
import { cn } from '@/shared/lib/utils';
import { StatusIcon } from '@/work-tracking/components/work-items/StatusIcon';
import { WorkItemRef } from '@/work-tracking/components/work-items/WorkItemRef';
import {
  answerLists,
  answerQuestion,
  answerSummary,
  capabilityAreaNames,
  capabilityLists,
  capabilityQuestion,
  type KeepWork,
  type PlacedArea,
} from './areasModel';

export interface AreaAnswerProps {
  readonly answer: InFlightAreaAnswer | null;
  /** The link's area is no longer in the code map. */
  readonly goneArea: { readonly areaId: string; readonly refreshedAt: string | null } | null;
  readonly keep: KeepWork;
  /** Open work only: finished work was not asked for. */
  readonly open: boolean;
  /** The code map's names by area id: the answer names only its own path. */
  readonly names: ReadonlyMap<string, string>;
  /** Show the whole repository instead. */
  readonly onWhole: () => void;
}

function Section({ title, children }: { readonly title: string; readonly children: ReactNode }) {
  return (
    <section aria-label={title}>
      <h3 className="mb-1.5 text-xs font-medium text-muted-foreground">{title}</h3>
      <ul className="flex flex-col overflow-hidden rounded-md border">{children}</ul>
    </section>
  );
}

function Item({ children }: { readonly children: ReactNode }) {
  return (
    <li className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2 gap-y-1 border-t px-2.5 py-2 text-[13px] first:border-t-0">
      {children}
    </li>
  );
}

function ChangeRequestLink({ cr }: { readonly cr: AreaChangeRequestRef | undefined }) {
  if (cr === undefined) return <span className="text-muted-foreground">a change request</span>;
  return (
    <Link
      href={changeRequestHref(cr.id)}
      className="group inline-flex min-w-0 items-center gap-1.5 rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
    >
      <span className="shrink-0 font-mono text-xs text-muted-foreground">{cr.displayNumber}</span>{' '}
      <span className="min-w-0 truncate group-hover:underline">{cr.title}</span>
    </Link>
  );
}

function StateWords({ cr }: { readonly cr: AreaChangeRequestRef | undefined }) {
  if (cr === undefined) return null;
  const look = IN_FLIGHT_STATE[cr.state];
  return (
    <span className={cn('inline-flex items-center gap-1.5 text-xs whitespace-nowrap', look.words)}>
      <StateMark state={cr.state} size="sm" still />
      {look.label}
    </span>
  );
}

function Through({
  ids,
  own,
  names,
}: {
  readonly ids: readonly string[];
  /** The area asked about: through itself says nothing. */
  readonly own: string | null;
  readonly names: ReadonlyMap<string, string>;
}) {
  if (ids.every((id) => id === own)) return null;
  return (
    <span className="col-span-full text-xs text-muted-foreground">
      {`through ${ids.map((id) => names.get(id) ?? id).join(', ')}`}
    </span>
  );
}

function Gone({
  goneArea,
  onWhole,
}: Pick<AreaAnswerProps, 'onWhole'> & {
  readonly goneArea: NonNullable<AreaAnswerProps['goneArea']>;
}) {
  const read =
    goneArea.refreshedAt === null ? '' : ` The map was read ${formatStamp(goneArea.refreshedAt)}.`;
  return (
    <EmptyState
      className="px-3.5 py-6"
      title={`${goneArea.areaId} is no longer in the code map`}
      description={`It may have been renamed, split or removed.${read}`}
      actions={
        <Button type="button" variant="outline" size="sm" onClick={onWhole}>
          Show the whole repository
        </Button>
      }
    />
  );
}

export function AreaAnswer({ answer, goneArea, keep, open, names, onWhole }: AreaAnswerProps) {
  if (goneArea !== null) return <Gone goneArea={goneArea} onWhole={onWhole} />;
  if (answer === null) {
    return <p className="px-3.5 py-4 text-[13px] text-muted-foreground">Reading the answer…</p>;
  }
  const lists = answerLists(answer, keep);
  const question = answerQuestion(answer);
  const changedIds = new Set(lists.changed.map((c) => c.id));
  const undeclaredAny = lists.changed.some((c) => c.files.some((f) => f.undeclared));
  const areaNames = new Map([
    ...names,
    ...[...answer.path, ...answer.under].map((area) => [area.id, area.name] as const),
  ]);
  const own = answer.area?.id ?? null;

  return (
    <div data-slot="area-answer" className="flex flex-col gap-4 p-3.5">
      <div>
        <div className="text-xs text-muted-foreground">
          {open ? 'What open work touches' : 'What work touches'}
        </div>
        <h2 className="text-base leading-snug font-semibold">{question.subject}</h2>
        <div className="text-xs text-muted-foreground">{question.where}</div>
      </div>
      <p className="text-[13px] text-muted-foreground">{answerSummary(lists, open)}</p>
      {lists.targets.length === 0 ? null : (
        <Section title="Work items that target it">
          {lists.targets.map((target) => {
            const item = answer.workItems[target.id];
            return (
              <Item key={target.id}>
                <WorkItemRef item={item} />
                {item === undefined ? null : (
                  <span className="inline-flex items-center gap-1.5 text-xs whitespace-nowrap text-muted-foreground">
                    <StatusIcon status={item.status} size={12} />
                    {WORK_ITEM_STATUS[item.status].label}
                  </span>
                )}
                <Through ids={target.through} own={own} names={areaNames} />
              </Item>
            );
          })}
        </Section>
      )}
      {lists.changed.length === 0 ? null : (
        <Section title="Change requests that changed it">
          {lists.changed.map((change) => {
            const cr = answer.changeRequests[change.id];
            return (
              <Item key={change.id}>
                <ChangeRequestLink cr={cr} />
                <StateWords cr={cr} />
                <span className="col-span-full flex flex-wrap items-center gap-1">
                  {change.files.map((file) => (
                    <span
                      key={file.areaId}
                      data-undeclared={file.undeclared ? true : undefined}
                      title={file.undeclared ? 'Changed, but not declared' : undefined}
                      className={cn(
                        'inline-flex h-5.5 items-center gap-1 rounded-sm px-1.5 text-xs whitespace-nowrap',
                        file.undeclared ? 'bg-warning/10 text-warning' : 'bg-muted',
                      )}
                    >
                      {areaNames.get(file.areaId) ?? file.areaId}
                      <span
                        className={cn('tabular-nums', !file.undeclared && 'text-muted-foreground')}
                      >
                        {countOf(file.files, 'file')}
                      </span>
                    </span>
                  ))}
                  {change.files.some((file) => file.undeclared) ? (
                    <span className="text-xs text-muted-foreground">not declared</span>
                  ) : null}
                </span>
              </Item>
            );
          })}
        </Section>
      )}
      {lists.declared.length === 0 ? null : (
        <Section title="Change requests that declared it, nothing committed here yet">
          {lists.declared.map((declared) => {
            const cr = answer.changeRequests[declared.id];
            return (
              <Item key={declared.id}>
                <ChangeRequestLink cr={cr} />
                <StateWords cr={cr} />
                <Through ids={declared.through} own={own} names={areaNames} />
              </Item>
            );
          })}
        </Section>
      )}
      {lists.unclaimed.length === 0 ? null : (
        <Section title="Changed files no functional area claims">
          {lists.unclaimed.map((entry) => {
            const cr = answer.changeRequests[entry.id];
            return (
              <Item key={entry.id}>
                <ChangeRequestLink cr={cr} />
                <span className="text-xs whitespace-nowrap text-muted-foreground tabular-nums">
                  {changedIds.has(entry.id)
                    ? `and ${countOf(entry.files, 'file')}`
                    : countOf(entry.files, 'file')}
                </span>
              </Item>
            );
          })}
        </Section>
      )}
      {undeclaredAny ? (
        <p className="text-xs text-muted-foreground">
          Amber: changed without declaring the functional area. A fact, not a finding.
        </p>
      ) : null}
      {answer.area === null ? null : (
        <Button
          type="button"
          variant="link"
          size="sm"
          className="h-auto self-start p-0"
          onClick={onWhole}
        >
          {`Everything in ${answer.repositoryName}`}
        </Button>
      )}
    </div>
  );
}

export interface CapabilityAnswerProps {
  readonly answer: InFlightCapabilityAnswer | null;
  readonly keep: KeepWork;
  /** Open work only: finished work was not asked for. */
  readonly open: boolean;
}

function FileChip({
  name,
  files: count,
  undeclared,
}: {
  readonly name: string;
  readonly files: number;
  readonly undeclared: boolean;
}) {
  return (
    <span
      data-undeclared={undeclared ? true : undefined}
      title={undeclared ? 'Changed, but not declared' : undefined}
      className={cn(
        'inline-flex h-5.5 items-center gap-1 rounded-sm px-1.5 text-xs whitespace-nowrap',
        undeclared ? 'bg-warning/10 text-warning' : 'bg-muted',
      )}
    >
      {name}
      <span className={cn('tabular-nums', !undeclared && 'text-muted-foreground')}>
        {countOf(count, 'file')}
      </span>
    </span>
  );
}

export function CapabilityAnswer({ answer, keep, open }: CapabilityAnswerProps) {
  if (answer === null) {
    return <p className="px-3.5 py-4 text-[13px] text-muted-foreground">Reading the answer…</p>;
  }
  const lists = capabilityLists(answer, keep);
  const question = capabilityQuestion(answer);
  const names = capabilityAreaNames(answer);
  const repositories = new Map(answer.members.map((m) => [m.repositoryId, m.repositoryName]));
  const repositoryName = (id: string | undefined): string =>
    (id === undefined ? undefined : repositories.get(id)) ?? 'another repository';
  const nameOf = (area: PlacedArea): string =>
    names.get(`${area.repositoryId}:${area.areaId}`) ?? area.areaId;
  const where = (through: readonly PlacedArea[]): string =>
    [
      ...new Set(through.map((area) => `${nameOf(area)} in ${repositoryName(area.repositoryId)}`)),
    ].join(', ');
  const undeclaredAny = lists.changed.some((c) => c.files.some((f) => f.undeclared));

  return (
    <div data-slot="capability-answer" className="flex flex-col gap-4 p-3.5">
      <div>
        <div className="text-xs text-muted-foreground">
          {open ? 'What open work touches' : 'What work touches'}
        </div>
        <h2 className="text-base leading-snug font-semibold">{question.subject}</h2>
        <div className="text-xs text-muted-foreground">{question.where}</div>
      </div>
      <p className="text-[13px] text-muted-foreground">{answerSummary(lists, open)}</p>
      {lists.targets.length === 0 ? null : (
        <Section title="Work items that target it">
          {lists.targets.map((target) => {
            const item = answer.workItems[target.id];
            return (
              <Item key={target.id}>
                <WorkItemRef item={item} />
                {item === undefined ? null : (
                  <span className="inline-flex items-center gap-1.5 text-xs whitespace-nowrap text-muted-foreground">
                    <StatusIcon status={item.status} size={12} />
                    {WORK_ITEM_STATUS[item.status].label}
                  </span>
                )}
                <span className="col-span-full text-xs text-muted-foreground">
                  {`through ${where(target.through)}`}
                </span>
              </Item>
            );
          })}
        </Section>
      )}
      {lists.changed.length === 0 ? null : (
        <Section title="Change requests that changed it">
          {lists.changed.map((change) => {
            const cr = answer.changeRequests[change.id];
            return (
              <Item key={change.id}>
                <ChangeRequestLink cr={cr} />
                <StateWords cr={cr} />
                <span className="col-span-full flex flex-wrap items-center gap-1">
                  {change.files.map((file) => (
                    <FileChip
                      key={`${file.repositoryId}:${file.areaId}`}
                      name={nameOf(file)}
                      files={file.files}
                      undeclared={file.undeclared}
                    />
                  ))}
                  <span className="text-xs text-muted-foreground">
                    {repositoryName(cr?.repositoryId ?? change.files[0]?.repositoryId)}
                  </span>
                </span>
              </Item>
            );
          })}
        </Section>
      )}
      {lists.declared.length === 0 ? null : (
        <Section title="Change requests that declared it, nothing committed here yet">
          {lists.declared.map((declared) => {
            const cr = answer.changeRequests[declared.id];
            return (
              <Item key={declared.id}>
                <ChangeRequestLink cr={cr} />
                <StateWords cr={cr} />
                <span className="col-span-full text-xs text-muted-foreground">
                  {repositoryName(cr?.repositoryId ?? declared.through[0]?.repositoryId)}
                </span>
              </Item>
            );
          })}
        </Section>
      )}
      {undeclaredAny ? (
        <p className="text-xs text-muted-foreground">
          Amber: changed without declaring the functional area. A fact, not a finding.
        </p>
      ) : null}
    </div>
  );
}
