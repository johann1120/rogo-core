'use client';

// A proposed change request's card (_plans/initiatives-and-epics/detailed-design-stage2.md,
// chunk 4f): its key, repository and title (editable once submitted), the
// "Done when" lines it covers, what it comes after, on an Epic the
// components it implements and contracts it honours; and inside, its
// requirements (each with its source line and acceptance criteria), scope,
// functional areas (by name from the repository's code map, the path on
// hover: `areaLabel`), constraints and questions for design. With several,
// **Drop** asks the analyst for a version without it; each card opens on its
// own, the one of a single CR open.

import type { ProposalDraft } from '@rogo/api-schemas';
import type { ReactNode } from 'react';

import { Brief } from '@/shared/components/ui/brief';
import { Button } from '@/shared/components/ui/button';
import { Disclosure } from '@/shared/components/ui/disclosure';
import { Input } from '@/shared/components/ui/input';
import { Pill } from '@/shared/components/ui/pill';
import { areaRoleChip } from '@/shared/lib/status';

import type { AreaLabelOf } from './intake-areas';

type DraftCr = NonNullable<ProposalDraft['changeRequests']>[number];

export interface ProposedChangeRequestCardProps {
  readonly cr: DraftCr;
  readonly several: boolean;
  readonly title: string;
  readonly editableTitle: boolean;
  readonly onTitle: (key: string, title: string) => void;
  readonly repositoryName: (id: string) => string;
  readonly areaLabel: AreaLabelOf;
  readonly part: (anchor: string, title: string, body: ReactNode) => ReactNode;
  readonly plan: ProposalDraft['epicPlan'];
  readonly needs?: ProposalDraft['needs'];
  readonly onDrop?: (key: string) => Promise<void>;
}

function Facts({ items }: { readonly items: readonly string[] | undefined }) {
  if (items === undefined || items.length === 0) {
    return <p className="text-sm text-muted-foreground">None.</p>;
  }
  return (
    <ul className="flex list-disc flex-col gap-1 pl-5 text-sm">
      {items.map((item, index) => (
        <li key={`${String(index)}-${item}`}>{item}</li>
      ))}
    </ul>
  );
}

type DraftRequirement = NonNullable<DraftCr['requirements']>[number];

function sameRequirement(item: DraftRequirement, need: DraftRequirement) {
  return (
    item.id === need.id &&
    item.title === need.title &&
    item.type === need.type &&
    item.nfrCategory === need.nfrCategory &&
    item.statement.length === need.statement.length &&
    item.statement.every((line, index) => line === need.statement.at(index)) &&
    item.acceptanceCriteria.length === need.acceptanceCriteria.length &&
    item.acceptanceCriteria.every(({ id, criterion, shape }, index) => {
      const other = need.acceptanceCriteria.at(index);
      return id === other?.id && criterion === other.criterion && shape === other.shape;
    })
  );
}

function requirementNotes({
  items,
  needs,
}: {
  readonly items: readonly DraftRequirement[];
  readonly needs: ProposalDraft['needs'];
}) {
  return items
    .map((item) => {
      const match = needs?.find((need) => sameRequirement(item, need));
      const source = match && item.derivedFrom !== match.derivedFrom ? item.derivedFrom : undefined;
      const { currentBehavior, proposedBehavior, rationale } = item;
      if (match && !source && !currentBehavior && !proposedBehavior && !rationale) return null;
      return (
        <div key={item.id} className="flex flex-col gap-1 text-sm">
          {match ? <b>{item.id}</b> : <Requirements items={[item]} />}
          {source && <p>From {source}</p>}
          {currentBehavior && (
            <p>
              Today · {currentBehavior.description} <code>{currentBehavior.citation}</code>
            </p>
          )}
          {proposedBehavior && (
            <p>
              Proposed · {proposedBehavior.description} <code>{proposedBehavior.citation}</code>
            </p>
          )}
          {rationale && <p>{rationale}</p>}
        </div>
      );
    })
    .filter((row) => row !== null);
}

export function Requirements({ items }: { readonly items: readonly DraftRequirement[] }) {
  return (
    <ul className="flex flex-col gap-3 text-sm">
      {items.map((requirement) => (
        <li key={requirement.id} className="flex flex-col gap-1">
          <span className="flex items-center gap-2">
            <b>{requirement.id}</b>
            <span className="font-medium">{requirement.title}</span>
            {requirement.derivedFrom !== undefined && (
              <Pill className="bg-muted text-muted-foreground">from {requirement.derivedFrom}</Pill>
            )}
          </span>
          {/* The analyst's list: its summary as the line, the rest folded. */}
          <Brief items={requirement.statement} />
          <ul className="flex flex-col gap-0.5 pl-5 text-muted-foreground">
            {requirement.acceptanceCriteria.map((criterion) => (
              <li key={criterion.id}>
                <span className="font-mono text-xs">{criterion.id}</span> {criterion.criterion}
              </li>
            ))}
          </ul>
        </li>
      ))}
    </ul>
  );
}

// Inside a proposed change request: its requirements (each with its source line and acceptance
// criteria), scope, functional areas, constraints and questions for design. A rework's new and
// restated change requests show the same (stage 4, 9b).
export function ProposedChangeRequestDetails({
  cr,
  part,
  areaLabel,
  needs,
}: {
  readonly needs?: ProposalDraft['needs'];
  readonly cr: DraftCr;
  readonly part: (anchor: string, title: string, body: ReactNode) => ReactNode;
  readonly areaLabel: AreaLabelOf;
}) {
  const notes = requirementNotes({ items: cr.requirements ?? [], needs });
  return (
    <>
      {(needs === undefined || notes.length > 0) &&
        part(`${cr.key}.requirements`, 'Requirements', notes)}
      {part(
        `${cr.key}.scope`,
        'Scope',
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          <div>
            <h4 className="text-xs font-medium text-muted-foreground">In</h4>
            <Facts items={cr.scope?.in} />
          </div>
          <div>
            <h4 className="text-xs font-medium text-muted-foreground">Out</h4>
            <Facts items={cr.scope?.out} />
          </div>
        </div>,
      )}
      {part(
        `${cr.key}.areas`,
        'Functional areas',
        <ul className="flex flex-col gap-1 text-sm">
          {(cr.areas ?? []).map((area) => {
            const named = areaLabel(cr.repositoryId, area.area);
            return (
              <li key={area.area} className="flex items-start gap-2">
                <Pill className={areaRoleChip(area.role)} title={named.title}>
                  {named.label}
                </Pill>
                <span className="text-muted-foreground">{area.reason}</span>
              </li>
            );
          })}
        </ul>,
      )}
      {part(
        `${cr.key}.constraints`,
        (cr.openQuestions ?? []).length > 0
          ? 'Constraints and questions for design'
          : 'Constraints',
        <ul className="flex list-disc flex-col gap-1 pl-5 text-sm">
          {(cr.constraints ?? []).map((constraint) => (
            <li key={constraint.constraint}>
              {constraint.constraint} <Brief items={constraint.why} muted />
            </li>
          ))}
          {(cr.openQuestions ?? []).map((question) => (
            <li key={question.question}>
              {question.question}{' '}
              <span className="text-muted-foreground">For design; not blocking.</span>
            </li>
          ))}
          {(cr.constraints ?? []).length === 0 && (cr.openQuestions ?? []).length === 0 && (
            <li className="list-none text-muted-foreground">None.</li>
          )}
        </ul>,
      )}
    </>
  );
}

export function ProposedChangeRequestCard(props: ProposedChangeRequestCardProps) {
  const { cr, part, plan } = props;
  const implementsKeys = (plan?.components ?? [])
    .filter((component) => component.implementedBy.includes(cr.key))
    .map((component) => component.key);
  const honours = (plan?.contracts ?? [])
    .filter((contract) => contract.honouredBy.includes(cr.key))
    .map((contract) => contract.key);

  const header = (
    <span className="flex flex-wrap items-center gap-2 text-sm">
      <b>{cr.key}</b>
      {cr.repositoryId !== undefined && (
        <span className="text-muted-foreground">{props.repositoryName(cr.repositoryId)}</span>
      )}
      {props.editableTitle ? (
        <Input
          aria-label={`Title of ${cr.key}`}
          className="h-8 min-w-60 flex-1"
          value={props.title}
          onChange={(event) => {
            props.onTitle(cr.key, event.target.value);
          }}
          onClick={(event) => {
            event.stopPropagation();
          }}
        />
      ) : (
        <span className="font-medium">{props.title}</span>
      )}
      {(cr.covers ?? []).map((line) => (
        <Pill key={line} className="bg-muted text-muted-foreground">
          {line}
        </Pill>
      ))}
      {(cr.after ?? []).length > 0 && (
        <span className="text-muted-foreground">after {(cr.after ?? []).join(', ')}</span>
      )}
      {implementsKeys.length > 0 && (
        <span className="text-muted-foreground">
          implements {implementsKeys.join(', ')}
          {honours.length > 0 && `; honours ${honours.join(', ')}`}
        </span>
      )}
    </span>
  );

  const body = (
    <div className="flex flex-col gap-1">
      {props.needs === undefined ? (
        <ProposedChangeRequestDetails cr={cr} part={part} areaLabel={props.areaLabel} />
      ) : (
        part(`${cr.key}.requirements`, 'What you need', <Requirements items={props.needs} />)
      )}
      {props.onDrop !== undefined && (
        <div className="flex justify-end px-3">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => {
              void props.onDrop?.(cr.key);
            }}
          >
            Drop {cr.key}
          </Button>
        </div>
      )}
    </div>
  );

  return (
    <article aria-label={`${cr.key} ${props.title}`} className="rounded-lg border bg-card p-2">
      {props.several ? (
        <Disclosure summary={header}>{body}</Disclosure>
      ) : (
        <div className="flex flex-col gap-2">
          <div className="px-3 pt-2">{header}</div>
          {body}
        </div>
      )}
    </article>
  );
}
