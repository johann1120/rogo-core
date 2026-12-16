'use client';

// A change request's retrospectives (_plans/cr-retro/run-retrospective-service.md, 7.2): a card
// per type — its state, run or run again, when and why it ran and whether on a snapshot, what it
// cost — then the synopsis, the findings with their decisions, and the follow-up thread. It
// refetches whenever the CR's room says a retrospective ended, a question was answered or a
// finding was decided (7.5).

import type { RunRetrospectivesPageWire, RunRetrospectiveWire } from '@rogo/api-schemas';
import { errorMessage, formatDuration } from '@rogo/api-schemas/primitives';
import { useCallback, useId, useMemo, useState } from 'react';
import { useRetrospectivesLive } from '@/run-insights/hooks/useRetrospectivesLive';
import {
  askFollowUp,
  decideFinding,
  fetchRunRetrospectives,
  fileFinding,
  runRetrospective,
} from '@/run-insights/lib/runRetrospectivesClient';
import { Banner } from '@/shared/components/ui/banner';
import { Button } from '@/shared/components/ui/button';
import { Disclosure } from '@/shared/components/ui/disclosure';
import { EmptyState } from '@/shared/components/ui/empty-state';
import { Field } from '@/shared/components/ui/field';
import { Label } from '@/shared/components/ui/label';
import { LocalTime } from '@/shared/components/ui/local-time';
import { Pill } from '@/shared/components/ui/pill';
import { Textarea } from '@/shared/components/ui/textarea';
import { useBrowserApi } from '@/shared/lib/browserApi';
import { formatUsageOrLegacy } from '@/shared/lib/formatUsage';
import { retrospectiveStateChip } from '@/shared/lib/status';

import { type FindingActions, FindingItem } from './FindingItem';
import { FollowUpThread } from './FollowUpThread';

type TypeOnPage = RunRetrospectivesPageWire['types'][number];

const TRIGGER: Record<TypeOnPage['trigger'], string> = {
  auto: 'Runs by itself when the change request completes.',
  offered: 'Offered: run it if you want it.',
  manual: 'Run by hand.',
};

const REQUESTED: Record<RunRetrospectiveWire['trigger'], string> = {
  auto: 'by itself',
  offered: 'from the offer',
  manual: 'by hand',
};

// The analysis's money in the shared wording — its tokens beside it and the ~ of an estimate
// (tokens-and-cost-everywhere 5.2). A reply from before the usage travelled reads "tokens not
// recorded"; an analysis that recorded nothing has no money to show.
function moneyOf(cost: NonNullable<RunRetrospectiveWire['cost']>) {
  return cost.usage === undefined && cost.costUsd === null
    ? null
    : formatUsageOrLegacy(cost.usage, cost.costUsd);
}

// The cost line: the money, then its time and model.
function costLine(cost: RunRetrospectiveWire['cost']): string | null {
  if (cost === null) return null;
  const parts = [
    moneyOf(cost)?.text ?? null,
    cost.durationMs === null ? null : formatDuration(cost.durationMs, { style: 'seconds' }),
    cost.model,
  ].filter((part): part is string => part !== null);
  return parts.length === 0 ? null : parts.join(' · ');
}

function RunForm({
  label,
  run,
}: {
  readonly label: string;
  readonly run: (note: string) => Promise<void>;
}) {
  const id = useId();
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      await run(note);
      setNote('');
    } catch (error_) {
      setError(errorMessage(error_, 'It did not start'));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex flex-col gap-2">
      <Disclosure summary="Add a note" summaryClassName="text-xs text-muted-foreground">
        <Field>
          <Label htmlFor={`${id}-note`}>A note for the analyst (optional)</Label>
          <Textarea
            id={`${id}-note`}
            value={note}
            rows={2}
            maxLength={2000}
            onChange={(event) => {
              setNote(event.target.value);
            }}
            placeholder="Why did the developer step run three times?"
          />
        </Field>
      </Disclosure>
      <div className="flex items-center gap-2">
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={busy}
          onClick={() => void submit()}
        >
          {busy ? 'Starting…' : label}
        </Button>
        {error !== null && <span className="text-xs text-destructive">{error}</span>}
      </div>
    </div>
  );
}

function Retrospective({
  crId,
  retro,
  steps,
  actions,
  ask,
  onChanged,
}: {
  readonly crId: string;
  readonly retro: RunRetrospectiveWire;
  readonly steps: ReadonlyMap<string, string>;
  readonly actions: FindingActions;
  readonly ask: (question: string) => Promise<void>;
  readonly onChanged: () => void;
}) {
  const cost = costLine(retro.cost);
  const costTooltip = retro.cost === null ? null : (moneyOf(retro.cost)?.tooltip ?? null);
  return (
    <div className="flex flex-col gap-3" data-testid="run-retrospective">
      <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        <Pill className={retrospectiveStateChip(retro.state)}>{retro.state}</Pill>
        <LocalTime iso={retro.createdAt} style="stamp" />
        <span>
          · run {REQUESTED[retro.trigger]}
          {retro.requestedBy.kind === 'person' ? ` by ${retro.requestedBy.id}` : ''}
        </span>
        {retro.onSnapshot && <span>· on a snapshot of the unfinished change request</span>}
        {cost !== null && (
          <span
            data-testid="retrospective-cost"
            {...(costTooltip !== null && { title: costTooltip })}
          >
            · {cost}
          </span>
        )}
      </div>
      {retro.note !== null && <p className="text-xs">Note: {retro.note}</p>}
      {retro.state === 'queued' && (
        <p className="text-sm text-muted-foreground">
          Queued: it starts when the one before it ends.
        </p>
      )}
      {retro.state === 'running' && (
        <p className="text-sm text-muted-foreground">Running: the analyst is reading the run.</p>
      )}
      {retro.state === 'failed' && (
        <p className="text-sm text-destructive">It did not finish: {retro.failure}</p>
      )}
      {retro.state === 'finished' && (
        <>
          <p className="whitespace-pre-wrap text-sm">{retro.synopsis}</p>
          {retro.findings.length === 0 ? (
            <p className="text-sm text-muted-foreground">No findings.</p>
          ) : (
            <ul className="flex flex-col gap-3" aria-label="Findings">
              {retro.findings.map((finding) => (
                <FindingItem
                  key={finding.id}
                  crId={crId}
                  finding={finding}
                  steps={steps}
                  actions={actions}
                  onChanged={onChanged}
                />
              ))}
            </ul>
          )}
          <FollowUpThread retrospectiveId={retro.id} followUps={retro.followUps} ask={ask} />
        </>
      )}
    </div>
  );
}

function TypeCard({
  type,
  retros,
  ...rest
}: {
  readonly type: TypeOnPage;
  readonly retros: readonly RunRetrospectiveWire[];
  readonly crId: string;
  readonly steps: ReadonlyMap<string, string>;
  readonly actions: FindingActions;
  readonly run: (typeId: string, note: string) => Promise<void>;
  readonly ask: (retroId: string, question: string) => Promise<void>;
  readonly onChanged: () => void;
}) {
  const [latest, ...earlier] = retros;
  const moving = latest?.state === 'queued' || latest?.state === 'running';
  return (
    <section
      aria-label={type.title}
      className="flex flex-col gap-3 rounded-lg border bg-card p-4"
      data-testid="retrospective-type"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex flex-col gap-1">
          <h2 className="text-base font-semibold">{type.title}</h2>
          <p className="text-sm text-muted-foreground">{type.purpose}</p>
          <p className="text-xs text-muted-foreground">{TRIGGER[type.trigger]}</p>
        </div>
        {!moving && (
          <RunForm
            label={latest === undefined ? 'Run' : 'Run again'}
            run={(note) => rest.run(type.id, note)}
          />
        )}
      </div>
      {latest === undefined ? (
        <p className="text-sm text-muted-foreground">Not run yet.</p>
      ) : (
        <Retrospective
          crId={rest.crId}
          retro={latest}
          steps={rest.steps}
          actions={rest.actions}
          ask={(question) => rest.ask(latest.id, question)}
          onChanged={rest.onChanged}
        />
      )}
      {earlier.length > 0 && (
        <Disclosure summary={`Earlier runs (${String(earlier.length)})`} summaryClassName="text-xs">
          <ul className="flex flex-col gap-4 pt-2">
            {earlier.map((retro) => (
              <li key={retro.id}>
                <Retrospective
                  crId={rest.crId}
                  retro={retro}
                  steps={rest.steps}
                  actions={rest.actions}
                  ask={(question) => rest.ask(retro.id, question)}
                  onChanged={rest.onChanged}
                />
              </li>
            ))}
          </ul>
        </Disclosure>
      )}
    </section>
  );
}

export function RetrospectivesView({
  crId,
  initial,
  steps: stepPairs,
}: {
  readonly crId: string;
  readonly initial: RunRetrospectivesPageWire;
  // [activity record id, step] pairs: evidence opens the step's card.
  readonly steps: readonly (readonly [string, string])[];
}) {
  const api = useBrowserApi();
  const [page, setPage] = useState(initial);
  const steps = useMemo(() => new Map(stepPairs), [stepPairs]);

  const refetch = useCallback(async (): Promise<void> => {
    try {
      setPage(await fetchRunRetrospectives(api, crId));
    } catch {
      // The next event or poll tries again; the page keeps what it has.
    }
  }, [api, crId]);

  const moving = page.retrospectives.some(
    (r) =>
      r.state === 'queued' ||
      r.state === 'running' ||
      r.followUps.some((f) => f.state === 'queued' || f.state === 'running') ||
      r.findings.some((f) => f.filing === 'pending'),
  );
  useRetrospectivesLive({
    crId,
    apiUrl: api.apiUrl,
    accessToken: api.accessToken,
    moving,
    onChange: () => void refetch(),
  });

  const actions = useMemo<FindingActions>(
    () => ({
      decide: (findingId, decision, fixedIn) =>
        decideFinding(api, findingId, decision, undefined, fixedIn),
      file: (findingId) => fileFinding(api, findingId),
    }),
    [api],
  );
  const run = useCallback(
    async (typeId: string, note: string, offered = false): Promise<void> => {
      await runRetrospective(api, crId, { typeId, note, offered });
      await refetch();
    },
    [api, crId, refetch],
  );
  const ask = useCallback(
    async (retroId: string, question: string): Promise<void> => {
      await askFollowUp(api, crId, retroId, question);
      await refetch();
    },
    [api, crId, refetch],
  );
  const finished = ['completed', 'failed', 'cancelled'].includes(page.crStatus);

  return (
    <div className="flex flex-col gap-6">
      {page.record === 'none' && (
        <Banner tone="info" data-testid="no-record">
          {finished
            ? 'No run record: this change request ran before runs were recorded, so there is nothing to look back on.'
            : 'No run record yet. Running one by hand takes a snapshot of the change request as it is now.'}
        </Banner>
      )}
      {page.offer.length > 0 && (
        <Banner
          tone="info"
          className="flex flex-wrap items-center gap-3"
          data-testid="retrospectives-offer"
        >
          <span>
            This change request {page.crStatus === 'failed' ? 'failed' : 'was cancelled'}. Look back
            on it?
          </span>
          {page.offer.map((typeId) => {
            const type = page.types.find((t) => t.id === typeId);
            return (
              <Button
                key={typeId}
                type="button"
                size="sm"
                onClick={() => void run(typeId, '', true)}
              >
                {type?.title ?? typeId}
              </Button>
            );
          })}
        </Banner>
      )}
      {page.types.length === 0 ? (
        <EmptyState title="No retrospective types" description="This stack registers none." />
      ) : (
        page.types.map((type) => (
          <TypeCard
            key={type.id}
            type={type}
            retros={page.retrospectives.filter((r) => r.typeId === type.id).toReversed()}
            crId={crId}
            steps={steps}
            actions={actions}
            run={(typeId, note) => run(typeId, note)}
            ask={ask}
            onChanged={() => void refetch()}
          />
        ))
      )}
    </div>
  );
}
