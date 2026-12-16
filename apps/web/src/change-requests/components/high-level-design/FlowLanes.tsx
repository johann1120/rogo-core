// `flow`: one scenario as numbered steps across lanes. Each actor (one of the
// parent's components, or an outside party by name) is a lane, left to right;
// each step is an arrow from its lane to the next one's, under what passes.

import type { HighLevelDesignViewOf } from '@rogo/api-schemas';

import { changeState, changeStyle } from '@/shared/lib/status';
import { cn } from '@/shared/lib/utils';

import { ChangePill, PartyLabel } from './parts';
import { type HldComponent, partyName } from './view-model';

type View = HighLevelDesignViewOf<'flow'>;

export function FlowLanes({
  view,
  components,
}: {
  readonly view: View;
  readonly components: ReadonlyMap<string, HldComponent>;
}) {
  // A step naming a party the actors leave out still gets a lane, at the end.
  const lanes = [...view.actors];
  for (const step of view.steps) {
    for (const party of [step.from, step.to]) if (!lanes.includes(party)) lanes.push(party);
  }
  const columns = `2rem repeat(${String(lanes.length)}, minmax(7rem, 1fr))`;
  return (
    <div className="overflow-x-auto">
      <div className="grid min-w-fit gap-x-2 text-[13px]" style={{ gridTemplateColumns: columns }}>
        <span />
        {lanes.map((party) => {
          const { name, component } = partyName(party, components);
          return (
            <div
              key={party}
              data-testid="flow-lane"
              className="flex justify-center rounded-md border bg-card px-2 py-1.5 font-medium"
            >
              <PartyLabel name={name} component={component} />
            </div>
          );
        })}
        {view.steps.map((step, index) => {
          const from = lanes.indexOf(step.from);
          const to = lanes.indexOf(step.to);
          const first = Math.min(from, to);
          const span = Math.abs(to - from) + 1;
          const state = changeState(step.change);
          const leftward = to < from;
          const row = index + 2;
          return [
            <span
              key={`n${String(index)}`}
              className="pt-3 text-right font-mono text-[11px] text-muted-foreground"
              style={{ gridRow: row, gridColumn: 1 }}
            >
              {`${String(index + 1)}.`}
            </span>,
            ...lanes.map((party, lane) => (
              <span
                key={`${party}-${String(index)}`}
                aria-hidden="true"
                className="flex justify-center"
                style={{ gridRow: row, gridColumn: lane + 2 }}
              >
                <span className="w-px bg-border" />
              </span>
            )),
            <div
              key={`s${String(index)}`}
              data-testid="flow-step"
              data-change={state}
              className="z-10 flex min-w-0 flex-col gap-0.5 py-1.5"
              style={{
                gridRow: row,
                gridColumn: `${String(first + 2)} / span ${String(span)}`,
                marginInline: span === 1 ? undefined : `calc(50% / ${String(span)})`,
              }}
            >
              <span className="flex min-w-0 items-baseline justify-center gap-1.5 bg-background/80 px-1">
                <span className="truncate" title={step.what}>
                  {step.what}
                </span>
                <ChangePill change={step.change} />
              </span>
              <span className={cn('flex items-center', changeStyle(state).text)}>
                {span === 1 ? (
                  <span className="mx-auto text-xs" aria-hidden="true">
                    ↺
                  </span>
                ) : (
                  <>
                    {leftward ? <span aria-hidden="true">◀</span> : null}
                    <span
                      aria-hidden="true"
                      className={cn('h-0 flex-1 border-t-2', changeStyle(state).border)}
                    />
                    {leftward ? null : <span aria-hidden="true">▶</span>}
                  </>
                )}
                <span className="sr-only">
                  {`${partyName(step.from, components).name} to ${partyName(step.to, components).name}`}
                </span>
              </span>
            </div>,
          ];
        })}
      </div>
    </div>
  );
}
