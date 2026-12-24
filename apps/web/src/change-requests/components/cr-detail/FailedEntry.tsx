'use client';

// One entry of a round's failed list (obligation-list-review-and-scoped-revision 2.2), drawn the
// same way wherever it shows: on a doer's obligation ledger (`ObligationLedger.tsx`) and on the
// gate cycles tab (`GateCycleView.tsx`). Its source — a failed `failed` pill, what kind of
// rejection, whose — and its body: a reviewer's dispute names the producer and obligation with
// the reason and what the work must hold to; a verification its failing output, folded, and the
// files it names; a person their comment. The entries are `gateCycleModel.ts`'s.

import { Disclosure } from '@/shared/components/ui/disclosure';
import { Markdown } from '@/shared/components/ui/markdown';
import { Pill } from '@/shared/components/ui/pill';
import { AGENT_VOICE, attestationChip } from '@/shared/lib/status';
import { cn } from '@/shared/lib/utils';

import type {
  FailedEntry,
  PersonFailedEntry,
  ReviewerFailedEntry,
  VerifierFailedEntry,
} from './gateCycleModel';

type LabelOf = (activityType: string) => string;

// What an entry is about — its React key before duplicates are numbered.
function entryKey(entry: FailedEntry): string {
  switch (entry.source) {
    case 'plan': {
      return `plan|${entry.phaseId}|${entry.stepId}|${entry.deliveryRecordId}`;
    }
    case 'reviewer': {
      return (
        entry.origin?.id ??
        `reviewer|${entry.reviewer}|${entry.producer}|${entry.obligationId ?? 'defect'}`
      );
    }
    case 'verifier': {
      return `verifier|${entry.reviewer}|${entry.recordId ?? ''}`;
    }
    case 'person': {
      return `person|${entry.reviewer}|${entry.recordId ?? ''}|${entry.comment}`;
    }
  }
}

/** Each entry with a React key: what it is about, numbered when the list repeats it. */
export function keyedEntries(
  entries: readonly FailedEntry[],
): { readonly key: string; readonly entry: FailedEntry }[] {
  const seen = new Map<string, number>();
  return entries.map((entry) => {
    const key = entryKey(entry);
    const n = seen.get(key) ?? 0;
    seen.set(key, n + 1);
    return { key: n === 0 ? key : `${key}|${String(n)}`, entry };
  });
}

// An entry's reason, the anchor it is about and what the work must hold to — each line only
// when stored. `agent` marks the reason as an agent's own words (a reviewer's dispute), never a
// person's.
export function FailedDetail({
  reason,
  toHold,
  anchor,
  agent = false,
}: {
  readonly reason: string;
  readonly toHold: string | null;
  readonly anchor: string | null;
  readonly agent?: boolean;
}) {
  return (
    <>
      {reason !== '' && (
        <div className={cn(agent && AGENT_VOICE, 'text-foreground')} data-testid="failed-reason">
          <Markdown source={reason} className="gap-1 text-xs [&_p]:leading-5" />
        </div>
      )}
      {anchor !== null && anchor !== '' && (
        <div className="break-all font-mono text-muted-foreground" data-testid="failed-anchor">
          {anchor}
        </div>
      )}
      {toHold !== null && toHold !== '' && (
        <div className="text-muted-foreground" data-testid="failed-to-hold">
          To hold: {toHold}
        </div>
      )}
    </>
  );
}

const SOURCE_WORD = new Map<FailedEntry['source'], string>([
  ['reviewer', 'dispute'],
  ['verifier', 'verification'],
  ['person', 'person'],
  ['plan', 'planned step'],
]);

// A producer key's name: `developer@phase-2` reads "Developer (phase 2)".
export function producerName(producer: string, labelOf: LabelOf): string {
  const at = producer.indexOf('@');
  if (at === -1) return labelOf(producer);
  return `${labelOf(producer.slice(0, at))} (${producer.slice(at + 1).replaceAll('-', ' ')})`;
}

/** Where an entry came from: the `failed` pill, the kind of rejection, and whose. */
export function FailedSource({
  entry,
  labelOf,
  className,
}: {
  readonly entry: FailedEntry;
  readonly labelOf: LabelOf;
  readonly className?: string;
}) {
  return (
    <div className={cn('flex flex-wrap items-center gap-1.5', className)}>
      <Pill className={attestationChip('failed')}>failed</Pill>
      <span className="text-foreground">{SOURCE_WORD.get(entry.source)}</span>
      <span className="text-muted-foreground">
        {entry.source === 'plan' ? `${entry.phaseId}.${entry.stepId}` : labelOf(entry.reviewer)}
      </span>
    </div>
  );
}

/**
 * What an entry says, by its source. `obligationTitles` (obligation id → title) puts a dispute's
 * rule title beside its obligation id where the caller has the producer's ledger at hand.
 */
export function FailedEntryBody({
  entry,
  labelOf,
  obligationTitles,
}: {
  readonly entry: FailedEntry;
  readonly labelOf: LabelOf;
  readonly obligationTitles?: ReadonlyMap<string, string> | undefined;
}) {
  switch (entry.source) {
    case 'plan': {
      return (
        <div className="flex flex-col gap-1">
          <FailedDetail
            reason={entry.reason}
            anchor={`${entry.phaseId}.${entry.stepId}`}
            toHold="Complete this planned step and report its final status."
          />
          <div className="text-muted-foreground">Base delivery: {entry.deliveryRecordId}</div>
          <div className="text-muted-foreground">
            Declared files: {entry.files.length === 0 ? 'none' : entry.files.join(', ')}
          </div>
        </div>
      );
    }
    case 'verifier': {
      return <VerifierFailure entry={entry} />;
    }
    case 'person': {
      return <PersonFailure entry={entry} />;
    }
    case 'reviewer': {
      return (
        <ReviewerFailure
          entry={entry}
          labelOf={labelOf}
          title={
            entry.obligationId === null ? null : (obligationTitles?.get(entry.obligationId) ?? null)
          }
        />
      );
    }
  }
}

function VerifierFailure({ entry }: { readonly entry: VerifierFailedEntry }) {
  return (
    <div className="space-y-0.5">
      <Disclosure
        summary="Failing output"
        summaryClassName="text-muted-foreground"
        data-testid="failed-output"
      >
        <pre className="mt-1 max-h-64 overflow-auto whitespace-pre-wrap break-all rounded border bg-muted p-2 font-mono text-foreground">
          {entry.output}
        </pre>
      </Disclosure>
      {entry.files.length > 0 && (
        <ul
          className="flex flex-wrap gap-x-2 font-mono text-muted-foreground"
          data-testid="failed-files"
        >
          {entry.files.map((file) => (
            <li key={file}>{file}</li>
          ))}
        </ul>
      )}
    </div>
  );
}

function PersonFailure({ entry }: { readonly entry: PersonFailedEntry }) {
  return (
    <div className="space-y-0.5" data-testid="failed-comment">
      <FailedDetail reason={entry.comment} toHold={entry.toHold} anchor={entry.anchor} />
    </div>
  );
}

function ReviewerFailure({
  entry,
  labelOf,
  title,
}: {
  readonly entry: ReviewerFailedEntry;
  readonly labelOf: LabelOf;
  readonly title: string | null;
}) {
  return (
    <div className="space-y-0.5">
      <div className="flex flex-wrap items-baseline gap-x-1.5">
        <div className="text-muted-foreground" data-testid="failed-obligation">
          {producerName(entry.producer, labelOf)} ·{' '}
          {entry.obligationId === null ? (
            <span className="text-foreground" data-testid="failed-defect">
              {entry.basis === undefined
                ? 'defect in this change'
                : `defect in this change (${entry.basis})`}
            </span>
          ) : (
            <code className="break-all font-mono text-foreground">{entry.obligationId}</code>
          )}
        </div>
        {title !== null && (
          <span className="text-foreground" data-testid="failed-obligation-title">
            {title}
          </span>
        )}
      </div>
      <FindingDetail entry={entry} />
    </div>
  );
}

export function FindingDetail({ entry }: { readonly entry: ReviewerFailedEntry }) {
  const row = entry.history;
  return (
    <>
      <FailedDetail
        reason={entry.problem ?? entry.reason}
        toHold={entry.toHold}
        anchor={entry.anchor}
        agent
      />
      {entry.files?.length ? <div>Files: {entry.files.join(', ')}</div> : null}
      {entry.reconcile && (
        <div>Incomplete evidence. Reconcile this finding against the original review.</div>
      )}
      {row && (
        <div className="space-y-0.5 break-words" data-testid="finding-history">
          <div>
            <code>{row.id}</code> · {row.status.replaceAll('_', ' ')}
            {row.owner !== null && <> · Waiting for {row.owner}</>}
          </div>
          {row.relevance && (
            <div>
              Impact: {row.relevance.impact} · {row.relevance.evidence.join(', ')}
            </div>
          )}
          {row.response && (
            <div>
              Doer ({row.response.status}): {row.response.proof} {row.response.parts.join(', ')}
            </div>
          )}
          {row.decision && (
            <div>
              Reviewer: {row.decision.status.replaceAll('_', ' ')} · {row.decision.note}{' '}
              {row.decision.evidence.join(', ')}
            </div>
          )}
          {row.operator && (
            <div>
              Operator: {row.operator.decision.replaceAll('_', ' ')} · {row.operator.reason}
            </div>
          )}
        </div>
      )}
    </>
  );
}
