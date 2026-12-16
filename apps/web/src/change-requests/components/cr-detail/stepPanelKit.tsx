'use client';

// The shared vocabulary every step panel is built from.
//
// Each stage of the pipeline produces a rich structured payload and, until
// these panels existed, showed it as JSON. Writing one bespoke renderer per
// stage would have traded that for five inconsistent screens, so the layout
// language lives here: a `Section` is something you must read, a `Fold` is
// something you may want to check, and both wear the same heading so the page
// reads as one list — half of it open.

import { isRecord } from '@rogo/api-schemas/primitives';
import { Children, isValidElement, type ReactNode } from 'react';
import type { ZodType } from 'zod';
import { activityRole } from '@/change-requests/lib/activityRole';
import { contractPayloadOf, levelRecordOf, onlySubmitted } from '@/change-requests/lib/delivery';
import { type StepState, shortSha } from '@/change-requests/lib/stepState';
import { Brief } from '@/shared/components/ui/brief';
import { Button } from '@/shared/components/ui/button';
import { Disclosure } from '@/shared/components/ui/disclosure';
import { Facts } from '@/shared/components/ui/facts';
import { Pill } from '@/shared/components/ui/pill';
import { useNowSeconds } from '@/shared/hooks/useNow';
import { AGENT_VOICE } from '@/shared/lib/status';
import { cn } from '@/shared/lib/utils';
import { formatDuration, formatStamp } from '../../../shared/lib/formatDuration';
import type { ActivityRecordRow, ResolvedAgentForActivity } from '../../lib/snapshotTypes';
import { isRunning } from '../WorkflowGraph/stepMeta';
import { CitationChip } from './kit/CitationChip';

export function Section({
  title,
  hint,
  children,
}: {
  readonly title: string;
  readonly hint?: string;
  readonly children: React.ReactNode;
}) {
  return (
    <section className="space-y-1.5">
      <h3 className="text-xs font-medium text-muted-foreground">{title}</h3>
      {hint !== undefined && <p className="text-xs text-muted-foreground">{hint}</p>}
      {children}
    </section>
  );
}

// The heading every fold on the step card wears — Result, Files, Runs, Technical details and
// each `Fold`: small, muted, sentence case (_plans/cr-focus-view-declutter.md 5.3).
export const FOLD_HEADING = 'text-xs text-muted-foreground';

// Secondary detail. Collapsed, because leaving it open turns a two-line
// verdict into six screens of reading and buries the line that mattered.
export function Fold({
  title,
  hint,
  children,
}: {
  readonly title: string;
  readonly hint?: string;
  readonly children: React.ReactNode;
}) {
  return (
    <Disclosure
      className="rounded border"
      summaryClassName={cn('px-2 py-1.5', FOLD_HEADING)}
      summary={title}
    >
      <div className="space-y-1.5 border-t p-2">
        {hint !== undefined && <p className="text-xs text-muted-foreground">{hint}</p>}
        {children}
      </div>
    </Disclosure>
  );
}

// A `Disclosure` styled as a row rather than a box — one line closed, its
// detail underneath when opened. `RequirementRow`, `ComponentRow`, plan
// phases: anywhere a list stays N lines for N items and each row expands for
// its own detail.
export function RowDetails({
  summary,
  children,
  className,
}: {
  readonly summary: ReactNode;
  readonly children: ReactNode;
  readonly className?: string;
}) {
  return (
    <Disclosure className={className} summary={summary}>
      {children}
    </Disclosure>
  );
}

// The chips row every panel opens with — 1 to 4 `Pill`s that classify the
// outcome. A `<ul>`, not a row of spans: a screen reader gets a list, not an
// unlabelled run of text.

// What the agent says it did, in its own words — first on every step panel that has it, so it
// is found in one place. Nothing when it said nothing.
export function AgentNote({ items }: { readonly items: readonly string[] }) {
  if (items.length === 0) return null;
  return (
    <div data-testid="agent-note" className={cn('flex flex-col gap-1', AGENT_VOICE)}>
      <div className="text-[11px] font-medium tracking-wide text-muted-foreground uppercase">
        Agent&apos;s note
      </div>
      <Brief items={items} />
    </div>
  );
}

export function Highlights({ children }: { readonly children: ReactNode }) {
  return (
    <ul aria-label="Highlights" className="flex flex-wrap items-center gap-1.5">
      {Children.toArray(children).map((child, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: no id exists for an arbitrary highlight chip — position is the only identity
        <li key={i} className="contents">
          {child}
        </li>
      ))}
    </ul>
  );
}

// The panel's one-line claim. A rationale reads muted; a claim reads at full
// weight. When the verdict is not the happy path, the reason IS the summary —
// callers pass `tone="rationale"` for that case.
// A `<p>` unless a `Facts` list or a `Brief` rides inside it: a `<ul>` or a
// `<details>` inside a `<p>` is invalid HTML (the browser closes the paragraph
// early), so that summary is a `<div>` in the same clothes.
export function Summary({
  tone = 'claim',
  children,
}: {
  readonly tone?: 'rationale' | 'claim';
  readonly children: ReactNode;
}) {
  const className = tone === 'rationale' ? 'text-xs text-muted-foreground' : 'text-sm';
  const hasFacts = Children.toArray(children).some(
    (child) => isValidElement(child) && (child.type === Facts || child.type === Brief),
  );
  if (hasFacts) return <div className={className}>{children}</div>;
  return <p className={className}>{children}</p>;
}

// `'1 phase' / '3 phases'` — muted unless `tone` marks it a warning. Renders
// nothing for a count of 0: an empty state is a sentence elsewhere, not a
// zero-count chip nobody asked for.
export function CountPill({
  n,
  noun,
  tone,
}: {
  readonly n: number;
  readonly noun: string;
  readonly tone?: string;
}) {
  if (n === 0) return null;
  return (
    <span
      className={`rounded-full px-2 py-0.5 text-xs ${tone ?? 'bg-muted text-muted-foreground'}`}
    >
      {n} {n === 1 ? noun : `${noun}s`}
    </span>
  );
}

// `schema.safeParse(contractPayload(record))` — every new panel starts here.
// A shape that fails to parse renders one muted line, never a throw.
export function parsePayload<T>(
  record: { readonly outputData?: Record<string, unknown> | null } | null,
  schema: ZodType<T>,
): T | null {
  const payload = contractPayload(record);
  if (payload === null) return null;
  const result = schema.safeParse(payload);
  return result.success ? result.data : null;
}

export function PlainList({
  label,
  items,
  muted = false,
}: {
  readonly label: string;
  readonly items: readonly string[];
  readonly muted?: boolean;
}) {
  if (items.length === 0) return null;
  return (
    <Section title={label}>
      <Facts items={items} muted={muted} />
    </Section>
  );
}

// A citation is the whole point of the trace spine — `path:line`, monospaced,
// never buried in prose.
// A citation is evidence for the claim above it — the file:line the AI
// actually read, not necessarily a file that will change — so it is labelled
// and paired with WHY it was cited (`justification`), never bare path:line
// left for the reader to guess at.
// `crId`/`apiUrl`/`accessToken` are optional: a caller that has them gets a
// clickable `CitationChip` (opens the real file, scrolled to the line); one
// that doesn't (or a citation with no path) falls back to plain text, same
// address as before rather than a dead button.
export function Citations({
  items,
  crId,
  apiUrl,
  accessToken,
}: {
  readonly items: readonly Record<string, unknown>[];
  readonly crId?: string | undefined;
  readonly apiUrl?: string | undefined;
  readonly accessToken?: string | undefined;
}) {
  if (items.length === 0) return null;
  const canOpen = crId !== undefined && apiUrl !== undefined && accessToken !== undefined;
  return (
    <div className="mt-1 space-y-0.5">
      <div className="text-xs font-medium text-muted-foreground">Citations</div>
      <ul className="space-y-0.5 text-xs">
        {items.map((c, i) => {
          const path = str(c['path']);
          const line = typeof c['line'] === 'number' ? c['line'] : undefined;
          const justification = str(c['justification']);
          return (
            <li
              key={`${path}:${String(line)}-${String(i)}`}
              className="break-all text-muted-foreground"
            >
              {canOpen ? (
                <CitationChip
                  path={path}
                  line={line}
                  crId={crId}
                  apiUrl={apiUrl}
                  accessToken={accessToken}
                />
              ) : (
                <span className="font-mono text-foreground">
                  {path}
                  {line === undefined ? '' : `:${String(line)}`}
                </span>
              )}
              {justification !== '' && <> — {justification}</>}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

// Safe stringify for untyped payload values — never yields "[object Object]".
export function str(value: unknown, fallback = ''): string {
  return typeof value === 'string' && value !== '' ? value : fallback;
}

// A payload field that is a list of plain strings, or of `{id, reason}` rows
// (both shapes occur across the contracts).
export function strList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((v) => {
      if (typeof v === 'string') return v;
      if (typeof v !== 'object' || v === null) return '';
      const row = v as Record<string, unknown>;
      const id = str(row['id']);
      const reason = str(row['reason']);
      if (id !== '' && reason !== '') return `${id} — ${reason}`;
      return id === '' ? reason : id;
    })
    .filter((s) => s !== '');
}

// The structured payload of a contract step.
//
// Two keys can hold it, and a panel that reads only the first calls a step
// that plainly succeeded "not produced yet":
//   • `payload`  — written when the contract FINALIZED (headless runs, and
//                  interactive runs once `finalizeContractOutput` ran).
//   • `submitted` — the accepted `submit_*` payload, mirrored into the draft
//                  the moment the gate accepted it. Present on every record
//                  whose session actually submitted, finalized or not.
// `submitted` is the same validated object; only the rendering and the
// hoisted routing come later. So a record carrying it HAS a verdict, and the
// panel says so.
export function contractPayload(
  record: { readonly outputData?: Record<string, unknown> | null } | null,
): Record<string, unknown> | null {
  return contractPayloadOf(record);
}

// True when the step submitted but its contract never finalized — the payload
// is real, the rendered documents and the hoisted routing are missing. Worth
// saying out loud: downstream steps read the routing, not the payload.
//
// `waitingFor` is the guard, and it is the whole point. Finalizing happens
// AFTER the owner resolves the ticket, so a step parked on them always has
// `submitted` and never `payload` — which made this fire on every step, every
// time, in exactly the moment the owner was looking at it. A warning that is
// always on is not a warning; it taught people to read "not finalized" as
// background noise on the one screen where a real one would matter.
export function isUnfinalized(
  record: { readonly outputData?: Record<string, unknown> | null } | null,
): boolean {
  if (levelRecordOf(record)?.record['waitingFor'] !== undefined) return false;
  return onlySubmitted(record);
}

export function asRecord(value: unknown): Record<string, unknown> | null {
  return isRecord(value) ? value : null;
}

const STATE_TONE: Record<StepState['kind'], string> = {
  pending: 'text-muted-foreground',
  running: 'text-info',
  waiting: 'text-info',
  'delivered-invalid': 'text-warning',
  done: 'text-success',
  ended: 'text-muted-foreground',
  blocked: 'text-warning',
  // A person stepped in and it stopped for them: calm, it waits on their carry-on.
  stepped_in: 'text-info',
  failed: 'text-destructive',
  // In line for a preview slot: calm, never an attention colour.
  queued: 'text-muted-foreground',
};

// The tone for a derived state, for the few places that colour something
// other than the chip (the cycle chips) — so there is still ONE map.
export function stepStateTone(kind: StepState['kind']): string {
  // eslint-disable-next-line security/detect-object-injection -- closed literal map, typed key
  return STATE_TONE[kind];
}

// The derived state, and nothing else — never the raw record status.
export function StepStateChip({ state }: { readonly state: StepState }) {
  const tone = STATE_TONE[state.kind];
  return (
    <span className={`text-xs font-medium ${tone}`} data-testid="step-state">
      {state.label}
    </span>
  );
}

// The card's header: the step, its phase, its state and how long it took or has been running —
// always the step's LATEST run, whatever Detail is showing (activity-view-rework 2.2). The rest of
// what the header used to carry rides at the top of Detail (`StepMetaLine`).
export function PanelHeader({
  title,
  phase,
  record,
  state,
}: {
  readonly title: string;
  // "Phase 2" for a phase step; null for a change-request step.
  readonly phase: string | null;
  readonly record: ActivityRecordRow | null;
  readonly state: StepState;
}) {
  const nowSec = useNowSeconds(record !== null && isRunning(record));
  const nowMs = nowSec === null ? null : nowSec * 1000;
  return (
    <div className="flex items-baseline gap-3" data-testid="step-header">
      <h2 className="shrink-0 font-semibold">{title}</h2>
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
        {phase !== null && <span data-testid="step-header-phase">{phase}</span>}
        {record !== null && state.kind !== 'waiting' && (
          <span data-testid="step-header-duration">
            {formatDuration(record.startedAt, record.completedAt, nowMs) ?? 'not started'}
          </span>
        )}
      </div>
      <span className="flex shrink-0 items-center gap-2">
        <StepStateChip state={state} />
      </span>
    </div>
  );
}

// The top of Detail: today's header line for the run Detail shows — the role hint, the agent,
// its scope level, the attempt, the duration, the commit receipt, the degraded pill and the run's
// own state (an earlier run picked reads its own, never the latest's).
export function StepMetaLine({
  activityType,
  agent,
  record,
  state,
}: {
  readonly activityType: string;
  readonly agent: ResolvedAgentForActivity | undefined;
  readonly record: ActivityRecordRow | null;
  readonly state: StepState;
}) {
  const role = activityRole(activityType);
  const nowSec = useNowSeconds(record !== null && isRunning(record));
  const nowMs = nowSec === null ? null : nowSec * 1000;
  const receipt = state.kind === 'done' ? state.receipt : null;
  // Phase 10 — the executor marks a record `degraded` when the step's
  // deliverable came through a lesser path (a gate that passed on
  // exhaustion, a synthesized fallback). Shown beside the state, never
  // instead of it.
  const degraded = levelRecordOf(record)?.run.degraded === true;
  return (
    <div className="flex items-baseline gap-3" data-testid="step-meta">
      <RoleHint role={role} />
      {/* One meta line — agent, attempt, duration and the commit receipt are all the same class
          of fact (small print), not a second row. */}
      <div
        className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground"
        data-testid={receipt === null ? undefined : 'step-receipt'}
      >
        <span>{agent?.agentName ?? '(no agent)'}</span>
        <span>{agent?.scopeLevel ?? 'global'}</span>
        {record !== null && state.kind !== 'waiting' && (
          <>
            {record.attemptNumber > 1 && <span>attempt {record.attemptNumber}</span>}
            <span>
              {formatDuration(record.startedAt, record.completedAt, nowMs) ?? 'not started'}
            </span>
          </>
        )}
        {receipt?.sha !== null && receipt !== null && (
          <span className="font-mono">{shortSha(receipt.sha) ?? ''}</span>
        )}
        {receipt?.by !== null && receipt !== null && <span>{receipt.by}</span>}
        {receipt?.at !== null && receipt !== null && <span>{formatStamp(receipt.at)}</span>}
      </div>
      <span className="flex shrink-0 items-center gap-2">
        {degraded && (
          <Pill className="bg-warning/15 text-warning" data-testid="degraded-pill">
            degraded
          </Pill>
        )}
        <StepStateChip state={state} />
      </span>
    </div>
  );
}

// The role sentence collapses behind a "?" affordance next to the title —
// same native-title tooltip pattern as the icon buttons elsewhere (e.g.
// the base conversation's pop-out button) rather than a permanent second line.
function RoleHint({ role }: { readonly role: string | undefined }) {
  if (role === undefined) return null;
  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      className="size-4 shrink-0 rounded-full p-0 text-[10px] text-muted-foreground"
      title={role}
      aria-label={role}
    >
      ?
    </Button>
  );
}
