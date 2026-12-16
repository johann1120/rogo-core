// The agreed layouts of a step's Summary, each a layout of one Digest (digest.ts) for one moment:
// before the step runs, while it runs, after it ran. A is minimal.tsx; the others are here:
//
//   B · The deliverable     the thing the step made, cut down to read right here
//   D · Briefing            the questions a non-technical person asks, answered in plain words
//   E · Overview + picture  one picture of the result, greyed before it runs
//   F · Story               what it started from, what it did, what it made
//   G · Live progress       while it runs: where it is in its work and its last few actions
//
// Which one a step shows is agreedLayout (_plans/activity-view-rework/activity-list.md → "Agreed").

import type { ReactNode } from 'react';

import { AGENT_VOICE } from '@/shared/lib/status';
import { cn } from '@/shared/lib/utils';
import { KeyFacts, MoreDocuments, OpenThing, Outcome, type Tone, toneText } from './blocks';
import type { Digest, Item } from './digest';
import type { Moment } from './model';
import { Picture } from './pictures';

export type LayoutId = 'minimal' | 'document' | 'briefing' | 'visual' | 'story' | 'live';

export interface Live {
  // What the run is doing now, when it runs.
  readonly now: string | null;
  readonly duration: string | null;
  readonly rounds: number;
  // The run's work so far, by kind, in the order it started each kind.
  readonly stages: readonly { label: string; count: number }[];
  // Its last few actions, in plain words, newest last.
  readonly feed: readonly string[];
  // A word on the feed itself (it is reconnecting); null or absent when there is none.
  readonly note?: string | null;
}

interface LayoutProps {
  readonly d: Digest;
  readonly moment: Moment;
  readonly live: Live;
}

type BeatState = 'done' | 'now' | 'later';

// ── shared pieces ─────────────────────────────────────────────────────────────────────────

function Heading({ children }: { readonly children: ReactNode }) {
  return (
    <h3 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
      {children}
    </h3>
  );
}

function LiveLine({ live }: { readonly live: Live }) {
  return (
    <p className="flex items-center gap-2 text-sm">
      <span aria-hidden className="size-2 animate-pulse rounded-full bg-info" />
      <span className="font-medium">{live.now ?? 'Working'}</span>
      {live.duration !== null && (
        <span className="text-muted-foreground tabular-nums">· {live.duration}</span>
      )}
    </p>
  );
}

function ItemText({ item }: { readonly item: Item }) {
  return (
    <span className="min-w-0">
      <span className={cn(item.mono === true && 'font-mono text-xs')}>{item.text}</span>
      {item.note != null && <span className="text-muted-foreground"> — {item.note}</span>}
    </span>
  );
}

function List({
  items,
  max = 6,
  mark = '•',
  tone = 'neutral',
}: {
  readonly items: readonly Item[];
  readonly max?: number;
  readonly mark?: string;
  readonly tone?: Tone;
}) {
  if (items.length === 0) return null;
  return (
    <ul className="flex flex-col gap-1.5">
      {items.slice(0, max).map((it, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: a fixed, ordered list
        <li key={i} className="flex gap-2 text-sm leading-snug">
          <span aria-hidden className={cn('shrink-0', toneText(it.tone ?? tone))}>
            {mark}
          </span>
          <ItemText item={it} />
        </li>
      ))}
      {items.length > max && (
        <li className="text-xs text-muted-foreground">+{items.length - max} more in Detail</li>
      )}
    </ul>
  );
}

export function Warnings({ d }: { readonly d: Digest }) {
  if (d.warnings.length === 0) return null;
  return <List items={d.warnings.map((w) => ({ key: null, text: w }))} mark="!" tone="warn" />;
}

export function Headline({ d }: { readonly d: Digest }) {
  if (d.headline === null) return null;
  return (
    <Outcome tone={d.tone} sub={d.sub} subFromAgent={d.subFromAgent === true}>
      {d.headline}
    </Outcome>
  );
}

// Five ragged lines, standing in for the deliverable until it exists.
const SKELETON_WIDTHS = ['w-11/12', 'w-3/4', 'w-7/12', 'w-4/5', 'w-3/5'];

function Skeleton() {
  return (
    <div className="flex animate-pulse flex-col gap-2 rounded-md border px-5 py-4">
      {SKELETON_WIDTHS.map((w) => (
        <div key={w} className={cn('h-3 rounded bg-muted', w)} />
      ))}
    </div>
  );
}

function Dot({ state, size }: { readonly state: BeatState; readonly size: 'sm' | 'md' }) {
  return (
    <span
      className={cn(
        'shrink-0 rounded-full border-2',
        size === 'sm' ? 'size-3.5' : 'size-4',
        state === 'done' && 'border-success bg-success',
        state === 'now' && 'animate-pulse border-info bg-info',
        state === 'later' && 'border-border bg-card',
      )}
    />
  );
}

// ── B · the deliverable ───────────────────────────────────────────────────────────────────

function DocumentLayout({ d, moment, live }: LayoutProps) {
  // Before it runs: what it works from, when that is known — no box saying the rest comes later.
  if (moment === 'before') {
    if (d.expected.length === 0) return null;
    return (
      <section className="flex flex-col gap-2">
        <Heading>{d.expectedTitle}</Heading>
        <List items={d.expected} />
      </section>
    );
  }
  if (moment === 'during') {
    return (
      <>
        <LiveLine live={live} />
        <Skeleton />
      </>
    );
  }
  const brief = (d.brief ?? [{ title: d.actualTitle, items: d.actual }]).filter(
    (b) => b.items.length > 0,
  );
  return (
    <>
      <Headline d={d} />
      <Warnings d={d} />
      {brief.length > 0 && (
        <div className="flex flex-col gap-4 rounded-md border bg-background px-5 py-4">
          {brief.map((b) => (
            <section key={b.title} className="flex flex-col gap-2">
              <Heading>{b.title}</Heading>
              <List items={b.items} max={5} />
            </section>
          ))}
        </div>
      )}
      <MoreDocuments docs={d.docs} />
      {d.visual?.kind === 'link' && <OpenThing href={d.visual.href}>{d.visual.label}</OpenThing>}
    </>
  );
}

// ── D · briefing ──────────────────────────────────────────────────────────────────────────

// The answers a question has at a moment: after the run, its own; before, only what is known in
// advance. A question with nothing known yet is no line — never "known once it runs" — except while
// the step runs, when it is being worked out.
function answeredAt(q: Digest['questions'][number], moment: Moment): boolean {
  if (moment === 'after') return q.a.trim() !== '';
  if (moment === 'before') return q.before != null && q.before.trim() !== '';
  return true;
}

function BriefingLayout({ d, moment, live }: LayoutProps) {
  const qs = d.questions.filter((q) => answeredAt(q, moment));
  if (qs.length === 0) return moment === 'after' ? <Headline d={d} /> : null;
  return (
    <>
      {moment === 'during' && <LiveLine live={live} />}
      <dl className="flex flex-col divide-y rounded-md border">
        {qs.map((q) => {
          const a = moment === 'after' ? q.a : (q.before ?? null);
          return (
            <div key={q.q} className="flex flex-col gap-1 px-4 py-3">
              <dt className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
                {q.q}
              </dt>
              <dd
                className={cn(
                  'text-sm leading-relaxed',
                  a === null && 'text-muted-foreground italic',
                  moment === 'after' && q.aFromAgent === true && AGENT_VOICE,
                )}
              >
                {a ?? 'Working it out…'}
              </dd>
            </div>
          );
        })}
      </dl>
    </>
  );
}

// ── E · overview + picture ────────────────────────────────────────────────────────────────

function VisualAhead({ d, moment, live }: LayoutProps) {
  const ahead = d.expectedVisual ?? null;
  let body: ReactNode = null;
  if (ahead !== null) {
    body = (
      <div className={cn(moment === 'during' && 'animate-pulse')}>
        <Picture v={ahead} ghost />
      </div>
    );
  } else if (d.expected.length > 0) {
    body = (
      <section className="flex flex-col gap-2 opacity-60">
        <Heading>{d.expectedTitle}</Heading>
        <List items={d.expected} />
      </section>
    );
  }
  return (
    <>
      {moment === 'during' && <LiveLine live={live} />}
      {body}
    </>
  );
}

function VisualLayout(props: LayoutProps) {
  const { d, moment } = props;
  if (moment !== 'after') return <VisualAhead {...props} />;
  return (
    <>
      <Headline d={d} />
      <Warnings d={d} />
      {d.visual !== null && (
        <div className={cn(d.visual.kind !== 'design' && 'rounded-lg border bg-muted/30 p-5')}>
          <Picture v={d.visual} />
        </div>
      )}
      <MoreDocuments docs={d.docs} />
    </>
  );
}

// ── F · story ─────────────────────────────────────────────────────────────────────────────

function didState(moment: Moment): BeatState {
  if (moment === 'before') return 'later';
  if (moment === 'during') return 'now';
  return 'done';
}

function DidBody({ moment, live }: Omit<LayoutProps, 'd'>) {
  if (moment === 'before') return null;
  if (moment === 'during') return <LiveLine live={live} />;
  return (
    <KeyFacts
      items={[
        ...(live.duration === null ? [] : [{ label: 'Took', value: live.duration }]),
        ...(live.rounds > 1 ? [{ label: 'Rounds', value: live.rounds }] : []),
      ]}
    />
  );
}

function StoryLayout({ d, moment, live }: LayoutProps) {
  // After a run that made nothing to tell (no verdict, nothing listed), no story is told.
  if (moment === 'after' && d.headline === null && d.actual.length === 0) return null;
  // "Started from" only with something to list: a beat from an empty field is no beat.
  const beats: { title: string; state: BeatState; body: ReactNode }[] = [
    ...(d.expected.length > 0
      ? [
          {
            title: 'Started from',
            state: 'done' as const,
            body: <List items={d.expected} max={4} />,
          },
        ]
      : []),
    { title: 'Did', state: didState(moment), body: <DidBody moment={moment} live={live} /> },
    {
      title: 'Made',
      state: moment === 'after' ? 'done' : 'later',
      body:
        moment === 'after' ? (
          <div className="flex flex-col gap-3">
            <Headline d={d} />
            <List items={d.actual} max={4} />
            <Warnings d={d} />
          </div>
        ) : null,
    },
  ];
  return (
    <ol className="flex flex-col">
      {beats.map((b, i) => (
        <li key={b.title} className="flex gap-4">
          <div className="flex flex-col items-center">
            <Dot state={b.state} size="sm" />
            {i < beats.length - 1 && <span className="w-0.5 flex-1 bg-border" />}
          </div>
          <div
            className={cn('flex flex-1 flex-col gap-2 pb-6', b.state === 'later' && 'opacity-50')}
          >
            <span className="-mt-0.5 text-sm font-semibold">{b.title}</span>
            {b.body}
          </div>
        </li>
      ))}
    </ol>
  );
}

// ── G · live progress ─────────────────────────────────────────────────────────────────────

const STAGE_ORDER = ['Reading', 'Changing', 'Checking', 'Handing in'];

function stageState(label: string, at: string, seen: boolean): BeatState {
  if (label === at) return 'now';
  return seen ? 'done' : 'later';
}

function LiveStages({ live }: { readonly live: Live }) {
  const at = live.stages.at(-1)?.label ?? 'Reading';
  return (
    <ol className="flex items-start">
      {STAGE_ORDER.map((label, i) => {
        const got = live.stages.find((x) => x.label === label);
        const state = stageState(label, at, got !== undefined);
        return (
          <li key={label} className="flex flex-1 flex-col gap-1.5">
            <div className="flex items-center">
              <Dot state={state} size="md" />
              {i < STAGE_ORDER.length - 1 && (
                <span
                  className={cn('h-0.5 flex-1', state === 'done' ? 'bg-success' : 'bg-border')}
                />
              )}
            </div>
            <span
              className={cn('text-sm', state === 'later' ? 'text-muted-foreground' : 'font-medium')}
            >
              {label}
            </span>
            {got !== undefined && (
              <span className="text-xs text-muted-foreground">{got.count}×</span>
            )}
          </li>
        );
      })}
    </ol>
  );
}

function LiveLayout({ d, moment, live }: LayoutProps) {
  if (moment === 'before') {
    if (d.expected.length === 0) return null;
    return (
      <section className="flex flex-col gap-2">
        <Heading>{d.expectedTitle}</Heading>
        <List items={d.expected} max={5} />
      </section>
    );
  }
  if (moment === 'during') {
    const quiet = 'text-muted-foreground';
    // Only what the run has shown: no stage before its first action, no empty feed.
    return (
      <div className="flex flex-col gap-4" data-testid="summary-live">
        {live.stages.length > 0 && <LiveStages live={live} />}
        {live.feed.length > 0 && (
          <section className="flex flex-col gap-2">
            <Heading>Latest</Heading>
            <ul className="flex flex-col gap-1 text-sm" data-testid="summary-live-feed">
              {live.feed.map((f, i) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: the feed is a fixed, ordered list
                <li key={i} className={i === live.feed.length - 1 ? 'font-medium' : quiet}>
                  {f}
                </li>
              ))}
            </ul>
          </section>
        )}
        {(live.duration !== null || (live.note ?? null) !== null) && (
          <span className="text-xs text-muted-foreground tabular-nums">
            {live.duration !== null && <>Running for {live.duration}</>}
            {live.duration !== null && (live.note ?? null) !== null && ' · '}
            {live.note}
          </span>
        )}
      </div>
    );
  }
  return (
    <>
      <Headline d={d} />
      <List items={d.actual} max={5} />
      <Warnings d={d} />
    </>
  );
}

// ── the agreed pick per step and moment ───────────────────────────────────────────────────

// Reviews of every level share a row (design_review_l1, _l2 … read as design_review).
const AGREED_BEFORE: ReadonlyMap<string, LayoutId> = new Map<string, LayoutId>([
  ['design_triage', 'document'],
  ['solution_architect', 'briefing'],
  ['design_review', 'live'],
  ['detailed_design', 'document'],
  ['detailed_design_review', 'live'],
  ['release_planner', 'visual'],
  ['plan_review', 'visual'],
  ['cr_reviewer', 'visual'],
  ['phase_planner', 'minimal'],
  ['developer', 'minimal'],
  ['local_verification', 'document'],
  ['code_review', 'visual'],
  ['remote_ci', 'minimal'],
  ['phase_committer', 'minimal'],
  ['phase_closer', 'minimal'],
  ['preview_deploy', 'minimal'],
  ['integration_review', 'minimal'],
  ['cr_closer', 'minimal'],
]);

const AGREED_AFTER: ReadonlyMap<string, LayoutId> = new Map<string, LayoutId>([
  ['design_triage', 'minimal'],
  ['solution_architect', 'visual'],
  ['design_review', 'story'],
  ['detailed_design', 'visual'],
  ['detailed_design_review', 'story'],
  ['release_planner', 'document'],
  ['plan_review', 'story'],
  ['cr_reviewer', 'story'],
  ['phase_planner', 'document'],
  ['developer', 'document'],
  ['local_verification', 'live'],
  ['code_review', 'live'],
  ['remote_ci', 'live'],
  ['phase_committer', 'live'],
  ['phase_closer', 'live'],
  ['preview_deploy', 'live'],
  ['integration_review', 'live'],
  ['cr_closer', 'live'],
]);

// While a step runs every step shows G; before and after, its agreed pick, else A.
export function agreedLayout(activityType: string, moment: Moment): LayoutId {
  if (moment === 'during') return 'live';
  const row = activityType.replace(/_l\d$/, '');
  const table = moment === 'before' ? AGREED_BEFORE : AGREED_AFTER;
  return table.get(row) ?? 'minimal';
}

// Layout A is minimal.tsx's summaryFor; every other layout is drawn here.
export function renderLayout(
  id: Exclude<LayoutId, 'minimal'>,
  d: Digest,
  moment: Moment,
  live: Live,
): ReactNode {
  const props: LayoutProps = { d, moment, live };
  switch (id) {
    case 'document': {
      return <DocumentLayout {...props} />;
    }
    case 'briefing': {
      return <BriefingLayout {...props} />;
    }
    case 'visual': {
      return <VisualLayout {...props} />;
    }
    case 'story': {
      return <StoryLayout {...props} />;
    }
    case 'live': {
      return <LiveLayout {...props} />;
    }
  }
}
