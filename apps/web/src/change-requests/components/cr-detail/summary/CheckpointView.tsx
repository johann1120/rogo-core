// A round tab's checkpoint (verified-review-cycle 5.9): the doer delivery the round judged, its
// diff from the checkpoint before — each part added, changed or removed, with what the revise said
// it fixes and its value before and after, folded away until asked for — and the concerns of the
// round before by where they stand: closed, still open, new. The data is the snapshot's
// `gateCheckpoints` (`checkpoints.ts`); a closure says whether the reviewer answered it or it was
// derived.

import { countOf } from '@rogo/api-schemas/primitives';

import type { RevisedParts } from '@/change-requests/lib/reviseStamps';
import type {
  SnapshotCheckpoint,
  SnapshotFindingClosure,
  SnapshotPartChange,
  SnapshotPartState,
} from '@/change-requests/lib/snapshotTypes';
import { Disclosure } from '@/shared/components/ui/disclosure';
import { Pill } from '@/shared/components/ui/pill';
import { changeChip, findingClosureChip } from '@/shared/lib/status';
import { shortRecordId } from '../CarriedFromPill';
import { RevisedPartLine } from '../RevisedParts';
import {
  closureTitle,
  closureWords,
  concernColumns,
  diffSummary,
  issueOfConcern,
  type OpenConcern,
} from './checkpoints';
import { IssueCard, IssueColumn } from './issues';

// ── the diff ─────────────────────────────────────────────────────────────────

function PartValue({
  label,
  state,
}: {
  readonly label: string;
  readonly state: SnapshotPartState | null;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <span className="text-[11px] font-semibold tracking-wide text-muted-foreground uppercase">
        {label}
      </span>
      {state === null ? (
        <span className="text-xs text-muted-foreground">Not in this checkpoint.</span>
      ) : (
        <pre
          className="max-h-64 overflow-auto whitespace-pre-wrap break-words rounded border bg-muted p-2 font-mono text-xs text-foreground"
          title={`digest ${state.digest}`}
        >
          {state.text === '' ? '(empty)' : state.text}
        </pre>
      )}
      {state?.truncated === true && (
        <span className="text-[11px] text-muted-foreground">Cut for the page.</span>
      )}
    </div>
  );
}

type ChangeKind = 'added' | 'changed' | 'removed';

function PartChangeLine({
  change,
  kind,
  revised,
}: {
  readonly change: SnapshotPartChange;
  readonly kind: ChangeKind;
  readonly revised: RevisedParts | null;
}) {
  const fixes = revised?.parts.filter((p) => p.part === change.part) ?? [];
  return (
    <li
      className="flex flex-col gap-1.5 rounded-md border p-2"
      data-testid="checkpoint-part"
      data-part={change.part}
      data-change={kind}
    >
      <span className="inline-flex flex-wrap items-baseline gap-1.5">
        <Pill className={changeChip(kind)}>{kind}</Pill>
        <code className="break-all font-mono text-xs text-foreground">{change.part}</code>
      </span>
      {fixes.length > 0 && (
        <ul className="flex flex-col gap-1 text-xs">
          {fixes.map((part, i) => (
            <RevisedPartLine key={`${part.part}-${String(i)}`} part={part} />
          ))}
        </ul>
      )}
      <Disclosure
        summary={kind === 'changed' ? 'Before and after' : 'Its value'}
        summaryClassName="w-fit text-xs text-muted-foreground hover:text-foreground"
        data-testid="checkpoint-part-values"
      >
        <div className="mt-1 grid grid-cols-2 gap-2">
          <PartValue label="Before" state={change.before} />
          <PartValue label="After" state={change.after} />
        </div>
      </Disclosure>
    </li>
  );
}

/** The checkpoint a round judged, and — from the second on — its diff, closed until opened. */
export function CheckpointDiffView({
  checkpoint,
  revised,
}: {
  readonly checkpoint: SnapshotCheckpoint;
  // The revise's own `fixes` rows on the doer delivery, when the round tab holds that record.
  readonly revised: RevisedParts | null;
}) {
  const { diff } = checkpoint;
  const parts = countOf(checkpoint.parts.length, 'part');
  return (
    <section
      className="flex flex-col gap-2 rounded-lg border bg-muted/40 px-4 py-3 text-sm"
      data-testid="checkpoint"
      data-round={String(checkpoint.round)}
    >
      <span className="flex flex-wrap items-baseline gap-2">
        <span className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
          Checkpoint {checkpoint.round}
        </span>
        <span className="text-xs text-muted-foreground" title={checkpoint.recordId}>
          {checkpoint.wholePayload ? 'the whole delivery as one part' : parts} ·{' '}
          {shortRecordId(checkpoint.recordId)}
        </span>
      </span>
      {checkpoint.reconciliation?.length ? (
        <p>
          Some blocking findings have no recorded remedy. Check the original review before
          continuing: {checkpoint.reconciliation.join(', ')}.
        </p>
      ) : null}
      {diff === null ? (
        <span className="text-xs text-muted-foreground">
          The first delivery: every part is reviewed.
        </span>
      ) : (
        <Disclosure
          summary={`Since checkpoint ${String(diff.fromRound)}: ${diffSummary(diff)}`}
          summaryClassName="w-fit text-xs text-foreground"
          data-testid="checkpoint-diff"
        >
          <div className="mt-2 flex flex-col gap-2">
            {diff.changed.length + diff.added.length + diff.removed.length === 0 ? (
              <span className="text-xs text-muted-foreground">
                No part changed: the same delivery was reviewed again.
              </span>
            ) : (
              <ul className="flex flex-col gap-2">
                {diff.changed.map((c) => (
                  <PartChangeLine key={c.part} change={c} kind="changed" revised={revised} />
                ))}
                {diff.added.map((c) => (
                  <PartChangeLine key={c.part} change={c} kind="added" revised={revised} />
                ))}
                {diff.removed.map((c) => (
                  <PartChangeLine key={c.part} change={c} kind="removed" revised={revised} />
                ))}
              </ul>
            )}
            {diff.unchanged.length > 0 && (
              <span
                className="text-xs text-muted-foreground"
                title={diff.unchanged.join('\n')}
                data-testid="checkpoint-unchanged"
              >
                Unchanged: {countOf(diff.unchanged.length, 'part')}
              </span>
            )}
          </div>
        </Disclosure>
      )}
    </section>
  );
}

// ── the concerns ─────────────────────────────────────────────────────────────

function ClosureMarks({ closure }: { readonly closure: SnapshotFindingClosure }) {
  return (
    <>
      <Pill
        className={findingClosureChip(closure.status)}
        title={closureTitle(closure)}
        data-testid="concern-status"
        data-status={closure.status}
        data-source={closure.source ?? 'none'}
      >
        {closureWords(closure)}
      </Pill>
      {closure.source === 'derived' && (
        <span className="text-[11px] text-muted-foreground" title={closureTitle(closure)}>
          derived
        </span>
      )}
      {closure.source === 'reviewer' && (
        <span className="text-[11px] text-muted-foreground">by the reviewer</span>
      )}
    </>
  );
}

function ClosureCard({
  closure,
  now,
}: { readonly closure: SnapshotFindingClosure } & {
  readonly now?: OpenConcern['now'];
}) {
  return (
    <div className="flex flex-col gap-1" data-testid="concern" data-key={closure.finding.key}>
      <IssueCard
        issue={issueOfConcern(now ?? closure.finding)}
        marks={<ClosureMarks closure={closure} />}
      />
      {closure.note !== null && (
        <p className="px-3 text-xs text-muted-foreground">{closure.note}</p>
      )}
      {closure.evidence.length > 0 && (
        <p
          className="truncate px-3 font-mono text-[11px] text-muted-foreground"
          title={closure.evidence.join('\n')}
        >
          {closure.evidence.join(' · ')}
        </p>
      )}
    </div>
  );
}

/** Against the checkpoint before, by concern key: closed, still open, new. */
export function ConcernChanges({ checkpoint }: { readonly checkpoint: SnapshotCheckpoint }) {
  const columns = concernColumns(checkpoint);
  return (
    <div className="grid grid-cols-3 gap-4" data-testid="checkpoint-concerns">
      <IssueColumn
        title="Closed"
        items={columns.closed.map((c) => issueOfConcern(c.finding))}
        tone="text-success"
        empty={columns.pending ? 'Not reviewed yet.' : 'Nothing closed.'}
        testId="concerns-closed"
      >
        {columns.closed.map((c) => (
          <ClosureCard key={c.finding.key} closure={c} />
        ))}
      </IssueColumn>
      <IssueColumn
        title="Still open"
        items={columns.open.map((o) => issueOfConcern(o.now ?? o.closure.finding))}
        tone="text-warning"
        empty="Nothing carried over."
        testId="concerns-open"
      >
        {columns.open.map((o) => (
          <ClosureCard key={o.closure.finding.key} closure={o.closure} now={o.now} />
        ))}
      </IssueColumn>
      <IssueColumn
        title="New"
        items={columns.added.map((f) => issueOfConcern(f))}
        tone="text-info"
        empty={columns.pending ? 'Not reviewed yet.' : 'Nothing new.'}
        testId="concerns-new"
      />
    </div>
  );
}

/** A first round that sent the work back: the concerns it raised, by key. */
export function RaisedConcerns({ checkpoint }: { readonly checkpoint: SnapshotCheckpoint }) {
  return (
    <IssueColumn
      title="Sent back for"
      items={checkpoint.raised.map((f) => issueOfConcern(f))}
      tone="text-warning"
      empty="It named nothing to change."
      testId="concerns-raised"
    />
  );
}
