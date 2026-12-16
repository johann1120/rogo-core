'use client';

// An Epic's plan in the proposal (_plans/initiatives-and-epics/detailed-design-stage2.md,
// chunk 4f "An Epic's plan"): goals and non-goals, components, how they
// relate, entities, contracts across repositories, design decisions with
// their alternatives, quality, risks, rollout, and the implementation plan
// in waves. Each part takes comments like any other (`plan.<part>`). A
// component's functional area is named by its path in the repository's code
// map (`areaLabel`), not its id. At the top, the plan's high-level design, one
// click away (_plans/high-level-design/plan.md, 8.3), as the part
// `plan.highLevel`: a comment on it reaches the analyst, and a version that
// changed it says so.

import type { ProposalDraft } from '@rogo/api-schemas';
import type { ReactNode } from 'react';

import { HighLevelDesignDialog } from '@/change-requests/components/high-level-design/HighLevelDesignDialog';
import { fromEpicPlan } from '@/change-requests/components/high-level-design/view-model';
import { Brief } from '@/shared/components/ui/brief';
import { AGENT_VOICE } from '@/shared/lib/status';
import { cn } from '@/shared/lib/utils';

import type { AreaLabelOf } from './intake-areas';

export interface EpicPlanViewProps {
  readonly plan: NonNullable<ProposalDraft['epicPlan']>;
  readonly workItemRef: string;
  readonly part: (anchor: string, title: string, body: ReactNode) => ReactNode;
  readonly repositoryName: (id: string) => string;
  readonly areaLabel: AreaLabelOf;
  readonly titleOf: (key: string) => string;
  /**
   * Whether the high-level design heads the plan; false where the caller shows it already (a
   * rework's summary strip). True by default.
   */
  readonly withHighLevel?: boolean;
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

// The analyst's list: its summary — the first entry — as the line, the rest
// folded (`Brief`). `Facts` above stays for the plain lists (non-goals).
function Summarised({ items }: { readonly items: readonly string[] | undefined }) {
  if (items === undefined || items.length === 0) {
    return <p className="text-sm text-muted-foreground">None.</p>;
  }
  return <Brief items={items} className={cn('block text-sm', AGENT_VOICE)} />;
}

function Rows({ children }: { readonly children: ReactNode }) {
  return <ul className="flex flex-col gap-2 text-sm">{children}</ul>;
}

export function EpicPlanView({
  plan,
  workItemRef,
  part,
  repositoryName,
  areaLabel,
  titleOf,
  withHighLevel = true,
}: EpicPlanViewProps) {
  const components = plan.components ?? [];
  const name = (key: string): string => components.find((c) => c.key === key)?.name ?? key;
  // A proposal's waves hold its `C` keys: each named by its title.
  const highLevel = withHighLevel
    ? fromEpicPlan(plan.highLevel, plan, (key) => ({ label: key, title: titleOf(key) }), {
        areaLabel: (id, repositoryId) => areaLabel(repositoryId, id).path,
      })
    : null;

  return (
    <section
      aria-label="The Epic’s plan"
      className="flex flex-col gap-1 rounded-lg border bg-card p-2"
    >
      <div className="flex items-center gap-2 px-3 pt-2">
        <h3 className="text-sm font-semibold">{workItemRef}’s plan</h3>
        <span className="flex-1" />
        <span className="text-xs text-muted-foreground">
          Kept on the Epic once you approve; its change requests inherit its decisions and
          contracts.
        </span>
      </div>
      {highLevel === null
        ? null
        : part(
            'plan.highLevel',
            'High-level design',
            <div className="flex flex-wrap items-center gap-3">
              <p className="min-w-0 flex-1 text-sm">{highLevel.headline}</p>
              <HighLevelDesignDialog
                model={highLevel}
                title={`${workItemRef}’s high-level design`}
                className="shrink-0"
              />
            </div>,
          )}
      {part(
        'plan.goals',
        'Goals and non-goals',
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          <div>
            <h4 className="text-xs font-medium text-muted-foreground">Goals</h4>
            <Summarised items={plan.goals} />
          </div>
          <div>
            <h4 className="text-xs font-medium text-muted-foreground">Non-goals</h4>
            <Facts items={plan.nonGoals} />
          </div>
        </div>,
      )}
      {part(
        'plan.components',
        'Components',
        <Rows>
          {components.map((c) => (
            <li key={c.key} className="grid grid-cols-[9rem_minmax(0,1fr)_auto] gap-2">
              <span className="flex flex-col">
                <b>
                  {c.key} {c.name}
                </b>
                <span className="text-muted-foreground">
                  {c.change === 'new' ? 'New' : 'Changed'}
                </span>
              </span>
              <span className="flex flex-col">
                <span>{c.role}</span>
                <span
                  className="text-muted-foreground"
                  title={
                    c.functionalAreaId === undefined
                      ? undefined
                      : areaLabel(c.repositoryId, c.functionalAreaId).title
                  }
                >
                  {repositoryName(c.repositoryId)}
                  {c.functionalAreaId !== undefined &&
                    ` › ${areaLabel(c.repositoryId, c.functionalAreaId).path}`}
                </span>
              </span>
              <span className="text-muted-foreground">by {c.implementedBy.join(', ')}</span>
            </li>
          ))}
        </Rows>,
      )}
      {part(
        'plan.relations',
        'How they relate',
        <Rows>
          {(plan.relations ?? []).map((r) => (
            <li key={`${r.from}-${r.to}`}>
              <b>{name(r.from)}</b> → <b>{name(r.to)}</b>: {r.what}
            </li>
          ))}
        </Rows>,
      )}
      {part(
        'plan.entities',
        'Entities',
        <Rows>
          {(plan.entities ?? []).map((n) => (
            <li key={n.key} className="grid grid-cols-[9rem_minmax(0,1fr)] gap-2">
              <span className="flex flex-col">
                <b>{n.name}</b>
                <span className="text-muted-foreground">owned by {name(n.owner)}</span>
              </span>
              <span className="flex flex-col">
                <span>{n.meaning}</span>
                <span className="text-muted-foreground">{n.lifecycle}</span>
              </span>
            </li>
          ))}
        </Rows>,
      )}
      {part(
        'plan.contracts',
        'Contracts across repositories',
        <Rows>
          {(plan.contracts ?? []).map((t) => (
            <li key={t.key} className="grid grid-cols-[9rem_minmax(0,1fr)_auto] gap-2">
              <span className="flex flex-col">
                <b>{t.key}</b>
                <span className="text-muted-foreground">
                  {t.between.map((key) => name(key)).join(' and ')}
                </span>
              </span>
              <span>{t.what}</span>
              <span className="text-muted-foreground">honoured by {t.honouredBy.join(', ')}</span>
            </li>
          ))}
        </Rows>,
      )}
      {part(
        'plan.designDecisions',
        'Design decisions',
        <Rows>
          {(plan.designDecisions ?? []).map((d) => (
            <li key={d.key} className="grid grid-cols-[9rem_minmax(0,1fr)] gap-2">
              <span className="flex flex-col">
                <b>{d.key}</b>
                <span className="text-muted-foreground">binds {d.concerns.join(', ')}</span>
              </span>
              <span className="flex flex-col">
                <b>
                  {d.decision}: {d.chosen}
                </b>
                {d.alternatives.map((a) => (
                  <span key={a.option} className="text-muted-foreground">
                    Not {a.option}: {a.whyNot}
                  </span>
                ))}
              </span>
            </li>
          ))}
        </Rows>,
      )}
      {part(
        'plan.quality',
        'Quality',
        <Rows>
          {(
            [
              ['Security', plan.quality?.security],
              ['Operations', plan.quality?.operations],
              ['Cost', plan.quality?.cost],
            ] as const
          ).map(([label, items]) => (
            <li key={label} className="grid grid-cols-[9rem_minmax(0,1fr)] gap-2">
              <b>{label}</b>
              <Brief items={items ?? []} />
            </li>
          ))}
        </Rows>,
      )}
      {part(
        'plan.risks',
        'Risks',
        <Rows>
          {(plan.risks ?? []).map((r) => (
            <li key={r.risk} className="flex flex-col">
              <span>{r.risk}</span>
              <span className="text-muted-foreground">{r.mitigation}</span>
            </li>
          ))}
        </Rows>,
      )}
      {part('plan.rollout', 'Rollout and migration', <Summarised items={plan.rollout} />)}
      {part(
        'plan.waves',
        'Implementation plan',
        <Rows>
          {(plan.waves ?? []).map((wave, index) => (
            <li
              key={wave.changeRequests.join('-')}
              className="grid grid-cols-[9rem_minmax(0,1fr)] gap-2"
            >
              <b>Wave {index + 1}</b>
              <span className="flex flex-col">
                {wave.changeRequests.map((key) => (
                  <span key={key}>
                    <b>{key}</b> {titleOf(key)}
                  </span>
                ))}
                <span className="text-muted-foreground">
                  {wave.why}
                  {/* Approving an Epic starts nothing (functional-area-hierarchy 1.8): its
                      change requests stay drafts for the Dispatcher or a person to start. */}
                  {index === 0
                    ? ' Approving starts nothing: these stay drafts until the Dispatcher or a person starts them.'
                    : ' Waits for the wave before to merge.'}
                </span>
              </span>
            </li>
          ))}
        </Rows>,
      )}
    </section>
  );
}
