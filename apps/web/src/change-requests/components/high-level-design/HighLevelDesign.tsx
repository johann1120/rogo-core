'use client';

// The high-level design, on one page (_plans/high-level-design/plan.md, 7.4):
// the change profile as chips, the headline, goals and non-goals as
// one-liners, the views in the model's order (each under its `why`),
// decisions and risks as one-liners, and an Epic's waves. Everything but the
// profile, headline and views comes from the parent (`view-model.ts`).

import type { HighLevelDesignView } from '@rogo/api-schemas';
import type { ReactNode } from 'react';

import { Pill } from '@/shared/components/ui/pill';
import { AGENT_VOICE } from '@/shared/lib/status';
import { cn } from '@/shared/lib/utils';

import { BeforeAfter } from './BeforeAfter';
import { ChangeMap } from './ChangeMap';
import { Contract } from './Contract';
import { DataShape } from './DataShape';
import { FlowLanes } from './FlowLanes';
import { Lifecycle } from './Lifecycle';
import { MermaidView } from './MermaidView';
import type { HighLevelDesignModel, HldComponent, HldOneLiner } from './view-model';
import { WaveStrip } from './WaveStrip';
import { Wireframe } from './Wireframe';

const KIND_LABEL: Record<HighLevelDesignView['kind'], string> = {
  wireframe: 'Wireframe',
  before_after: 'Before and after',
  change_map: 'Change map',
  flow: 'Flow',
  lifecycle: 'Lifecycle',
  data_shape: 'Data shape',
  contract: 'Contract',
  mermaid: 'Diagram',
};

function ViewBody({
  view,
  components,
}: {
  readonly view: HighLevelDesignView;
  readonly components: ReadonlyMap<string, HldComponent>;
}): ReactNode {
  switch (view.kind) {
    case 'wireframe': {
      return <Wireframe view={view} />;
    }
    case 'before_after': {
      return <BeforeAfter view={view} />;
    }
    case 'change_map': {
      return <ChangeMap view={view} components={components} />;
    }
    case 'flow': {
      return <FlowLanes view={view} components={components} />;
    }
    case 'lifecycle': {
      return <Lifecycle view={view} />;
    }
    case 'data_shape': {
      return <DataShape view={view} />;
    }
    case 'contract': {
      return <Contract view={view} components={components} />;
    }
    case 'mermaid': {
      return (
        <div className="flex flex-col gap-2">
          <p className="text-[13px] font-medium">{view.shows}</p>
          <MermaidView source={view.mermaid} label={view.shows} />
        </div>
      );
    }
  }
}

function Lines({
  title,
  items,
}: {
  readonly title: string;
  readonly items: readonly HldOneLiner[];
}) {
  if (items.length === 0) return null;
  return (
    <section aria-label={title} className="flex min-w-0 flex-col gap-1">
      <h3 className="text-[11px] font-medium tracking-wide text-muted-foreground uppercase">
        {title}
      </h3>
      <ul className="flex flex-col gap-0.5 text-[13px]">
        {items.map((item, index) => (
          <li
            // biome-ignore lint/suspicious/noArrayIndexKey: a line is its place in the list
            key={index}
            className="truncate"
            title={item.detail === null ? item.text : `${item.text}\n${item.detail}`}
          >
            {item.text}
            {item.detail === null ? null : (
              <span className="text-muted-foreground">{` — ${item.detail}`}</span>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

function plain(items: readonly string[]): readonly HldOneLiner[] {
  return items.map((text) => ({ text, detail: null }));
}

export function HighLevelDesign({ model }: { readonly model: HighLevelDesignModel }) {
  return (
    <article aria-label="High-level design" className="flex flex-col gap-6">
      <header className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center gap-1.5" data-testid="hld-profile">
          <Pill className="bg-secondary text-secondary-foreground">{model.profile.shape}</Pill>
          <Pill className="bg-secondary text-secondary-foreground">{model.profile.scale}</Pill>
        </div>
        <p className={cn('max-w-[70ch] text-base leading-relaxed', AGENT_VOICE)}>
          {model.headline}
        </p>
      </header>

      {model.goals.length + model.nonGoals.length === 0 ? null : (
        <div className="grid gap-4 sm:grid-cols-2">
          <Lines title="Goals" items={plain(model.goals)} />
          <Lines title="Non-goals" items={plain(model.nonGoals)} />
        </div>
      )}

      {model.views.map((view, index) => (
        <section
          // biome-ignore lint/suspicious/noArrayIndexKey: views keep the model's order
          key={index}
          aria-label={view.title}
          data-view-kind={view.kind}
          className="flex min-w-0 flex-col gap-3 border-t pt-4"
        >
          <header className="flex flex-col gap-0.5">
            <span className="text-[11px] font-medium tracking-wide text-muted-foreground uppercase">
              {KIND_LABEL[view.kind]}
            </span>
            <h3 className="text-sm font-semibold">{view.title}</h3>
            <p className="text-[13px] text-muted-foreground">{view.why}</p>
          </header>
          <ViewBody view={view} components={model.components} />
        </section>
      ))}

      {model.waves === null || model.waves.length === 0 ? null : (
        <section aria-label="Waves" className="flex flex-col gap-2 border-t pt-4">
          <h3 className="text-[11px] font-medium tracking-wide text-muted-foreground uppercase">
            Waves
          </h3>
          <WaveStrip waves={model.waves} />
        </section>
      )}

      {model.decisions.length + model.risks.length === 0 ? null : (
        <div className="grid gap-4 border-t pt-4 sm:grid-cols-2">
          <Lines title="Decisions" items={model.decisions} />
          <Lines title="Risks" items={model.risks} />
        </div>
      )}
    </article>
  );
}
