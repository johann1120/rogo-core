'use client';

// The detailed design, on one page — the companion of `HighLevelDesign`, a summary, not the
// document. Top to bottom:
//   1. what it adds up to: the depth, the lead fact large, two more beneath
//   2. how big: stat tiles (files with new · changed · removed, areas, touch points, proven by test)
//   3. where it lands: a footprint bar, one segment per functional area sized by its files, then
//      a card per area — the high-level parts it serves and its files, each with its status mark
//      and its first change
//   4. touch points: what it changes at the edges (interfaces, stored data, settings, …)
//   5. how it is proven: a chip per requirement, by test or by inspection
//   6. what to watch: the designer's weakest points, at most two
//   7. its diagrams
// A section with nothing to say renders nothing. Citations, the narrative and the conformance
// stay on the step's Detail.

import type { ReactNode } from 'react';

import {
  CheckIcon,
  DatabaseIcon,
  EndpointIcon,
  GearIcon,
  LinkIcon,
  MoreIcon,
  SearchIcon,
  SlidersIcon,
} from '@/shared/components/ui/icons';
import { Pill } from '@/shared/components/ui/pill';
import { AGENT_VOICE } from '@/shared/lib/status';
import { cn } from '@/shared/lib/utils';

import { MermaidView } from '../high-level-design/MermaidView';
import type { DdArea, DdFile, DdProof, DdTouch, DetailedDesignModel } from './view-model';

const MORE_SHOWN = 2;
const FILES_SHOWN = 4;
const WATCH_SHOWN = 2;

// One colour per area, the bar's segment and the card's dot alike; the sixth on repeats.
const AREA_COLOUR = ['bg-chart-1', 'bg-chart-2', 'bg-chart-3', 'bg-chart-4', 'bg-chart-5'] as const;

function areaColour(index: number): string {
  return AREA_COLOUR[index % AREA_COLOUR.length] ?? 'bg-chart-1';
}

const MARK: Record<DdFile['status'], { glyph: string; className: string; word: string }> = {
  new: { glyph: '+', className: 'text-success', word: 'new' },
  existing: { glyph: '~', className: 'text-info', word: 'changed' },
  removed: { glyph: '−', className: 'text-destructive', word: 'removed' },
};

function touchIcon(kind: DdTouch['kind']): ReactNode {
  switch (kind) {
    case 'interface': {
      return <EndpointIcon />;
    }
    case 'stored data':
    case 'migration':
    case 'seed': {
      return <DatabaseIcon />;
    }
    case 'setting':
    case 'assignment': {
      return <SlidersIcon />;
    }
    case 'env': {
      return <GearIcon />;
    }
    case 'dependency': {
      return <LinkIcon />;
    }
    default: {
      return <MoreIcon />;
    }
  }
}

function plural(n: number, word: string): string {
  return `${String(n)} ${word}${n === 1 ? '' : 's'}`;
}

// "R1 · test · 2 specs", "R2 · inspection".
function proofLabel(p: DdProof): string {
  const label = `${p.requirement} · ${p.method}`;
  return p.specs === 0 ? label : `${label} · ${plural(p.specs, 'spec')}`;
}

function Heading({ children }: { readonly children: string }) {
  return (
    <h3 className="text-[11px] font-medium tracking-wide text-muted-foreground uppercase">
      {children}
    </h3>
  );
}

function Stat({
  value,
  label,
  children,
}: {
  readonly value: string;
  readonly label: string;
  readonly children?: ReactNode;
}) {
  return (
    <div
      data-testid="dd-stat"
      className="flex min-w-28 flex-1 flex-col gap-0.5 rounded-lg border bg-card px-3 py-2"
    >
      <span className="text-2xl font-semibold tabular-nums">{value}</span>
      <span className="text-xs text-muted-foreground">{label}</span>
      {children}
    </div>
  );
}

function FileMix({ counts }: { readonly counts: DetailedDesignModel['counts'] }) {
  const parts = [
    { n: counts.new, mark: MARK.new },
    { n: counts.changed, mark: MARK.existing },
    { n: counts.removed, mark: MARK.removed },
  ].filter((p) => p.n > 0);
  return (
    <span className="flex gap-2 font-mono text-xs">
      {parts.map(({ n, mark }) => (
        <span key={mark.word} className={mark.className} title={`${String(n)} ${mark.word}`}>
          {`${mark.glyph}${String(n)}`}
        </span>
      ))}
    </span>
  );
}

// One segment per area, its width its share of the files.
function Footprint({
  areas,
  files,
}: {
  readonly areas: readonly DdArea[];
  readonly files: number;
}) {
  return (
    <div
      role="img"
      aria-label={areas.map((a) => `${a.title}: ${plural(a.files.length, 'file')}`).join(', ')}
      className="flex h-2 w-full gap-0.5 overflow-hidden rounded-full"
    >
      {areas.map((a, i) => (
        <span
          key={a.title}
          className={areaColour(i)}
          style={{ width: `${String((a.files.length / files) * 100)}%` }}
        />
      ))}
    </div>
  );
}

function FileRow({ file }: { readonly file: DdFile }) {
  const mark = MARK[file.status];
  return (
    <li
      className="flex min-w-0 gap-2"
      title={file.does === null ? file.path : `${file.path}\n${file.does}`}
    >
      <span
        aria-hidden
        className={cn('w-3 shrink-0 font-mono text-sm font-semibold', mark.className)}
      >
        {mark.glyph}
      </span>
      <span className="sr-only">{mark.word}</span>
      <span className="flex min-w-0 flex-col">
        <span className="truncate font-mono text-xs">
          <span className="text-muted-foreground">{file.dir}</span>
          <span className={cn('font-semibold', file.status === 'removed' && 'line-through')}>
            {file.name}
          </span>
        </span>
        {file.does === null ? null : (
          <span className="truncate text-xs text-muted-foreground">{file.does}</span>
        )}
      </span>
    </li>
  );
}

function AreaCard({ area, colour }: { readonly area: DdArea; readonly colour: string }) {
  const hidden = area.files.length - FILES_SHOWN;
  return (
    <div
      data-testid="dd-area"
      className="flex min-w-0 flex-col gap-2.5 rounded-lg border bg-card p-3"
    >
      <div className="flex flex-col gap-1">
        <span className="flex items-center gap-2">
          <span aria-hidden className={cn('size-2.5 shrink-0 rounded-full', colour)} />
          <span className="truncate text-sm font-semibold">{area.title}</span>
          <span className="ml-auto shrink-0 text-xs text-muted-foreground tabular-nums">
            {plural(area.files.length, 'file')}
          </span>
        </span>
        {area.parts.length === 0 ? null : (
          <span className="flex flex-wrap gap-1">
            {area.parts.map((p) => (
              <Pill key={p} className="bg-accent/10 px-1.5 text-[11px] text-accent">
                {p}
              </Pill>
            ))}
          </span>
        )}
      </div>
      <ul className="flex flex-col gap-1.5">
        {area.files.slice(0, FILES_SHOWN).map((file) => (
          <FileRow key={file.path} file={file} />
        ))}
      </ul>
      {hidden > 0 && (
        <span className="text-xs text-muted-foreground">{`+${plural(hidden, 'more file')}`}</span>
      )}
    </div>
  );
}

function TouchCard({ touch }: { readonly touch: DdTouch }) {
  return (
    <li
      className="flex min-w-0 items-start gap-2.5 rounded-lg border bg-card px-3 py-2"
      title={touch.change ?? touch.name}
    >
      <span className="mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground">
        {touchIcon(touch.kind)}
      </span>
      <span className="flex min-w-0 flex-col">
        <span className="text-[10px] font-medium tracking-wide text-muted-foreground uppercase">
          {touch.kind}
        </span>
        <span className="truncate font-mono text-xs font-semibold">{touch.name}</span>
        {touch.change === null ? null : (
          <span className="truncate text-xs text-muted-foreground">{touch.change}</span>
        )}
      </span>
    </li>
  );
}

// The designer's own summary: the lead fact and the few after it, in the agent's voice.
function SummaryFacts({
  lead,
  more,
}: {
  readonly lead: string | null;
  readonly more: readonly string[];
}) {
  if (lead === null && more.length === 0) return null;
  return (
    <div className={cn('flex max-w-[70ch] flex-col gap-1', AGENT_VOICE)}>
      {lead === null ? null : <p className="text-base leading-relaxed">{lead}</p>}
      {more.length === 0 ? null : (
        <ul className="flex flex-col gap-0.5 text-[13px] text-muted-foreground">
          {more.slice(0, MORE_SHOWN).map((fact) => (
            <li key={fact}>{fact}</li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function DetailedDesign({ model }: { readonly model: DetailedDesignModel }) {
  const byTest = model.proof.filter((p) => p.method === 'test').length;
  return (
    <article aria-label="Detailed design" className="flex flex-col gap-6">
      <header className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          {model.depth === null ? null : (
            <Pill className="bg-secondary text-secondary-foreground">{`${model.depth} depth`}</Pill>
          )}
          {model.openQuestions === 0 ? null : (
            <Pill className="bg-warning/10 text-warning">
              {plural(model.openQuestions, 'open question')}
            </Pill>
          )}
        </div>
        <SummaryFacts lead={model.lead} more={model.more} />
      </header>

      <div className="flex flex-wrap gap-2" data-testid="dd-stats">
        <Stat value={String(model.files)} label={model.files === 1 ? 'file' : 'files'}>
          <FileMix counts={model.counts} />
        </Stat>
        <Stat
          value={String(model.areas.length)}
          label={model.areas.length === 1 ? 'functional area' : 'functional areas'}
        />
        {model.touches.length === 0 ? null : (
          <Stat
            value={String(model.touches.length)}
            label={model.touches.length === 1 ? 'touch point' : 'touch points'}
          />
        )}
        {model.proof.length === 0 ? null : (
          <Stat value={`${String(byTest)}/${String(model.proof.length)}`} label="proven by test" />
        )}
      </div>

      <section aria-label="Where it lands" className="flex flex-col gap-3">
        <Heading>Where it lands</Heading>
        {model.areas.length > 1 && <Footprint areas={model.areas} files={model.files} />}
        <div className="grid gap-3 sm:grid-cols-2">
          {model.areas.map((area, i) => (
            <AreaCard key={area.title} area={area} colour={areaColour(i)} />
          ))}
        </div>
      </section>

      {model.touches.length === 0 ? null : (
        <section aria-label="Touch points" className="flex flex-col gap-2">
          <Heading>Touch points</Heading>
          <ul className="grid gap-2 sm:grid-cols-2">
            {model.touches.map((t) => (
              <TouchCard key={`${t.kind}:${t.name}`} touch={t} />
            ))}
          </ul>
        </section>
      )}

      {model.proof.length === 0 ? null : (
        <section aria-label="How it is proven" className="flex flex-col gap-2">
          <Heading>How it is proven</Heading>
          <div className="flex flex-wrap gap-1.5" data-testid="dd-proof">
            {model.proof.map((p) => (
              <Pill
                key={p.requirement}
                className={cn(
                  'inline-flex items-center gap-1',
                  p.method === 'test'
                    ? 'bg-success/10 text-success'
                    : 'bg-secondary text-secondary-foreground',
                )}
              >
                {p.method === 'test' ? <CheckIcon /> : <SearchIcon />}
                {proofLabel(p)}
              </Pill>
            ))}
          </div>
        </section>
      )}

      {model.watch.length === 0 ? null : (
        <section
          aria-label="Watch"
          className="flex flex-col gap-1.5 rounded-lg border border-warning/30 bg-warning/10 p-3"
        >
          <h3 className="text-[11px] font-medium tracking-wide text-warning uppercase">Watch</h3>
          <ul className="flex flex-col gap-1 text-[13px]">
            {model.watch.slice(0, WATCH_SHOWN).map((w) => (
              <li key={w}>{w}</li>
            ))}
          </ul>
        </section>
      )}

      {model.diagrams.map((d) => (
        <section
          key={d.mermaid}
          aria-label={d.title === '' ? 'Diagram' : d.title}
          className="flex min-w-0 flex-col gap-2"
        >
          {d.title === '' ? null : <Heading>{d.title}</Heading>}
          <MermaidView source={d.mermaid} label={d.title === '' ? 'Diagram' : d.title} />
        </section>
      ))}
    </article>
  );
}
