'use client';

// Before a person continues a waiting step (_plans/initiatives-and-epics/detailed-design-stage4.md,
// 8 "Before a person continues", R16; the prototype's `inputsCheck`, screen 4): whether anything
// landed on main since the change request's base in its functional areas. The page asks with
// `fresh`, so the repository is fetched first; past the api's deadline the last fetch is used and
// this says when that was.
//
// Nothing shows when nothing landed. Otherwise: what landed, the judgement's verdict and reason,
// what landed commit by commit behind a toggle, and two ways on — Update from main and redo (the
// redo dialog, filled from the judgement: its step and note, update from main ticked) or Continue
// anyway (the finding is dismissed until something else lands). It never blocks: the step's own
// panel below works either way.

import type { DispatchReport, InputsCheck as InputsCheckData, RedoTarget } from '@rogo/api-schemas';
import { countOf } from '@rogo/api-schemas/primitives';
import { useEffect, useState } from 'react';
import { dismissFinding, fetchInputsCheck } from '@/dispatch/lib/dispatchClient';
import { Button } from '@/shared/components/ui/button';
import { RelativeTime } from '@/shared/components/ui/relative-time';
import type { BrowserApi } from '@/shared/lib/browserApi';
import { formatStamp } from '@/shared/lib/formatDuration';
import { cn } from '@/shared/lib/utils';

import { LandedIcon } from './DispatchIcons';
import {
  BARE_LOOKUPS,
  type DispatchLookups,
  judgementLine,
  landedWords,
  outOfDateWhy,
} from './dispatchWords';

/**
 * What the redo dialog is filled from: the judgement's step, its note, when it was made, and the
 * judgement itself (a page without the dialog links to it: `?act=redo&from=<judgementId>`).
 */
export interface InputsCheckRedo {
  readonly step: RedoTarget | null;
  readonly note: string | null;
  readonly judgedAt: string | null;
  readonly judgementId: string | null;
}

type Finding = NonNullable<InputsCheckData['finding']>;
type Landed = Extract<Finding, { kind: 'landed' }>;

interface Read {
  readonly check: InputsCheckData;
  // When the fresh read was asked for: a fetch older than it did not finish in time.
  readonly askedAt: number;
}

// The day's judging, when the page has no report to say it: "today's limit" alone.
const UNKNOWN_JUDGED: DispatchReport['judged'] = { today: 0, max: 0 };

function FetchLine({
  read,
  repositoryName,
}: {
  readonly read: Read;
  readonly repositoryName: string;
}) {
  const { fetchedAt } = read.check;
  if (fetchedAt === null) {
    return (
      <span className="text-xs text-warning" data-testid="inputs-check-fetch">
        {repositoryName} has not been fetched yet: what landed may be missing.
      </span>
    );
  }
  const late = Date.parse(fetchedAt) < read.askedAt - 1000;
  if (!late) {
    return (
      <span className="text-xs text-muted-foreground" data-testid="inputs-check-fetch">
        {repositoryName} fetched just now.
      </span>
    );
  }
  return (
    <span className="text-xs text-warning" data-testid="inputs-check-fetch">
      {repositoryName} last fetched {formatStamp(fetchedAt)},{' '}
      <RelativeTime iso={fetchedAt} fallback="earlier" />: the fetch did not finish in time.
    </span>
  );
}

function Commits({
  finding,
  lookups,
}: {
  readonly finding: Landed;
  readonly lookups: DispatchLookups;
}) {
  return (
    <ul
      className="ml-6.5 flex flex-col overflow-hidden rounded-md border bg-card max-sm:ml-0"
      aria-label="What landed"
    >
      {finding.landed.map((commit) => {
        const files = commit.functionalAreas.reduce((sum, area) => sum + area.files, 0);
        const areas = commit.functionalAreas
          .map((area) => lookups.functionalAreaName(commit.repositoryId, area.functionalAreaId))
          .join(', ');
        const who =
          commit.changeRequest === null
            ? 'outside Rogo'
            : `${commit.changeRequest.displayNumber}, a Rogo change request`;
        const where =
          areas === ''
            ? `no functional area claims it, ${countOf(files, 'file')}`
            : `${areas}, ${countOf(files, 'file')}`;
        return (
          <li
            key={`${commit.repositoryId}:${commit.sha}`}
            className="grid grid-cols-[4.25rem_minmax(0,1fr)_auto] items-baseline gap-x-2 border-t px-2.5 py-1.5 text-xs first:border-t-0"
          >
            <code className="font-mono">{commit.sha.slice(0, 7)}</code>
            <span className="truncate text-[13px]">{commit.subject}</span>
            <span className="whitespace-nowrap text-muted-foreground">
              {formatStamp(commit.at)}
            </span>
            <span className="col-start-2 col-end-4 text-muted-foreground">
              {who}; {where}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

export function InputsCheck({
  api,
  changeRequestId,
  lookups = BARE_LOOKUPS,
  judged = null,
  redoLabel,
  onRedo,
  onDismissed,
}: {
  readonly api: BrowserApi;
  readonly changeRequestId: string;
  readonly lookups?: DispatchLookups;
  // The day's judging, from the Dispatcher's report, for "today's limit (50 of 50)".
  readonly judged?: DispatchReport['judged'] | null;
  // The page's name for the step a judgement names; null when it names none it has.
  readonly redoLabel: (step: RedoTarget | null) => string | null;
  // Opens the redo dialog; without it (a change request that cannot be redone now) there is
  // only Continue anyway.
  readonly onRedo?: (fill: InputsCheckRedo) => void;
  readonly onDismissed?: () => void;
}) {
  const [read, setRead] = useState<Read | null>(null);
  const [dismissed, setDismissed] = useState(false);
  const [showCommits, setShowCommits] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const gone = new AbortController();
    const askedAt = Date.now();
    fetchInputsCheck(api, changeRequestId, { fresh: true }).then(
      (check) => {
        if (!gone.signal.aborted) setRead({ check, askedAt });
      },
      () => {
        // Best-effort: a check that cannot be read says nothing, and blocks nothing.
      },
    );
    return () => {
      gone.abort();
    };
  }, [api, changeRequestId]);

  const finding = read?.check.finding ?? null;
  if (read === null) return null;
  if (finding === null || dismissed) return null;

  const repositoryName =
    lookups.repositoryName(finding.changeRequest.repositoryId) ??
    finding.changeRequest.repositoryName;
  const landed = finding.kind === 'landed' ? finding : null;
  const line = landed === null ? null : judgementLine(landed.judgement, judged ?? UNKNOWN_JUDGED);
  const lineText =
    landed?.judgement.status === 'over_budget' && judged === null ? 'today’s limit.' : line?.text;
  const step = landed?.judgement.redo ?? null;
  const label = redoLabel(step);

  const continueAnyway = async (): Promise<void> => {
    setError(null);
    try {
      await dismissFinding(api, read.check.customerId, finding.key);
      setDismissed(true);
      onDismissed?.();
    } catch (error_) {
      setError(
        error_ instanceof Error
          ? `The finding was not dismissed: ${error_.message}`
          : 'The finding was not dismissed.',
      );
    }
  };

  return (
    <section
      aria-label="What landed since its base"
      className="flex flex-col gap-2 rounded-md border border-foreground/20 bg-muted/45 px-3.5 py-3 text-[13px] leading-5 motion-safe:animate-[rogo-fade-in_200ms_ease-out]"
      data-testid="inputs-check"
    >
      <div className="flex items-start gap-2.5">
        <LandedIcon className="mt-0.5 size-3.75 text-foreground" />
        <p>
          {landed === null ? (
            outOfDateWhy(finding, lookups)
          ) : (
            <>
              <b className="font-semibold">
                {landed.basis.kind === 'base'
                  ? 'Since this change request’s base:'
                  : 'Since this change request was written:'}
              </b>{' '}
              {landedWords(landed, lookups)}.
            </>
          )}
        </p>
      </div>

      {line !== null && (
        <p
          className="flex items-baseline gap-1.5 pl-6.5 text-muted-foreground"
          data-testid="inputs-check-judgement"
        >
          <span className={cn('shrink-0', line.judged ? 'font-semibold text-info' : 'font-medium')}>
            {line.label}
          </span>
          <span>{lineText}</span>
        </p>
      )}

      {showCommits && landed !== null && <Commits finding={landed} lookups={lookups} />}

      <div className="flex flex-wrap items-center gap-2 pl-6.5 max-sm:pl-0">
        {onRedo !== undefined && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="max-sm:h-auto max-sm:min-h-8 max-sm:whitespace-normal max-sm:py-1.5 max-sm:text-left"
            onClick={() => {
              onRedo({
                step,
                note: landed?.judgement.note ?? null,
                judgedAt: landed?.judgement.at ?? null,
                judgementId: landed?.judgement.id ?? null,
              });
            }}
          >
            {label === null
              ? 'Update from main and redo a step'
              : `Update from main and redo from ${label}`}
          </Button>
        )}
        <Button type="button" variant="ghost" size="sm" onClick={() => void continueAnyway()}>
          Continue anyway
        </Button>
        {landed !== null && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            aria-expanded={showCommits}
            onClick={() => {
              setShowCommits((open) => !open);
            }}
          >
            {showCommits ? 'Hide what landed' : 'Show what landed'}
          </Button>
        )}
        <span className="ml-auto max-sm:ml-0">
          <FetchLine read={read} repositoryName={repositoryName} />
        </span>
      </div>
      {error !== null && (
        <p className="pl-6.5 text-destructive" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
