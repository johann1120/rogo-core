// The pieces a step's Summary is made of, so every step reads the same way: the outcome line,
// a few facts, a short list, the one thing to open, a document, the forecast.

import { createContext, type ReactNode, useContext } from 'react';

import { Button } from '@/shared/components/ui/button';
import { Disclosure } from '@/shared/components/ui/disclosure';
import { Markdown } from '@/shared/components/ui/markdown';
import { AGENT_VOICE } from '@/shared/lib/status';
import { cn } from '@/shared/lib/utils';

export type Tone = 'good' | 'bad' | 'warn' | 'neutral';

// A tone's text colour and its mark, for the outcome line and a list's bullets.
export function toneText(tone: Tone): string {
  switch (tone) {
    case 'good': {
      return 'text-success';
    }
    case 'bad': {
      return 'text-destructive';
    }
    case 'warn': {
      return 'text-warning';
    }
    case 'neutral': {
      return 'text-muted-foreground';
    }
  }
}

function toneIcon(tone: Tone): string {
  switch (tone) {
    case 'good': {
      return '✓';
    }
    case 'bad': {
      return '✕';
    }
    case 'warn': {
      return '!';
    }
    case 'neutral': {
      return '•';
    }
  }
}

// What sits right under the step's outcome line — the owner line (cost · time · rounds) — handed
// down by the Summary so every layout's outcome carries it without knowing of it.
export const UnderOutcome = createContext<ReactNode>(null);

// The one sentence the reader opened the card for.
export function Outcome({
  tone,
  children,
  sub,
  subFromAgent = false,
  testId = 'summary-outcome',
}: {
  readonly tone: Tone;
  readonly children: ReactNode;
  readonly sub?: ReactNode;
  // The sub is the agent's own words (its summary, its reason): it wears the agent's voice.
  // Rogo-worded subs (a failure, a count) leave it off.
  readonly subFromAgent?: boolean;
  // The outcome line by default; a failure says which it is.
  readonly testId?: string;
}) {
  const under = useContext(UnderOutcome);
  return (
    <div className="flex gap-3" data-testid={testId}>
      <span aria-hidden className={cn('mt-0.5 text-xl leading-none font-semibold', toneText(tone))}>
        {toneIcon(tone)}
      </span>
      <div className="flex min-w-0 flex-col gap-1">
        <p className="text-base leading-snug font-medium">{children}</p>
        {sub != null && (
          <p
            className={cn(
              'text-sm leading-relaxed text-muted-foreground',
              subFromAgent && AGENT_VOICE,
            )}
          >
            {sub}
          </p>
        )}
        {under}
      </div>
    </div>
  );
}

// At most a handful of plain facts, side by side.
export function KeyFacts({
  items,
}: {
  readonly items: readonly { label: string; value: ReactNode }[];
}) {
  if (items.length === 0) return null;
  return (
    <dl className="grid grid-cols-[repeat(auto-fill,minmax(9rem,1fr))] gap-3">
      {items.slice(0, 5).map((f) => (
        <div key={f.label} className="flex flex-col gap-0.5 rounded-md bg-muted/50 px-3 py-2">
          <dt className="text-xs text-muted-foreground">{f.label}</dt>
          <dd className="text-sm font-medium tabular-nums">{f.value}</dd>
        </div>
      ))}
    </dl>
  );
}

// A short list under a heading; past `max` it says how many more Detail holds.
export function ShortList({
  title,
  items,
  max = 5,
  tone = 'neutral',
}: {
  readonly title: string;
  readonly items: readonly ReactNode[];
  readonly max?: number;
  readonly tone?: Tone;
}) {
  if (items.length === 0) return null;
  const more = items.length - max;
  return (
    <section className="flex flex-col gap-2">
      <h3 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">{title}</h3>
      <ul className="flex flex-col gap-1.5">
        {items.slice(0, max).map((item, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: a fixed, ordered list
          <li key={i} className="flex gap-2 text-sm leading-snug">
            <span aria-hidden className={cn('shrink-0', toneText(tone))}>
              {toneIcon(tone)}
            </span>
            <span className="min-w-0">{item}</span>
          </li>
        ))}
      </ul>
      {more > 0 && <p className="text-xs text-muted-foreground">+{more} more in Detail</p>}
    </section>
  );
}

// The one thing worth opening: the document, the PR, the preview — the page's own outbound
// button (CrClosePanel's "Open PR"), opening in a new tab.
export function OpenThing({
  href,
  children,
}: {
  readonly href: string;
  readonly children: ReactNode;
}) {
  return (
    <Button asChild size="sm" variant="outline" className="w-fit">
      <a href={href} target="_blank" rel="noreferrer">
        {children}
      </a>
    </Button>
  );
}

// The step's deliverable itself — the design, the detailed design — as a document to read.
export function Document({ source }: { readonly source: string }) {
  return (
    <section className="rounded-md border bg-background px-5 py-4">
      <Markdown source={source} className="leading-relaxed" />
    </section>
  );
}

// The step's other documents, closed until asked for.
export function MoreDocuments({
  docs,
}: {
  readonly docs: readonly { title: string; source: string }[];
}) {
  if (docs.length === 0) return null;
  return (
    <div className="flex flex-col gap-1">
      {docs.map((d) => (
        <Disclosure
          key={d.title}
          summary={d.title}
          summaryClassName="text-sm text-muted-foreground"
        >
          <div className="pt-2">
            <Document source={d.source} />
          </div>
        </Disclosure>
      ))}
    </div>
  );
}

// The forecast before a step runs: what upstream already says it will do or face.
export function Forecast({ children }: { readonly children: ReactNode }) {
  return (
    <section className="flex flex-col gap-4 rounded-md border border-dashed px-4 py-3">
      {children}
    </section>
  );
}
