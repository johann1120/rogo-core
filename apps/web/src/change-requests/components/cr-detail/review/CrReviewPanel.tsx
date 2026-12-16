'use client';

// `cr_review@1` — the merge gate's verdict, for whoever decides whether the
// pipeline moves forward.
//
// Facts before words: the decision sentence, `Numbers` for the issue counts,
// then the issues themselves. The reviewer's own write-up is its `comments`
// facts under "Agent's note", with the full text one click away in
// `DocumentDialog` (rendered as markdown — a person's verdict text is one
// entry and may carry it). Read through the STORED schema: a record written
// before `comments` and the issue `description` became lists holds strings,
// each read as one fact, and one written before issues had ids reads with
// them, numbered by position.

import { type CrReviewIssue, storedReviewSchema } from '@rogo/api-schemas';
import { useState } from 'react';
import { Brief } from '@/shared/components/ui/brief';
import { Button } from '@/shared/components/ui/button';
import { Disclosure } from '@/shared/components/ui/disclosure';
import { AGENT_VOICE, severityChip } from '@/shared/lib/status';
import { cn } from '@/shared/lib/utils';
import { DocumentDialog } from '../kit/DocumentDialog';
import { type NumberItem, Numbers } from '../kit/Numbers';
import { Verdict } from '../kit/Verdict';
import { ReviewObligationLedgers } from '../ObligationLedger';
import type { PanelFileProps } from '../panelFileProps';
import { ReviewFollowUps } from '../ReviewFollowUps';
import { AgentNote, parsePayload } from '../stepPanelKit';
import { ValidationTimeline } from '../ValidationTimeline';

const SEVERITY_RANK = new Map<string, number>([
  ['blocker', 0],
  ['major', 1],
  ['minor', 2],
  ['note', 3],
]);

function severityRank(severity: string): number {
  return SEVERITY_RANK.get(severity) ?? 4;
}

export function CrReviewPanel({ record, snapshot, crId, apiUrl, accessToken }: PanelFileProps) {
  const payload = parsePayload(record, storedReviewSchema);
  const [fullOpen, setFullOpen] = useState(false);
  if (payload === null) return null;

  const sorted = [...payload.issues].toSorted(
    (a, b) => severityRank(a.severity) - severityRank(b.severity),
  );
  const blockers = sorted.filter((issue) => issue.severity === 'blocker');
  const major = sorted.filter((issue) => issue.severity === 'major');
  const hasBlockers = blockers.length > 0;
  const openIssues = hasBlockers ? [...blockers, ...major] : sorted;
  const foldedIssues = hasBlockers
    ? sorted.filter((issue) => issue.severity === 'minor' || issue.severity === 'note')
    : [];

  const items: NumberItem[] = [
    { value: payload.issues.length, label: payload.issues.length === 1 ? 'issue' : 'issues' },
    {
      value: blockers.length,
      label: 'blockers',
      tone: blockers.length > 0 ? 'text-destructive' : undefined,
    },
  ];
  const blockingCount = blockers.length || payload.issues.length;
  const blockingNoun = blockingCount === 1 ? 'issue' : 'issues';
  const qualifier =
    payload.decision === 'approved' ? undefined : ` by ${String(blockingCount)} ${blockingNoun}`;

  return (
    <div className="space-y-4 text-sm" data-testid="cr-review-panel">
      <AgentNote items={payload.comments} />

      <Verdict
        tone={payload.decision === 'approved' ? 'success' : 'destructive'}
        verdict={payload.decision === 'approved' ? 'Approved for merge' : 'Merge blocked'}
        qualifier={qualifier}
      />
      <Numbers items={items} />

      {openIssues.length > 0 && <IssueList issues={openIssues} testId="cr-review-issues" />}

      {foldedIssues.length > 0 && (
        <Disclosure
          className="rounded border"
          data-testid="cr-review-issues-folded-wrap"
          summaryClassName="px-2 py-1.5 text-xs font-medium text-muted-foreground"
          summary={`${String(foldedIssues.length)} minor/note issue${foldedIssues.length === 1 ? '' : 's'}`}
        >
          <div className="border-t p-2">
            <IssueList issues={foldedIssues} testId="cr-review-issues-folded" />
          </div>
        </Disclosure>
      )}

      {/* The reviewer's own run before its verdict reached the gate: its refused submits (an
          attestation refused for want of a reason, say) and the accepted one
          (in-session-doer-validation 11.4). Nothing when it went through none. */}
      <ValidationTimeline record={record} />

      {/* The obligation list this review attested, its word on each item beside the
          doer's answer (design-review-convergence 7.8). */}
      <ReviewObligationLedgers
        record={record}
        snapshot={snapshot}
        crId={crId}
        apiUrl={apiUrl}
        accessToken={accessToken}
      />
      {/* The follow-ups it raised at its gate: outside this change, for a person to accept or
          decline on the Work items page (design-review-convergence 8.5). */}
      <ReviewFollowUps record={record} snapshot={snapshot} />

      <Button
        variant="ghost"
        size="sm"
        className="h-auto p-0 text-xs text-info"
        onClick={() => {
          setFullOpen(true);
        }}
      >
        Read the full review
      </Button>
      {fullOpen && (
        <DocumentDialog
          open
          onClose={() => {
            setFullOpen(false);
          }}
          path="Final review"
          content={payload.comments.join('\n\n')}
        />
      )}
    </div>
  );
}

function IssueList({
  issues,
  testId,
}: {
  readonly issues: readonly CrReviewIssue[];
  readonly testId: string;
}) {
  return (
    <ul className="space-y-1.5" data-testid={testId}>
      {issues.map((issue) => (
        // The stored schema numbers every issue (`i1`, …), so each has its id.
        <li key={issue.id} className="flex items-start gap-2 border-b pb-1.5 last:border-b-0">
          <span
            className={`shrink-0 text-xs font-medium ${
              severityChip(issue.severity)
                .split(' ')
                .find((c) => c.startsWith('text-')) ?? ''
            }`}
          >
            {issue.severity}
          </span>
          <Brief
            items={issue.description}
            className={cn('min-w-0 flex-1 text-foreground', AGENT_VOICE)}
          />
        </li>
      ))}
    </ul>
  );
}
