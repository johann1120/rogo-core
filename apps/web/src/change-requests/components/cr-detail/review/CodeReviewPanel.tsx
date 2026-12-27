'use client';

// `code_review@1` — the reviewer's verdict on one batch of hand-written
// change, for whoever has to act on it.
//
// Facts before words: the verdict sentence names the outcome and the count
// that matters, `Numbers` carries the rest, then the findings themselves —
// each one's `file:line` is a real `FileRow` (rule 2) that opens the diff AT
// that line. A failed run renders why, never a blank card. Read through the
// STORED schema: a record written before `summary`, `finding` and `evidence`
// became lists holds strings, each read as one fact; one written before the
// review size limit was removed (cr-throughput-review-and-verification
// Phase 1) may carry `split_required` and the reviewer's `changedLoc`, and
// still reads as it did.

import {
  CODE_REVIEW_VERDICT,
  type CodeReviewFinding,
  storedCodeReviewSchema,
} from '@rogo/api-schemas';
import { verdictPartsOf } from '@/change-requests/lib/delivery';
import { Brief } from '@/shared/components/ui/brief';
import { Disclosure } from '@/shared/components/ui/disclosure';
import { Facts } from '@/shared/components/ui/facts';
import { AGENT_VOICE, severityChip } from '@/shared/lib/status';
import { cn } from '@/shared/lib/utils';
import { FileRow } from '../kit/FileRow';
import { type NumberItem, Numbers } from '../kit/Numbers';
import { useFileDialog } from '../kit/useFileDialog';
import { Verdict, type VerdictTone } from '../kit/Verdict';
import { ReviewObligationLedgers } from '../ObligationLedger';
import type { PanelFileProps } from '../panelFileProps';
import { ReviewFollowUps } from '../ReviewFollowUps';
import { AgentNote, contractPayload, parsePayload, RowDetails, strList } from '../stepPanelKit';
import { ValidationTimeline } from '../ValidationTimeline';
import { ReviewAndFixBlock } from './ReviewAndFix';
import { RevisedReview } from './RevisedReview';

// Not in `status.ts` — how a finding was established, in the reviewer's own
// ladder (assertion → citation → execution).
const VERIFICATION_LABEL = new Map<string, string>([
  ['reproduced', 'reproduced'],
  ['test_fails', 'test fails'],
  ['static_confirmed', 'static'],
  ['unverified', 'unverified'],
]);

// blocking → major → minor → nit. A stable sort by rank, never alpha — the
// reader wants the worst thing first, not the alphabetically first category.
const SEVERITY_RANK = new Map<string, number>([
  ['blocking', 0],
  ['major', 1],
  ['minor', 2],
  ['nit', 3],
]);

function severityRank(severity: string): number {
  return SEVERITY_RANK.get(severity) ?? 4;
}

function droppedFindingCountOf(record: PanelFileProps['record']): number {
  const dropped = verdictPartsOf(record, CODE_REVIEW_VERDICT)?.droppedFindingCount;
  return typeof dropped === 'number' && dropped > 0 ? dropped : 0;
}

function verdictOf(
  verdict: string,
  blocking: number,
  major: number,
  changedLoc: number | undefined,
): { tone: VerdictTone; verdict: string; qualifier?: string | undefined } {
  // Only an old record carries it; no submit can since Phase 1.
  if (verdict === 'split_required') {
    return {
      tone: 'destructive',
      verdict: 'Too large to review in one pass',
      qualifier: changedLoc === undefined ? undefined : `: ${String(changedLoc)} lines changed`,
    };
  }
  if (verdict === 'approve') {
    return blocking + major === 0
      ? { tone: 'success', verdict: 'Approved with no findings' }
      : { tone: 'success', verdict: 'Approved', qualifier: ' with findings noted' };
  }
  const parts: string[] = [];
  if (blocking > 0) parts.push(`${String(blocking)} blocking`);
  if (major > 0) parts.push(`${String(major)} major`);
  const findingWord = blocking + major === 1 ? 'finding' : 'findings';
  return {
    tone: 'warning',
    verdict: 'Needs revision',
    qualifier: parts.length === 0 ? undefined : `: ${parts.join(' and ')} ${findingWord}`,
  };
}

export function CodeReviewPanel({
  record,
  changes,
  loadDiff,
  snapshot,
  crId,
  apiUrl,
  accessToken,
  reviewFlow,
}: PanelFileProps) {
  const payload = parsePayload(record, storedCodeReviewSchema);
  const { open, dialog } = useFileDialog(changes, loadDiff);
  const flow =
    record?.reviewTurn?.role === 'review' ? (
      <ReviewAndFixBlock
        record={record}
        snapshot={snapshot}
        crId={crId}
        apiUrl={apiUrl}
        accessToken={accessToken}
        reviewFlow={reviewFlow}
      />
    ) : null;

  if (record?.reviewTurn?.outcome === 'revised') {
    const summary = strList(contractPayload(record)?.['summary']);
    return (
      <RevisedReview
        record={record}
        flow={flow}
        fixed={<AgentNote items={summary} />}
        testId="code-review-panel"
      />
    );
  }

  if (payload === null) {
    // A run that never produced a verdict — never a blank card.
    if (record?.status === 'failed') {
      return (
        <div className="space-y-1.5 text-sm" data-testid="code-review-panel">
          <Verdict tone="destructive" verdict="Review failed" />
          <p className="text-xs text-muted-foreground">
            {record.errorMessage ?? 'The reviewer session ended without a verdict.'}
          </p>
          {flow}
          {/* A review that ended refused shows what it was refused for. */}
          <ValidationTimeline record={record} />
        </div>
      );
    }
    return flow;
  }

  const sorted = [...payload.findings].toSorted(
    (a, b) => severityRank(a.severity) - severityRank(b.severity),
  );
  const blocking = sorted.filter((f) => f.severity === 'blocking');
  const major = sorted.filter((f) => f.severity === 'major');
  const minorAndNit = sorted.filter((f) => f.severity === 'minor' || f.severity === 'nit');
  const hasLouder = blocking.length > 0 || major.length > 0;
  const openFindings = hasLouder ? [...blocking, ...major] : sorted;
  const foldedFindings = hasLouder ? minorAndNit : [];
  const droppedFindingCount = droppedFindingCountOf(record);
  const { tone, verdict, qualifier } = verdictOf(
    payload.verdict,
    blocking.length,
    major.length,
    payload.changedLoc,
  );

  const items: NumberItem[] = [
    {
      value: payload.findings.length,
      label: payload.findings.length === 1 ? 'finding' : 'findings',
    },
  ];
  // The reviewer's own count, on a record from before Phase 1 that carries one.
  if (payload.changedLoc !== undefined) {
    items.push({ value: payload.changedLoc, label: 'lines reviewed' });
  }
  const suppressedNits = payload.suppressedNitCount ?? 0;
  if (suppressedNits > 0) {
    items.push({ value: suppressedNits, label: 'nits suppressed' });
  }
  if (droppedFindingCount > 0) {
    items.push({ value: droppedFindingCount, label: 'dropped', tone: 'text-warning' });
  }

  return (
    <div className="space-y-4 text-sm" data-testid="code-review-panel">
      <AgentNote items={payload.summary} />

      <Verdict tone={tone} verdict={verdict} qualifier={qualifier} />
      <Numbers items={items} />
      {flow}

      {openFindings.length > 0 && (
        <FindingList findings={openFindings} onOpen={open} testId="code-review-findings" />
      )}
      {foldedFindings.length > 0 && (
        <Disclosure
          className="rounded border"
          data-testid="code-review-folded-findings"
          summaryClassName="px-2 py-1.5 text-xs font-medium text-muted-foreground"
          summary={`${String(foldedFindings.length)} minor/nit finding${foldedFindings.length === 1 ? '' : 's'}`}
        >
          <div className="border-t p-2">
            <FindingList
              findings={foldedFindings}
              onOpen={open}
              testId="code-review-findings-folded"
            />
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

      {dialog}
    </div>
  );
}

function FindingList({
  findings,
  onOpen,
  testId,
}: {
  readonly findings: readonly CodeReviewFinding[];
  readonly onOpen: (path: string, line?: number) => void;
  readonly testId: string;
}) {
  return (
    <ul className="space-y-1.5" data-testid={testId}>
      {findings.map((f) => (
        <li key={f.id}>
          <RowDetails
            summary={
              <span className="flex flex-wrap items-center gap-2 text-xs">
                <span
                  className={`font-medium ${
                    severityChip(f.severity)
                      .split(' ')
                      .find((c) => c.startsWith('text-')) ?? ''
                  }`}
                >
                  {f.severity}
                </span>
                <span className="text-muted-foreground">{f.category}</span>
                <span className="text-muted-foreground">
                  {VERIFICATION_LABEL.get(f.verification) ?? f.verification}
                </span>
                {/* The finding's summary — its first fact — on the row's line;
                    the rest of it opens with the row. */}
                {f.finding[0] !== undefined && (
                  <span
                    className="basis-full text-sm text-foreground"
                    data-testid="finding-summary"
                  >
                    {f.finding[0]}
                  </span>
                )}
              </span>
            }
          >
            <div className="mt-1 flex flex-col gap-1.5 pl-1">
              <FileRow
                path={f.file}
                onOpen={() => {
                  onOpen(f.file, f.line);
                }}
              />
              <Facts items={f.finding.slice(1)} className={cn('block text-sm', AGENT_VOICE)} />
              <div>
                <div className="text-xs font-medium text-muted-foreground">Quote</div>
                <pre className="mt-0.5 overflow-auto rounded bg-muted p-1.5 text-xs whitespace-pre-wrap">
                  {f.quote}
                </pre>
              </div>
              {f.evidence !== undefined && (
                <div>
                  <div className="text-xs font-medium text-muted-foreground">Evidence</div>
                  <Brief items={f.evidence} className={cn('mt-0.5 block text-xs', AGENT_VOICE)} />
                </div>
              )}
            </div>
          </RowDetails>
        </li>
      ))}
    </ul>
  );
}
