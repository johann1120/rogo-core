// The pictures a Summary can draw of a step's result (digest.ts's Visual): the depth scale, the
// high-level design (wireframe, flow, before → after, parts by area), the files, the files by
// area, the phase track, the checks and the dots. Before a step runs the same picture is drawn
// greyed from what is expected.

import { MermaidBlock } from '@/change-requests/components/design-review/MermaidBlock';
import { Pill } from '@/shared/components/ui/pill';
import { evidenceCheckChip } from '@/shared/lib/status';
import { cn } from '@/shared/lib/utils';
import { OpenThing } from './blocks';
import type { DesignView, Visual, WireRegion } from './digest';

// ── what a change looks like ──────────────────────────────────────────────────────────────

interface ChangeLook {
  readonly bar: string;
  readonly ring: string;
  readonly text: string;
  readonly word: string;
}

const CHANGE: ReadonlyMap<string, ChangeLook> = new Map([
  [
    'added',
    { bar: 'border-success', ring: 'ring-success/60', text: 'text-success', word: 'added' },
  ],
  [
    'removed',
    {
      bar: 'border-destructive',
      ring: 'ring-destructive/60',
      text: 'text-destructive',
      word: 'removed',
    },
  ],
  [
    'changed',
    { bar: 'border-warning', ring: 'ring-warning/60', text: 'text-warning', word: 'changed' },
  ],
  [
    'modified',
    { bar: 'border-warning', ring: 'ring-warning/60', text: 'text-warning', word: 'changed' },
  ],
]);

// A flow step's arrow: new is success, changed is warning, the rest is quiet.
function flowTone(change: string): { readonly line: string; readonly text: string } {
  if (change === 'new' || change === 'added') {
    return { line: 'border-success', text: 'text-success' };
  }
  if (change === 'changed') return { line: 'border-warning', text: 'text-warning' };
  return { line: 'border-border', text: 'text-muted-foreground' };
}

const OP: ReadonlyMap<string, { readonly mark: string; readonly cls: string }> = new Map([
  ['add', { mark: 'A', cls: 'text-success' }],
  ['modify', { mark: 'M', cls: 'text-warning' }],
  ['delete', { mark: 'D', cls: 'text-destructive' }],
]);

// A check's result as the evidence check chips name it (`status.ts`).
function checkState(ok: boolean | null): 'passed' | 'failed' | 'not_checked' {
  if (ok === true) return 'passed';
  if (ok === false) return 'failed';
  return 'not_checked';
}

function checkMark(ok: boolean | null): string {
  if (ok === true) return '✓ ';
  if (ok === false) return '✕ ';
  return '○ ';
}

const plural = (k: number, one: string, many = `${one}s`): string => (k === 1 ? one : many);

// ── the design: before → after, wireframes, flows ─────────────────────────────────────────

function BeforeAfterRows({
  elements,
}: {
  readonly elements: Extract<DesignView, { kind: 'before_after' }>['elements'];
}) {
  const moved = elements.filter((e) => e.change !== 'unchanged');
  const kept = elements.length - moved.length;
  return (
    <>
      <div className="grid grid-cols-[1fr_auto_1fr] items-stretch gap-3">
        <div className="flex flex-col gap-1.5 rounded-lg border bg-background p-3">
          <span className="text-[11px] font-medium tracking-wide text-muted-foreground uppercase">
            Before
          </span>
          {moved.map((e) => (
            <div key={e.element} className="flex flex-col rounded-md bg-muted/50 px-2.5 py-1.5">
              <span className="text-[11px] text-muted-foreground">{e.element}</span>
              <span
                className={cn(
                  'text-sm',
                  e.change === 'removed' && 'text-destructive line-through',
                  e.before === '' && 'text-muted-foreground italic',
                )}
              >
                {e.before === '' ? 'nothing' : e.before}
              </span>
            </div>
          ))}
        </div>
        <span aria-hidden className="self-center text-xl text-muted-foreground">
          →
        </span>
        <div className="flex flex-col gap-1.5 rounded-lg border bg-background p-3">
          <span className="text-[11px] font-medium tracking-wide text-muted-foreground uppercase">
            After
          </span>
          {moved.map((e) => {
            const look = CHANGE.get(e.change);
            return (
              <div
                key={e.element}
                className={cn(
                  'flex flex-col rounded-md border-l-4 bg-card px-2.5 py-1.5 shadow-sm',
                  look?.bar,
                )}
              >
                <span className="flex justify-between gap-2 text-[11px] text-muted-foreground">
                  {e.element}
                  <span className={look?.text}>{look?.word ?? e.change}</span>
                </span>
                <span
                  className={cn(
                    'text-sm font-medium',
                    e.change === 'removed' && 'text-muted-foreground italic',
                  )}
                >
                  {e.change === 'removed' ? 'gone' : e.after}
                </span>
              </div>
            );
          })}
        </div>
      </div>
      {kept > 0 && (
        <span className="text-xs text-muted-foreground">
          {kept} more {plural(kept, 'part stays', 'parts stay')} as{' '}
          {plural(kept, 'it is', 'they are')}.
        </span>
      )}
    </>
  );
}

type WireItemRow = WireRegion['items'][number];

// One control of a drawn screen, as the control it is.
function WireControl({ item }: { readonly item: WireItemRow }) {
  switch (item.type) {
    case 'heading': {
      return <span className="text-sm font-semibold">{item.label}</span>;
    }
    case 'chip': {
      return (
        <span className="w-fit rounded-full bg-muted px-2 py-0.5 text-[11px]">{item.label}</span>
      );
    }
    case 'button': {
      return (
        <span className="w-fit rounded-md border px-2.5 py-1 text-xs font-medium">
          {item.label}
        </span>
      );
    }
    case 'link': {
      return <span className="text-xs text-info underline">{item.label}</span>;
    }
    default: {
      return <span className="text-xs text-muted-foreground">{item.label}</span>;
    }
  }
}

// What changed is outlined in its change's colour; what didn't is quiet.
function WireItem({ item }: { readonly item: WireItemRow }) {
  const look = CHANGE.get(item.change);
  return (
    <span
      className={cn(
        'flex flex-col gap-0.5',
        item.change === 'removed' && 'line-through opacity-60',
      )}
    >
      <span
        className={cn(
          'w-fit',
          look !== undefined && 'rounded px-1 ring-2 ring-offset-1 ring-offset-card',
          look?.ring,
        )}
      >
        <WireControl item={item} />
      </span>
      {item.note !== null && item.change !== 'unchanged' && (
        <span className={cn('text-[10px]', look?.text)}>{item.note}</span>
      )}
    </span>
  );
}

// A screen, drawn as boxes: each region a box, its items as the controls they are.
function Screen({
  title,
  regions,
}: {
  readonly title: string;
  readonly regions: readonly WireRegion[];
}) {
  return (
    <div className="flex flex-col gap-2">
      <span className="text-[11px] font-medium tracking-wide text-muted-foreground uppercase">
        {title}
      </span>
      <div className="flex flex-col gap-2 rounded-lg border-2 bg-card p-3 shadow-sm">
        {regions.map((r) => (
          <div
            key={r.label}
            className={cn(
              'flex flex-col gap-1.5 rounded-md border border-dashed p-2',
              r.change !== 'unchanged' && CHANGE.get(r.change)?.bar,
              r.change !== 'unchanged' && 'border-l-4 border-solid',
            )}
          >
            <span className="text-[10px] text-muted-foreground">{r.label}</span>
            <div
              className={cn('flex gap-2', r.layout === 'row' ? 'flex-row flex-wrap' : 'flex-col')}
            >
              {r.items.map((it, i) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: a region's items are a fixed, ordered list
                <WireItem key={i} item={it} />
              ))}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

function Wireframes({
  before,
  after,
}: {
  readonly before: readonly WireRegion[];
  readonly after: readonly WireRegion[];
}) {
  return (
    <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-3">
      <Screen title="Before" regions={before} />
      <span aria-hidden className="text-xl text-muted-foreground">
        →
      </span>
      <Screen title="After" regions={after} />
    </div>
  );
}

type FlowStep = Extract<DesignView, { kind: 'flow' }>['steps'][number];

function FlowArrow({
  from,
  to,
  change,
}: {
  readonly from: number;
  readonly to: number;
  readonly change: string;
}) {
  const tone = flowTone(change);
  if (from === to) return <span className={cn('text-xs', tone.text)}>↺</span>;
  const forward = to > from;
  return (
    <span className={cn('relative h-0 w-[calc(100%-2rem)] border-t-2', tone.line)}>
      <span
        className={cn('absolute -top-[9px] text-xs', forward ? '-right-1' : '-left-1', tone.text)}
      >
        {forward ? '▶' : '◀'}
      </span>
    </span>
  );
}

// Who talks to whom, in order: one column per actor, one row per message, the arrow drawn from
// the sender's column to the receiver's.
function Flow({
  actors,
  steps,
}: {
  readonly actors: readonly string[];
  readonly steps: readonly FlowStep[];
}) {
  const col = (a: string): number => Math.max(0, actors.indexOf(a));
  const cols = `repeat(${String(actors.length)}, minmax(0, 1fr))`;
  return (
    <div className="flex flex-col gap-1 rounded-lg border bg-background p-3">
      <div className="grid gap-2" style={{ gridTemplateColumns: cols }}>
        {actors.map((a) => (
          <span
            key={a}
            className="rounded-md border-l-4 border-accent bg-card px-2 py-1.5 text-center text-xs font-semibold shadow-sm"
          >
            {a}
          </span>
        ))}
      </div>
      {steps.map((st, i) => {
        const from = col(st.from);
        const to = col(st.to);
        const lo = Math.min(from, to);
        const hi = Math.max(from, to);
        return (
          // biome-ignore lint/suspicious/noArrayIndexKey: a flow's steps are a fixed, ordered list
          <div key={i} className="grid gap-2 py-1" style={{ gridTemplateColumns: cols }}>
            <div
              className="flex flex-col items-center gap-0.5"
              style={{ gridColumn: `${String(lo + 1)} / ${String(hi + 2)}` }}
            >
              <span className="text-center text-[11px] leading-snug">{st.what}</span>
              <FlowArrow from={from} to={to} change={st.change} />
            </div>
          </div>
        );
      })}
    </div>
  );
}

function DesignViewPicture({ view }: { readonly view: DesignView }) {
  switch (view.kind) {
    case 'wireframe': {
      return <Wireframes before={view.before} after={view.after} />;
    }
    case 'flow': {
      return <Flow actors={view.actors} steps={view.steps} />;
    }
    case 'before_after': {
      return <BeforeAfterRows elements={view.elements} />;
    }
  }
}

type DesignVisual = Extract<Visual, { kind: 'design' }>;

// The parts the design builds, grouped by functional area.
function PartsByArea({ groups }: { readonly groups: DesignVisual['groups'] }) {
  return (
    <div className="flex flex-col gap-2">
      <span className="text-sm font-semibold">What gets built</span>
      <div className="flex flex-wrap gap-3">
        {groups.map((g) => (
          <div
            key={g.title}
            className="flex min-w-56 flex-1 flex-col gap-2 rounded-lg border bg-background p-3"
          >
            <span className="text-[11px] font-medium tracking-wide text-muted-foreground uppercase">
              {g.title}
            </span>
            {g.items.map((it) => (
              <div
                key={it.name}
                className="flex flex-col gap-0.5 rounded-md border-l-4 border-accent bg-card px-3 py-2 shadow-sm"
              >
                <span className="flex items-center gap-2 text-sm font-medium">
                  {it.name}
                  {it.isNew && (
                    <span className="rounded bg-success/15 px-1.5 text-[10px] text-success">
                      new
                    </span>
                  )}
                </span>
                {it.does !== null && (
                  <span className="text-xs text-muted-foreground">{it.does}</span>
                )}
              </div>
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}

// The high-level design, drawn: each view, the parts by area, the diagrams.
function DesignPicture({ v, ghost }: { readonly v: DesignVisual; readonly ghost: boolean }) {
  return (
    <div className={cn('flex flex-col gap-5', ghost && 'opacity-50')}>
      {v.views.map((view) => (
        <figure key={view.title} className="flex flex-col gap-3">
          <figcaption className="flex flex-col gap-0.5">
            <span className="text-sm font-semibold">{view.title}</span>
            {view.why !== null && <span className="text-xs text-muted-foreground">{view.why}</span>}
          </figcaption>
          <DesignViewPicture view={view} />
        </figure>
      ))}
      <PartsByArea groups={v.groups} />
      {v.diagrams.map((dg, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: the design's diagrams are a fixed, ordered list
        <figure key={i} className="flex flex-col gap-2">
          {dg.title !== null && (
            <figcaption className="text-sm font-semibold">{dg.title}</figcaption>
          )}
          <MermaidBlock
            block={{ kind: 'mermaid', text: dg.mermaid, prevText: null, changed: false }}
          />
        </figure>
      ))}
    </div>
  );
}

// ── the rest: scale, track, files, areas, checks, dots ────────────────────────────────────

function DepthScale({
  v,
  g,
}: {
  readonly v: Extract<Visual, { kind: 'scale' }>;
  readonly g: string;
}) {
  return (
    <div className={cn('flex gap-1', g)}>
      {v.steps.map((s, i) => (
        <div key={s} className="flex flex-1 flex-col items-center gap-1.5">
          <div className={cn('h-2 w-full rounded-full', i <= v.at ? 'bg-accent' : 'bg-muted')} />
          <span
            className={cn(
              'text-xs',
              i === v.at ? 'font-medium text-foreground' : 'text-muted-foreground',
            )}
          >
            {s}
          </span>
        </div>
      ))}
    </div>
  );
}

function PhaseTrack({
  v,
  g,
}: {
  readonly v: Extract<Visual, { kind: 'track' }>;
  readonly g: string;
}) {
  return (
    <ol className={cn('flex items-start', g)}>
      {v.stops.map((s, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: the track's stops are a fixed, ordered list
        <li key={i} className="flex flex-1 flex-col gap-2">
          <div className="flex items-center">
            <span className="flex size-7 shrink-0 items-center justify-center rounded-full border-2 border-accent bg-card text-xs font-semibold">
              {i + 1}
            </span>
            {i < v.stops.length - 1 && <span className="h-0.5 flex-1 bg-border" />}
          </div>
          <span className="pr-3 text-sm leading-snug font-medium">{s.title}</span>
          {s.sub != null && <span className="text-xs text-muted-foreground">{s.sub}</span>}
        </li>
      ))}
    </ol>
  );
}

function FileList({
  v,
  g,
}: {
  readonly v: Extract<Visual, { kind: 'files' }>;
  readonly g: string;
}) {
  return (
    <ul className={cn('flex flex-col divide-y rounded-md border bg-background', g)}>
      {v.files.map((f) => (
        <li key={f.path} className="flex items-baseline gap-3 px-3 py-2">
          <span className={cn('w-3 font-mono text-xs font-semibold', OP.get(f.op)?.cls)}>
            {OP.get(f.op)?.mark ?? '·'}
          </span>
          <span className="font-mono text-xs">{f.path}</span>
          {f.note != null && (
            <span className="truncate text-xs text-muted-foreground">{f.note}</span>
          )}
        </li>
      ))}
    </ul>
  );
}

function FilesByArea({
  v,
  g,
}: {
  readonly v: Extract<Visual, { kind: 'areas' }>;
  readonly g: string;
}) {
  return (
    <div className={cn('grid grid-cols-[repeat(auto-fill,minmax(18rem,1fr))] gap-3', g)}>
      {v.groups.map((grp) => (
        <div key={grp.title} className="flex flex-col gap-2 rounded-lg border bg-background p-3">
          <span className="flex items-baseline justify-between text-[11px] font-medium tracking-wide text-muted-foreground uppercase">
            {grp.title}
            <span className="tabular-nums normal-case">
              {grp.files.length} {plural(grp.files.length, 'file')}
            </span>
          </span>
          {grp.files.map((f) => (
            <div
              key={f.path}
              className="flex flex-col gap-0.5 rounded-md bg-card px-2.5 py-1.5 shadow-sm"
            >
              <span className="flex items-baseline gap-2">
                <span className={cn('w-3 font-mono text-[11px] font-semibold', OP.get(f.op)?.cls)}>
                  {OP.get(f.op)?.mark ?? '·'}
                </span>
                <span className="truncate font-mono text-xs" title={f.path}>
                  {f.path.split('/').slice(-2).join('/')}
                </span>
              </span>
              {f.note != null && (
                <span className="pl-5 text-[11px] text-muted-foreground">{f.note}</span>
              )}
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}

function Checks({ v, g }: { readonly v: Extract<Visual, { kind: 'checks' }>; readonly g: string }) {
  return (
    <div className={cn('flex flex-wrap gap-2', g)}>
      {v.checks.map((c) => (
        <Pill key={c.name} className={evidenceCheckChip(checkState(c.ok))}>
          {checkMark(c.ok)}
          {c.name}
        </Pill>
      ))}
    </div>
  );
}

function Dots({
  v,
  ghost,
}: {
  readonly v: Extract<Visual, { kind: 'dots' }>;
  readonly ghost: boolean;
}) {
  const fine = ghost ? 'bg-muted-foreground/40' : 'bg-success';
  const dot = (i: number): string => cn('size-3 rounded-full', i < v.bad ? 'bg-destructive' : fine);
  return (
    <div className={cn('flex flex-col gap-2', ghost && 'opacity-50')}>
      <div className="flex flex-wrap gap-1.5">
        {Array.from({ length: v.total }, (_, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: one dot per point, by position
          <span key={i} className={dot(i)} />
        ))}
      </div>
      <span className="text-xs text-muted-foreground">
        {v.total} {v.label}
      </span>
    </div>
  );
}

export function Picture({ v, ghost = false }: { readonly v: Visual; readonly ghost?: boolean }) {
  const g = ghost ? 'opacity-50' : '';
  switch (v.kind) {
    case 'scale': {
      return <DepthScale v={v} g={g} />;
    }
    case 'track': {
      return <PhaseTrack v={v} g={g} />;
    }
    case 'files': {
      return <FileList v={v} g={g} />;
    }
    case 'areas': {
      return <FilesByArea v={v} g={g} />;
    }
    case 'checks': {
      return <Checks v={v} g={g} />;
    }
    case 'dots': {
      return <Dots v={v} ghost={ghost} />;
    }
    case 'link': {
      return <OpenThing href={v.href}>{v.label}</OpenThing>;
    }
    case 'design': {
      return <DesignPicture v={v} ghost={ghost} />;
    }
  }
}
