'use client';

import { Pill } from '@/shared/components/ui/pill';
import { repoCheckChip, repoCheckLabel } from '@/shared/lib/status';

import type { ActivityRecordRow } from '../../../lib/snapshotTypes';
import { recordedChecksOf } from '../../../lib/validationRecord';

function CheckRuns({
  title,
  record,
  none,
  testId,
}: {
  readonly title: string;
  readonly record: ActivityRecordRow;
  readonly none: string;
  readonly testId: string;
}) {
  const { runs, unavailable } = recordedChecksOf(record);
  return (
    <div className="min-w-0 space-y-1" data-testid={testId}>
      <div className="text-xs font-medium text-muted-foreground">{title}</div>
      {runs.length === 0 ? (
        <p className="text-xs text-muted-foreground">{none}</p>
      ) : (
        <ol className="flex flex-wrap items-center gap-1.5 text-xs">
          {runs.map((run, i) => (
            <li key={`${run.at}-${String(i)}`}>
              <Pill className={repoCheckChip(run.outcome)}>{repoCheckLabel(run.outcome)}</Pill>
            </li>
          ))}
        </ol>
      )}
      {unavailable.map((entry) => (
        <p key={`${entry.checkId}-${entry.at}`} className="break-words text-xs text-warning">
          <span className="font-mono">{entry.checkId}</span> could not run: {entry.reason}
        </p>
      ))}
    </div>
  );
}

export function RevisionChecks({
  review,
  published,
}: {
  readonly review: ActivityRecordRow | null;
  readonly published: ActivityRecordRow;
}) {
  return (
    <section className="min-w-0 space-y-2 rounded border p-2" data-testid="revision-checks">
      <h3 className="text-xs font-medium text-muted-foreground">
        Repository checks of this revision
      </h3>
      {review !== null && (
        <CheckRuns
          title="In the fixing session, in order"
          record={review}
          none="No check result was recorded."
          testId="revision-checks-session"
        />
      )}
      <CheckRuns
        title="Again when it was published"
        record={published}
        none="No check result was recorded."
        testId="revision-checks-published"
      />
    </section>
  );
}
