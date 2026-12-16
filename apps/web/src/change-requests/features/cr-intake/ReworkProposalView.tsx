'use client';

// A rework's proposal (_plans/initiatives-and-epics/detailed-design-stage4.md, 9b; the stage 4
// prototype's screen 5): in place of a shaping intake's proposal, the next version of the Epic's
// plan read against the one it replaces. A strip says which version it is and what it does; then
// **Why**, the rework's reason; **What changes in the plan**, its decisions and contracts against
// the version before; **Drafts**, each kept, restated or dropped by name (read only: the analyst
// decides, the person approves or sends it back); **New change requests**; **Started change
// requests**, each told what changes for it or untouched, never changed; and **The plan, v1 and
// v2**, their waves side by side. Nothing changes until approve. What a restated or new change
// request asks for in full, and the whole plan, fold open under them.

import type { IntakeView, ProposalVersionView } from '@rogo/api-schemas';
import { listOf } from '@rogo/api-schemas/primitives';
import Link from 'next/link';
import type { ReactNode } from 'react';

import { changeRequestHref } from '@/change-requests/components/ChangeRequestRef';
import { CrStateIcon } from '@/change-requests/components/CrStateIcon';
import { HighLevelDesignDialog } from '@/change-requests/components/high-level-design/HighLevelDesignDialog';
import {
  fromEpicPlan,
  type HighLevelDesignModel,
} from '@/change-requests/components/high-level-design/view-model';
import { Banner } from '@/shared/components/ui/banner';
import { Brief } from '@/shared/components/ui/brief';
import { Disclosure } from '@/shared/components/ui/disclosure';
import { Pill } from '@/shared/components/ui/pill';
import { RelativeTime } from '@/shared/components/ui/relative-time';
import { AGENT_VOICE, CR_STATE } from '@/shared/lib/status';
import { cn } from '@/shared/lib/utils';

import { EpicPlanView } from './EpicPlanView';
import type { AreaLabelOf } from './intake-areas';
import { ProposalPart } from './ProposalPart';
import { ProposedChangeRequestDetails } from './ProposedChangeRequestCard';
import {
  countsWords,
  type DraftEntry,
  dayMonth,
  type PlanChange,
  type ReworkDraft,
  type ReworkModel,
  type ReworkNew,
  type ReworkRef,
  type ReworkStarted,
  type WaveBadge,
  type WaveRow,
} from './rework-words';

export interface ReworkProposalViewProps {
  readonly version: ProposalVersionView;
  readonly intake: Pick<IntakeView, 'reason' | 'status'>;
  readonly model: ReworkModel;
  readonly workItemRef: string;
  // The Epic's intakes by id: the one that wrote the version replaced.
  readonly intakeNumbers: ReadonlyMap<string, number>;
  // The Epic's change requests could not be read.
  readonly epicUnread: boolean;
  readonly repositoryName: (id: string) => string;
  // A functional area by name, from its repository's code map.
  readonly areaLabel: AreaLabelOf;
}

// The soft chips of what the rework does to each thing.
const TONE = new Map([
  ['keep', 'bg-muted text-muted-foreground'],
  ['restate', 'bg-info/10 text-info'],
  ['drop', 'bg-destructive/10 text-destructive'],
  ['new', 'bg-success/10 text-success'],
]);

function Badge({ tone, children }: { readonly tone: string; readonly children: ReactNode }) {
  return <Pill className={cn('shrink-0', TONE.get(tone))}>{children}</Pill>;
}

const CHANGE = new Map<PlanChange, { tone: string; word: string }>([
  ['added', { tone: 'new', word: 'Added' }],
  ['changed', { tone: 'restate', word: 'Changed' }],
  ['kept', { tone: 'keep', word: 'Kept' }],
  ['removed', { tone: 'drop', word: 'Removed' }],
]);

const WAVE_BADGE = new Map<WaveBadge, string>([
  ['restated', 'restate'],
  ['new', 'new'],
  ['affected', 'keep'],
  ['dropped', 'drop'],
]);

const MUTED = 'text-[13px] leading-5 text-muted-foreground';
const STRUCK = 'line-through decoration-muted-foreground/60';

function Section({
  title,
  meta,
  children,
}: {
  readonly title: string;
  readonly meta?: string;
  readonly children: ReactNode;
}) {
  return (
    <section aria-label={title} className="flex flex-col gap-2 py-3.5">
      <h3 className="flex flex-wrap items-baseline gap-2 text-[15px] font-semibold leading-snug">
        {title}
        {meta === undefined ? null : (
          <span className="text-xs font-normal text-muted-foreground">{meta}</span>
        )}
      </h3>
      {children}
    </section>
  );
}

// A part of what a change request asks for, without comments: a rework is answered in the
// conversation.
function plainPart(anchor: string, title: string, body: ReactNode): ReactNode {
  return (
    <ProposalPart key={anchor} anchor={`rework-${anchor}`} title={title} state={null}>
      {body}
    </ProposalPart>
  );
}

// A change request's number, a link to it once it exists.
function CrLabel({ label, id }: { readonly label: string; readonly id: string | null }) {
  const mono = 'shrink-0 font-mono text-xs text-muted-foreground';
  if (id === null) return <span className={mono}>{label}</span>;
  return (
    <Link
      href={changeRequestHref(id)}
      className={cn(
        mono,
        'rounded-sm outline-none hover:text-foreground hover:underline focus-visible:ring-2 focus-visible:ring-ring/50',
      )}
    >
      {label}
    </Link>
  );
}

function refId(reference: ReworkRef): string | null {
  return reference.summary === null ? null : reference.id;
}

function Card({
  label,
  children,
  dropped = false,
}: {
  readonly label: string;
  readonly children: ReactNode;
  readonly dropped?: boolean;
}) {
  return (
    <article
      aria-label={label}
      className={cn(
        'flex flex-col gap-1.5 rounded-md border px-3 pt-2 pb-2.5',
        dropped ? 'bg-muted/30' : 'bg-card',
      )}
    >
      {children}
    </article>
  );
}

function CardHead({
  children,
  right,
}: {
  readonly children: ReactNode;
  readonly right: ReactNode;
}) {
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2 text-[13px]">
      {children}
      <span className="ml-auto text-xs text-muted-foreground">{right}</span>
    </div>
  );
}

// ── What changes in the plan ────────────────────────────────────────────────

function PlanChanges({
  model,
  hasPlan,
}: {
  readonly model: ReworkModel;
  readonly hasPlan: boolean;
}) {
  if (model.plan.length === 0) {
    return (
      <p className={MUTED}>
        {hasPlan
          ? 'The plan has no decisions or contracts.'
          : 'The analyst has not written the plan yet.'}
      </p>
    );
  }
  const before = model.base === null ? null : `v${String(model.base.version)}`;
  return (
    <ul className="flex flex-col divide-y overflow-hidden rounded-md border">
      {model.plan.map((row) => {
        const change = row.change === null ? undefined : CHANGE.get(row.change);
        return (
          <li
            key={`${row.key}-${row.change ?? ''}`}
            className="grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-2.5 bg-card px-2.5 py-2 text-[13px] leading-5 sm:grid-cols-[3.25rem_minmax(0,1fr)_auto]"
          >
            <span className="hidden font-mono text-[11px] text-muted-foreground sm:inline">
              {row.key}
            </span>
            <span className="flex min-w-0 flex-col gap-0.5">
              <span className={cn(row.change === 'removed' && cn('text-muted-foreground', STRUCK))}>
                {row.text}
              </span>
              {row.was === null ? null : (
                <span className="text-xs text-muted-foreground">
                  {before ?? 'Before'}: {row.was}
                </span>
              )}
            </span>
            {change === undefined ? <span /> : <Badge tone={change.tone}>{change.word}</Badge>}
          </li>
        );
      })}
    </ul>
  );
}

// ── Drafts ──────────────────────────────────────────────────────────────────

function requirementsWords(entry: DraftEntry | null): string {
  return (entry?.requirements ?? []).map((r) => r.title).join('; ');
}

function areaIds(entry: DraftEntry | null): string[] {
  return (entry?.areas ?? []).map((a) => a.area);
}

// Compared by id, said by name: each list in its own entry's repository.
function areasWords(
  now: DraftEntry | null,
  was: DraftEntry | null,
  areaLabel: AreaLabelOf,
): string {
  const next = areaIds(now);
  const names = (entry: DraftEntry | null, ids: readonly string[]) =>
    ids.map((id) => areaLabel(entry?.repositoryId ?? now?.repositoryId, id).label).join(', ');
  if (was === null) return names(now, next);
  const old = areaIds(was);
  const same = next.length === old.length && next.every((id) => old.includes(id));
  if (same) return `${names(now, next)}, unchanged`;
  return `${names(now, next)}; was ${names(was, old)}`;
}

// A restated draft's brief, before and after.
function Restated({
  draft,
  areaLabel,
}: {
  readonly draft: ReworkDraft;
  readonly areaLabel: AreaLabelOf;
}) {
  const { entry, before } = draft;
  const oldTitle = before?.title;
  const newTitle = entry?.title;
  const retitled = oldTitle !== undefined && newTitle !== undefined && oldTitle !== newTitle;
  const was = requirementsWords(before);
  return (
    <dl className="grid grid-cols-[6.5rem_minmax(0,1fr)] gap-x-2 gap-y-1 rounded-md bg-muted/40 px-2.5 py-2 text-[13px] leading-5 sm:grid-cols-[7.25rem_minmax(0,1fr)]">
      {retitled ? (
        <>
          <dt className="pt-0.5 text-[11px] text-muted-foreground">Title</dt>
          <dd className="flex flex-col">
            <span className={cn('text-muted-foreground', STRUCK)}>{oldTitle}</span>
            <span>{newTitle}</span>
          </dd>
        </>
      ) : null}
      {before === null || was === '' ? null : (
        <>
          <dt className="pt-0.5 text-[11px] text-muted-foreground">Was</dt>
          <dd className={cn('text-muted-foreground', STRUCK)}>{was}</dd>
        </>
      )}
      <dt className="pt-0.5 text-[11px] text-muted-foreground">Now</dt>
      <dd>{requirementsWords(entry) || 'Its new brief is still being written.'}</dd>
      {areaIds(entry).length === 0 ? null : (
        <>
          <dt className="pt-0.5 text-[11px] text-muted-foreground">Functional areas</dt>
          <dd>{areasWords(entry, before, areaLabel)}</dd>
        </>
      )}
    </dl>
  );
}

const DRAFT_BADGE = new Map([
  ['keep', { tone: 'keep', word: 'Keep' }],
  ['restate', { tone: 'restate', word: 'Restate' }],
  ['drop', { tone: 'drop', word: 'Drop' }],
]);

function draftWhy(draft: ReworkDraft): string | null {
  switch (draft.action) {
    case 'keep': {
      return 'Its brief stays as it is.';
    }
    case 'drop': {
      const cancelled = 'Cancelled with this rework’s reason.';
      return draft.why === null ? cancelled : `${draft.why} ${cancelled}`;
    }
    case 'restate': {
      return null;
    }
    case null: {
      return 'Not decided yet: the analyst keeps, restates or drops every draft before it submits.';
    }
  }
}

function DraftCard({
  draft,
  areaLabel,
}: {
  readonly draft: ReworkDraft;
  readonly areaLabel: AreaLabelOf;
}) {
  const { ref, action, entry } = draft;
  const badge = action === null ? undefined : DRAFT_BADGE.get(action);
  const why = draftWhy(draft);
  return (
    <Card label={`${ref.label} ${ref.title}`} dropped={action === 'drop'}>
      <CardHead right={ref.repositoryName}>
        <CrLabel label={ref.label} id={refId(ref)} />
        <span className={cn('min-w-0 font-medium', action === 'drop' && STRUCK)}>{ref.title}</span>
        {badge === undefined ? (
          <Badge tone="keep">Undecided</Badge>
        ) : (
          <Badge tone={badge.tone}>{badge.word}</Badge>
        )}
      </CardHead>
      {why === null ? null : <p className={MUTED}>{why}</p>}
      {action === 'restate' ? <Restated draft={draft} areaLabel={areaLabel} /> : null}
      {action === 'restate' && entry !== null ? (
        <Disclosure
          summary="Its new brief in full"
          summaryClassName="text-xs text-muted-foreground"
        >
          <ProposedChangeRequestDetails cr={entry} part={plainPart} areaLabel={areaLabel} />
        </Disclosure>
      ) : null}
    </Card>
  );
}

// ── New change requests ─────────────────────────────────────────────────────

function NewCard({
  created,
  repositoryName,
  areaLabel,
}: {
  readonly created: ReworkNew;
  readonly repositoryName: (id: string) => string;
  readonly areaLabel: AreaLabelOf;
}) {
  const { entry } = created;
  const title = entry.title ?? created.label;
  const covers = entry.covers ?? [];
  const facts = [
    created.after.length > 0 ? `Comes after ${listOf(created.after)}.` : null,
    covers.length > 0 ? `Covers ${listOf(covers)}.` : null,
  ].filter((fact): fact is string => fact !== null);
  return (
    <Card label={`${created.label} ${title}`}>
      <CardHead right={entry.repositoryId === undefined ? '' : repositoryName(entry.repositoryId)}>
        <CrLabel label={created.label} id={created.changeRequestId} />
        <span className="min-w-0 font-medium">{title}</span>
        <Badge tone="new">New</Badge>
      </CardHead>
      {facts.length === 0 ? null : <p className={MUTED}>{facts.join(' ')}</p>}
      <Disclosure
        summary="Requirements, scope and functional areas"
        summaryClassName="text-xs text-muted-foreground"
      >
        <ProposedChangeRequestDetails cr={entry} part={plainPart} areaLabel={areaLabel} />
      </Disclosure>
    </Card>
  );
}

// ── Started change requests ─────────────────────────────────────────────────

function StartedState({ reference }: { readonly reference: ReworkRef }) {
  const summary = reference.summary;
  if (summary === null) return null;
  if (summary.waitingForYou) {
    return (
      <span className="inline-flex items-center gap-1.5 font-medium text-foreground">
        <span aria-hidden="true" className="size-1.5 rounded-full bg-accent" />
        Waiting for you
      </span>
    );
  }
  return <>{CR_STATE[summary.status].label}</>;
}

function StartedCard({
  started,
  nextName,
  approved,
}: {
  readonly started: ReworkStarted;
  readonly nextName: string;
  readonly approved: boolean;
}) {
  const { ref, affected } = started;
  return (
    <Card label={`${ref.label} ${ref.title}`}>
      <CardHead right={<StartedState reference={ref} />}>
        {ref.summary === null ? null : <CrStateIcon status={ref.summary.status} labelled />}
        <CrLabel label={ref.label} id={refId(ref)} />
        <span className="min-w-0 font-medium">{ref.title}</span>
      </CardHead>
      {affected === null ? (
        <p className={MUTED}>Untouched: nothing in {nextName} changes for it.</p>
      ) : (
        <>
          <p className={MUTED}>
            <b className="font-medium text-foreground">Affected:</b> {affected}
          </p>
          <p className="text-xs text-muted-foreground">
            {approved
              ? `The Dispatcher shows ${ref.label} out of date against ${nextName} with this line as the note; you decide whether to redo it.`
              : `Once approved, the Dispatcher shows ${ref.label} out of date against ${nextName} with this line as the note, and you decide whether to redo it.`}
          </p>
        </>
      )}
    </Card>
  );
}

// ── The plan, v1 and v2 ─────────────────────────────────────────────────────

function WaveLine({ row }: { readonly row: WaveRow }) {
  const tone = row.badge === null ? undefined : WAVE_BADGE.get(row.badge);
  return (
    <li
      className={cn(
        'flex min-h-6.5 min-w-0 items-center gap-1.5 text-[13px]',
        row.gone && 'text-muted-foreground',
      )}
    >
      <span className="min-w-11 shrink-0 font-mono text-[11px] text-muted-foreground">
        {row.label}
      </span>
      <span className={cn('min-w-0 flex-1 truncate', row.gone && STRUCK)} title={row.title}>
        {row.title}
      </span>
      {tone === undefined || row.badge === null ? null : <Badge tone={tone}>{row.badge}</Badge>}
      {row.note === null || row.badge === 'dropped' ? null : (
        <span className="whitespace-nowrap text-[11px] text-muted-foreground">{row.note}</span>
      )}
    </li>
  );
}

function PlanColumn({
  title,
  meta,
  waves,
  dropped = [],
}: {
  readonly title: string;
  readonly meta: string;
  readonly waves: readonly (readonly WaveRow[])[];
  readonly dropped?: readonly WaveRow[];
}) {
  return (
    <section aria-label={`Plan ${title}`} className="overflow-hidden rounded-md border bg-card">
      <h4 className="flex items-baseline gap-2 border-b bg-muted/40 px-3 py-2 text-[13px] font-semibold">
        {title}
        <span className="text-xs font-normal text-muted-foreground">{meta}</span>
      </h4>
      {waves.length === 0 && dropped.length === 0 ? (
        <p className={cn(MUTED, 'px-3 py-2')}>No waves yet.</p>
      ) : (
        <ol className="flex flex-col divide-y divide-dashed">
          {waves.map((rows, index) => (
            <li
              // biome-ignore lint/suspicious/noArrayIndexKey: a wave is its place in the plan
              key={index}
              className="flex flex-col gap-0.5 px-3 pt-1.5 pb-2"
            >
              <span className="py-0.5 text-[11px] font-semibold text-muted-foreground">
                {`Wave ${String(index + 1)}`}
              </span>
              <ul className="flex flex-col">
                {rows.map((row) => (
                  <WaveLine key={row.key} row={row} />
                ))}
              </ul>
            </li>
          ))}
          {dropped.length === 0 ? null : (
            <li aria-label="Dropped" className="px-3 pt-1.5 pb-2">
              <ul className="flex flex-col">
                {dropped.map((row) => (
                  <WaveLine key={row.key} row={row} />
                ))}
              </ul>
            </li>
          )}
        </ol>
      )}
    </section>
  );
}

// ── The view ────────────────────────────────────────────────────────────────

// The version it writes, named three ways: "v2", "plan v2", "Plan v2".
function namesOf(version: number | null): { short: string; name: string; title: string } {
  if (version === null) {
    return { short: 'the new plan', name: 'the new plan', title: 'The new plan' };
  }
  const v = `v${String(version)}`;
  return { short: v, name: `plan ${v}`, title: `Plan ${v}` };
}

// "28 Sep, intake 1": when the version replaced was written, and by what.
function baseMetaOf(
  base: NonNullable<ReworkModel['base']>,
  intakeNumbers: ReadonlyMap<string, number>,
): string {
  const number = base.source.id === null ? undefined : intakeNumbers.get(base.source.id);
  let by = '';
  if (base.source.feature === 'manual') by = ', by hand';
  else if (number !== undefined) by = `, intake ${String(number)}`;
  return `${dayMonth(base.createdAt)}${by}`;
}

// Proposed, a draft, or recorded once approved.
function stageOf(version: ProposalVersionView, model: ReworkModel): string {
  if (model.next.recorded) return 'recorded';
  return version.submitted ? 'proposed' : `draft ${String(version.version)}`;
}

// The new plan's high-level design (_plans/high-level-design/plan.md, 8.3): its waves hold the
// proposal's keys, each named as the plan's own wave rows name it (an existing change request by
// its number). Null without a plan or without one.
function reworkHighLevel(
  version: ProposalVersionView,
  model: ReworkModel,
  areaLabel: AreaLabelOf,
): HighLevelDesignModel | null {
  const plan = version.proposal.epicPlan;
  if (plan === undefined) return null;
  const rows = new Map(model.next.waves.flat().map((row) => [row.key, row]));
  return fromEpicPlan(
    plan.highLevel,
    plan,
    (key) => {
      const row = rows.get(key);
      return row === undefined ? null : { label: row.label, title: row.title };
    },
    { areaLabel: (id, repositoryId) => areaLabel(repositoryId, id).path },
  );
}

// Which version, what it replaces and what it does, kept in view while the proposal scrolls; and
// the new plan's high-level design, one click away from the first screen. A rework is answered in
// the conversation: no comment on it, no changed mark (high-level-design 8.3).
function Strip({
  version,
  model,
  stage,
  highLevel,
  workItemRef,
}: {
  readonly version: ProposalVersionView;
  readonly model: ReworkModel;
  readonly stage: string;
  readonly highLevel: HighLevelDesignModel | null;
  readonly workItemRef: string;
}) {
  const { base } = model;
  return (
    <div className="sticky top-0 z-10 flex flex-wrap items-center gap-x-3 gap-y-1 border-b bg-card px-5 py-2 text-xs text-muted-foreground">
      <span>
        <b className="font-semibold text-foreground">{namesOf(model.next.version).title}</b>,{' '}
        {stage}
        {version.submitted ? null : (
          <>
            , updated <RelativeTime iso={version.createdAt} />
          </>
        )}
      </span>
      {base === null ? null : (
        <span>{`replaces v${String(base.version)} of ${dayMonth(base.createdAt)}`}</span>
      )}
      <span>{countsWords(model.counts)}</span>
      <HighLevelDesignDialog
        model={highLevel}
        title={`${namesOf(model.next.version).title}: ${workItemRef}’s high-level design`}
        className="ml-auto h-6.5 px-2 text-xs"
      />
    </div>
  );
}

// Cards, or what it means that there are none.
function Cards<T>({
  items,
  empty,
  children,
}: {
  readonly items: readonly T[];
  readonly empty: string;
  readonly children: (item: T) => ReactNode;
}) {
  if (items.length === 0) return <p className={MUTED}>{empty}</p>;
  return <div className="flex flex-col gap-2">{items.map((item) => children(item))}</div>;
}

// The two versions' waves side by side, and the whole of the new one folded under them.
function PlanCompare({
  version,
  model,
  stage,
  workItemRef,
  intakeNumbers,
  repositoryName,
  areaLabel,
}: {
  readonly version: ProposalVersionView;
  readonly model: ReworkModel;
  readonly stage: string;
  readonly workItemRef: string;
  readonly intakeNumbers: ReadonlyMap<string, number>;
  readonly repositoryName: (id: string) => string;
  readonly areaLabel: AreaLabelOf;
}) {
  const { base, next } = model;
  const names = namesOf(next.version);
  const proposal = version.proposal;
  const before = next.version === null ? 'the plan before' : `v${String(next.version - 1)}`;
  return (
    <>
      <div className="grid grid-cols-1 gap-3 @lg:grid-cols-2">
        {base === null ? null : (
          <PlanColumn
            title={`v${String(base.version)}`}
            meta={baseMetaOf(base, intakeNumbers)}
            waves={base.waves}
          />
        )}
        <PlanColumn title={names.short} meta={stage} waves={next.waves} dropped={next.dropped} />
      </div>
      {base === null ? (
        <p className="text-xs text-muted-foreground">
          {next.recorded
            ? `This rework replaced ${before} when it was approved; the Epic keeps only its latest plan to show.`
            : `${workItemRef}’s plan as it stands could not be read.`}
        </p>
      ) : null}
      {proposal.epicPlan === undefined ? null : (
        <Disclosure
          summary={`All of ${names.name}: goals, components, entities, risks and rollout`}
          summaryClassName="text-xs text-muted-foreground"
        >
          <EpicPlanView
            plan={proposal.epicPlan}
            workItemRef={workItemRef}
            part={plainPart}
            repositoryName={repositoryName}
            areaLabel={areaLabel}
            titleOf={(key) => proposal.changeRequests?.find((cr) => cr.key === key)?.title ?? key}
            // The strip above carries it already, one click from the first screen.
            withHighLevel={false}
          />
        </Disclosure>
      )}
    </>
  );
}

function compareTitle(model: ReworkModel): string {
  const { base, next } = model;
  const was = base?.version ?? (next.version === null ? null : next.version - 1);
  return was === null
    ? 'The plan, before and after'
    : `The plan, v${String(was)} and ${namesOf(next.version).short}`;
}

// The analyst proposes no new plan: its verdict, with why.
function NoPlan({ verdict }: { readonly verdict: ProposalVersionView['proposal']['verdict'] }) {
  if (verdict?.outcome === undefined || verdict.outcome === 'proceed') return null;
  return (
    <Banner tone="warning" className="mx-5 mt-3">
      <div className="flex flex-col gap-1">
        <b>The analyst proposes no new plan</b>
        <Brief items={verdict.reason ?? []} className={cn('block', AGENT_VOICE)} />
      </div>
    </Banner>
  );
}

export function ReworkProposalView(props: ReworkProposalViewProps) {
  const { version, intake, model, workItemRef } = props;
  const names = namesOf(model.next.version);
  const stage = stageOf(version, model);
  const approved = intake.status === 'approved';

  return (
    <div className="@container flex flex-col">
      <Strip
        version={version}
        model={model}
        stage={stage}
        highLevel={reworkHighLevel(version, model, props.areaLabel)}
        workItemRef={workItemRef}
      />
      <NoPlan verdict={version.proposal.verdict} />

      {props.epicUnread ? (
        <p role="status" className="px-5 pt-3 text-xs text-destructive">
          {workItemRef}’s change requests could not be read, so they are not named here. Reload to
          try again.
        </p>
      ) : null}

      <div className="flex flex-col divide-y px-5 pt-1 pb-8">
        <Section title="Why">
          <p className={cn(MUTED, 'max-w-[72ch] whitespace-pre-wrap')}>{intake.reason}</p>
        </Section>

        <Section title="What changes in the plan" meta="decisions and contracts">
          <PlanChanges model={model} hasPlan={version.proposal.epicPlan !== undefined} />
        </Section>

        <Section title="Drafts" meta="each kept, restated or dropped, by name">
          <Cards
            items={model.drafts}
            empty={`${workItemRef} has no drafts: every change request has started.`}
          >
            {(draft) => <DraftCard key={draft.ref.id} draft={draft} areaLabel={props.areaLabel} />}
          </Cards>
        </Section>

        <Section title="New change requests">
          <Cards
            items={model.created}
            empty={
              version.submitted ? `None: ${names.name} needs no new change request.` : 'None yet.'
            }
          >
            {(created) => (
              <NewCard
                key={created.entry.key}
                created={created}
                repositoryName={props.repositoryName}
                areaLabel={props.areaLabel}
              />
            )}
          </Cards>
        </Section>

        <Section title="Started change requests" meta="told what changes, never changed">
          <Cards
            items={model.started}
            empty={`None of ${workItemRef}’s change requests is running.`}
          >
            {(one) => (
              <StartedCard
                key={one.ref.id}
                started={one}
                nextName={names.short}
                approved={approved}
              />
            )}
          </Cards>
        </Section>

        <Section title={compareTitle(model)}>
          <PlanCompare
            version={version}
            model={model}
            stage={stage}
            workItemRef={workItemRef}
            intakeNumbers={props.intakeNumbers}
            repositoryName={props.repositoryName}
            areaLabel={props.areaLabel}
          />
        </Section>
      </div>
    </div>
  );
}
