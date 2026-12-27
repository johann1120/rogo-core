'use client';

// The obligation ledger (design-review-convergence 7.8) — the ONE list a doer answered and every
// reviewer of it attested, as one table: a row per obligation (id, level, its document, its
// text), the doer's answer with its evidence as a link or its reason, a column per reviewer
// (confirmed / disputed, the reason, the findings that name the obligation), disputed rows
// first, and a header that counts them and names the list's digest.
//
// Per obligation the whole chain, in one row (in-session-doer-validation 11.5): beside the
// doer's answer, what code checked of it (`code check`: checked / not checked, and every refused
// submit that named it) and the independent judge's call on the delivered answer with the doer's
// reply — each column shown only once some row has something in it, so a record stored before
// them reads as it did. A panel's members are narrow columns beside their consolidator, whose
// word alone counts. A confirm with no reason is flagged on its cell and counted in the header.
//
// It replaces the separate per-document lists the release plan and the review panels kept. A
// record stored before the ledger has no list: its rows are the per-document conformance rows,
// attested per document, as before.
//
// Two placements, one component:
//   - `DoerObligationLedger` — on every doer's card (solution design, release plan, developer):
//     its list, with a column for each reviewer that attested it (its gate's validators of the
//     same cycle, and any later reviewer that attested exactly this list);
//   - `ReviewObligationLedgers` — inside each review: every producer list it attested, with its
//     own column only.
//
// No review threads, reviewer questions or review follow-ups here: their view read
// `GET /change-requests/:id/review-threads`, and it went with the review threads
// (obligation-list-review-and-scoped-revision 5.7). A past CR's reviewers' verdicts, provisional
// ones included, still read off its records. A review's follow-ups are listed beside its ledger,
// from the work item proposals API (`ReviewFollowUps.tsx`).
//
// The round's failed list (obligation-list-review-and-scoped-revision 2.2, `gateCycleModel.ts`):
// on a doer's card, every rejection of the round that judged this run. A reviewer's dispute of an
// obligation on this list marks its row failed, with the reason and what it must hold to; every
// other entry — a failed verification (its output, folded), a person's send-back comment, a
// dispute of an obligation on another producer's list — is a row of its own below the list.
// Inside a review, the review's own stamped disputes mark their rows. A record from before the
// failed list has none, and the ledger reads as it did.
//
// What a revise and a re-check carried (obligation-list-review-and-scoped-revision 3.2, 4.3): a
// revise's answer delivered unchanged from its base is marked "carried from <record>" — a changed
// answer is not; a reviewer's confirm carried from an earlier round of its gate run, not attested
// again, is its word on the row, marked "carried from round N" and naming the record that made it.
// A record without these stamps reads as it did.
//
// A list of titles (obligation-readability Phase 2): a row reads title · level · id, the other
// columns pills only; its chevron opens the detail — the rule's text, the answer's evidence and
// reason, the judge's sentence and reply, the reviewers' reasons and findings — as labelled
// sections spanning the table beneath the row, never squeezed into a pill's column. It is in the
// row's own <tbody>, hidden, never unmounted. A disputed, failed or unanswered row starts open.
// The judge's quote is left out where the answer already cites it. A filter at the top of
// the list shows the applicable rows (the default), the not applicable ones, or all; a document
// answered not applicable as a whole folds to one line. The header counts the whole list.

import type { DocumentEvidence } from '@rogo/api-schemas';
import { furtherLocatorsOf } from '@rogo/api-schemas';
import { type ReactNode, useState } from 'react';
import { activityLabel, activityLabels } from '@/change-requests/lib/activityLabel';
import { Button } from '@/shared/components/ui/button';
import { Disclosure } from '@/shared/components/ui/disclosure';
import { ChevronDownIcon } from '@/shared/components/ui/icons';
import { Markdown } from '@/shared/components/ui/markdown';
import { Pill } from '@/shared/components/ui/pill';
import { SegmentedControl } from '@/shared/components/ui/segmented-control';
import {
  AGENT_VOICE,
  attestationChip,
  DEFAULT_STATUS_CHIP,
  evidenceCheckChip,
  judgeCallChip,
  OBLIGATION_NO_ANSWER_CHIP,
  obligationAnswerChip,
  obligationLevelChip,
} from '@/shared/lib/status';
import { cn } from '@/shared/lib/utils';
import { phaseNumberOf } from '../../lib/recordPhase';
import type { ActivityRecordRow, CrSnapshot } from '../../lib/snapshotTypes';
import { CarriedFromPill, shortRecordId } from './CarriedFromPill';
import { FailedEntryBody, FailedSource, FindingDetail, keyedEntries } from './FailedEntry';
import {
  type FailedEntry,
  type ReviewerFailedEntry,
  roundFailedListFor,
  stampedFailedListOf,
} from './gateCycleModel';
import { CitationChip } from './kit/CitationChip';
import {
  type ApplicabilityFilter,
  applicabilityCounts,
  doerOf,
  filterRows,
  hasCodeChecks,
  hasJudge,
  isReasonlessConfirm,
  type LedgerDoer,
  type LedgerFinding,
  type LedgerLine,
  type LedgerReviewer,
  type LedgerRow,
  type LedgerVerdict,
  ledgerCounts,
  ledgerLines,
  ledgerRows,
  needsAttention,
  producerRecordFor,
  producersAttestedBy,
  proofCounts,
  reviewerOf,
  reviewersFor,
  supersededInSnapshot,
} from './obligationLedgerModel';
import { FOLD_HEADING } from './stepPanelKit';

function words(value: string): string {
  return value.replaceAll('_', ' ');
}

// Markdown at the table's size: the rule's text and every reason (2.2).
const PROSE = 'gap-1 text-xs [&_ol]:leading-5 [&_p]:leading-5 [&_ul]:leading-5';

// A column of pills: as narrow as its pills, its header on one line.
const PILL_HEADER = 'whitespace-nowrap pr-2 pb-1 align-bottom font-medium';

const FILTERS: readonly { readonly value: ApplicabilityFilter; readonly label: string }[] = [
  { value: 'applicable', label: 'Applicable' },
  { value: 'not_applicable', label: 'Not applicable' },
  { value: 'all', label: 'All' },
];

// An exceptions-only list starts on All: the rows it keeps are the not applicable and waived ones.
function defaultFilter(exceptionsOnly: boolean): ApplicabilityFilter {
  return exceptionsOnly ? 'all' : 'applicable';
}

// What a filter that shows nothing says instead.
const EMPTY_UNDER = new Map<ApplicabilityFilter, string>([
  ['applicable', 'Every item is answered not applicable.'],
  ['not_applicable', 'No item is answered not applicable.'],
  ['all', 'Nothing to show.'],
]);

export interface FileAccess {
  readonly crId: string;
  readonly apiUrl: string;
  readonly accessToken: string;
}

export interface ObligationLedgerProps {
  readonly doer: LedgerDoer;
  readonly reviewers: readonly LedgerReviewer[];
  readonly title?: string;
  readonly fileAccess?: FileAccess | undefined;
  // A review's own pre-ledger rows: only the documents it did NOT hold the work to — a `holds`
  // row is the rule satisfied, never an exception worth a line. Its filter starts on All: the
  // rows it keeps are the not applicable and waived ones.
  readonly exceptionsOnly?: boolean;
  // Open on first render whatever it holds (the bottom panel's tab: the list is the content).
  readonly expanded?: boolean;
  // Closed on first render whatever it holds — a disputed or unanswered row included: its
  // header's counts say so (a step panel that leads with its own result).
  readonly collapsed?: boolean;
  // The round's failed list (2.2): a reviewer's dispute of a row on this list marks the row
  // failed; every other entry is a row of its own. Absent or empty: nothing changes.
  readonly failed?: readonly FailedEntry[] | undefined;
  // An activity type's display name — the failed rows name their reviewer and producer by it.
  readonly labelOf?: ((activityType: string) => string) | undefined;
}

// A producer key on the failed list names this doer's list: its activity type, or
// `<type>@phase-<n>` for a phased doer (design-review-convergence 7.6).
function onListOf(producer: string, doerActivityType: string): boolean {
  return producer === doerActivityType || producer.startsWith(`${doerActivityType}@`);
}

interface PlacedFailures {
  // Per row id: the reviewers' disputes of it on the failed list.
  readonly byRow: ReadonlyMap<string, readonly ReviewerFailedEntry[]>;
  // Everything no row of this list stands for, in the list's order, each with a React key.
  readonly own: readonly { readonly key: string; readonly entry: FailedEntry }[];
}

function placeFailures(
  doerActivityType: string,
  rowIds: ReadonlySet<string>,
  failed: readonly FailedEntry[],
): PlacedFailures {
  const byRow = new Map<string, ReviewerFailedEntry[]>();
  const own: FailedEntry[] = [];
  for (const entry of failed) {
    const rowId = entry.source === 'reviewer' ? entry.obligationId : null;
    if (
      entry.source === 'reviewer' &&
      rowId !== null &&
      onListOf(entry.producer, doerActivityType) &&
      rowIds.has(rowId)
    ) {
      byRow.set(rowId, [...(byRow.get(rowId) ?? []), entry]);
    } else {
      own.push(entry);
    }
  }
  return { byRow, own: keyedEntries(own) };
}

// Whether the list opens on first render: asked to, or — unless asked to stay closed — a
// disputed or unanswered row, or an entry of the round's failed list.
function opensAtFirst(
  how: { readonly expanded: boolean; readonly collapsed: boolean },
  counts: { readonly disputed: number; readonly unanswered: number },
  failed: readonly FailedEntry[],
): boolean {
  if (how.expanded) return true;
  if (how.collapsed) return false;
  return counts.disputed > 0 || counts.unanswered > 0 || failed.length > 0;
}

export function ObligationLedger({
  doer,
  reviewers,
  title = 'Obligations',
  fileAccess,
  exceptionsOnly = false,
  expanded = false,
  collapsed = false,
  failed = [],
  labelOf = words,
}: ObligationLedgerProps) {
  const [filter, setFilter] = useState<ApplicabilityFilter>(defaultFilter(exceptionsOnly));
  // The failed list is placed and the header counted over the whole list; then the exceptions,
  // then the filter (2.4) — the header never counts the filtered view.
  const all = ledgerRows(doer, reviewers);
  const placed = placeFailures(doer.activityType, new Set(all.map((r) => r.id)), failed);
  const counts = ledgerCounts(all);
  const rows = exceptionsOnly ? all.filter((r) => r.answer?.status !== 'holds') : all;
  if (rows.length === 0 && placed.own.length === 0) return null;
  const failedIds: ReadonlySet<string> = new Set(placed.byRow.keys());
  const lines = ledgerLines(filterRows(rows, filter, failedIds), failedIds);
  const preLedger = doer.ledger === null;
  const noun = preLedger ? 'document' : 'item';
  const nouns = counts.items === 1 ? noun : `${noun}s`;
  const parts = [`${String(counts.items)} ${nouns}`];
  if (reviewers.length > 0) {
    parts.push(`${String(counts.confirmed)} confirmed`, `${String(counts.disputed)} disputed`);
  }
  if (counts.unanswered > 0) parts.push(`${String(counts.unanswered)} unanswered`);
  if (failed.length > 0) parts.push(`${String(failed.length)} on the failed list`);
  const confirms = counts.noReason === 1 ? 'confirm' : 'confirms';
  const noReason =
    counts.noReason > 0 ? `${String(counts.noReason)} ${confirms} with no reason` : null;
  const openAtFirst = opensAtFirst({ expanded, collapsed }, counts, failed);
  const columns: LedgerColumns = {
    codeCheck: hasCodeChecks(rows),
    judge: !preLedger && hasJudge(doer),
    failed: placed.byRow.size > 0,
  };
  const span =
    2 +
    Number(columns.codeCheck) +
    Number(columns.judge) +
    Number(columns.failed) +
    reviewers.reduce((sum, reviewer) => sum + 1 + reviewer.members.length, 0);
  const grouped = reviewers.some((reviewer) => reviewer.members.length > 0);
  const headerRows = grouped ? 2 : 1;

  return (
    <Disclosure
      className="rounded border"
      summaryClassName={cn('px-2 py-1.5', FOLD_HEADING)}
      data-testid="obligation-ledger"
      summary={
        <span className="inline-flex flex-wrap items-baseline gap-x-2">
          <span>{title}</span>
          <span data-testid="obligation-ledger-counts">
            {parts.join(' · ')}
            {noReason !== null && (
              <>
                {' · '}
                <span className="text-warning" data-testid="obligation-ledger-no-reason">
                  {noReason}
                </span>
              </>
            )}
          </span>
        </span>
      }
      {...(openAtFirst && { open: true })}
    >
      <div className="space-y-1.5 border-t p-2">
        {!preLedger && (
          <dl className="flex flex-wrap gap-x-4 gap-y-1 text-xs" aria-label="Obligation coverage">
            {proofCounts(all).map(([label, present, owed]) => (
              <div key={label} className="flex items-baseline gap-1">
                <dt className="text-muted-foreground">{label}</dt>
                <dd className="font-medium tabular-nums">
                  {present}/{owed}
                </dd>
              </div>
            ))}
          </dl>
        )}
        {rows.length > 0 && (
          <ApplicabilityPicker rows={rows} filter={filter} onFilter={setFilter} />
        )}
        <p className="text-xs text-muted-foreground">
          {preLedger
            ? 'Stored before the obligation ledger: one row per repository document, as answered.'
            : 'Counts cover all required items on this delivery. Citations show evidence supplied. Open each item to see the review.'}
          {doer.ledger !== null && (
            <>
              {' '}
              <span
                className="font-mono"
                data-testid="obligation-ledger-digest"
                title="The list's digest — the doer and every reviewer answered this list, byte for byte"
              >
                ledger {doer.ledger.digest}
              </span>
            </>
          )}
        </p>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="text-muted-foreground">
              <tr>
                <th rowSpan={headerRows} className="w-full pr-2 pb-1 align-bottom font-medium">
                  {preLedger ? 'Document' : 'Obligation'}
                </th>
                <th rowSpan={headerRows} className={PILL_HEADER}>
                  Answer
                </th>
                {columns.codeCheck && (
                  <th
                    rowSpan={headerRows}
                    className={PILL_HEADER}
                    data-testid="obligation-code-check-header"
                    title="What the gate's code checked of the answer when it was submitted"
                  >
                    Code check
                  </th>
                )}
                {columns.judge && (
                  <th
                    rowSpan={headerRows}
                    className={PILL_HEADER}
                    data-testid="obligation-judge-header"
                    title="An independent model's call on the delivered answer, inside the doer's session"
                  >
                    Judge
                  </th>
                )}
                {columns.failed && (
                  <th
                    rowSpan={headerRows}
                    className={PILL_HEADER}
                    data-testid="obligation-failed-header"
                    title="The round's failed list: what a rejecting reviewer disputed, handed to the next doer to fix"
                  >
                    Failed list
                  </th>
                )}
                {reviewers.map((reviewer) => (
                  <ReviewerHeader
                    key={reviewer.key}
                    reviewer={reviewer}
                    doer={doer}
                    rowSpan={reviewer.members.length > 0 ? 1 : headerRows}
                  />
                ))}
              </tr>
              {grouped && (
                <tr>
                  {reviewers.flatMap((reviewer) =>
                    reviewer.members.length === 0
                      ? []
                      : [
                          ...reviewer.members.map((member) => (
                            <th
                              key={member.key}
                              className="pr-1 pb-1 font-normal"
                              data-testid="obligation-member"
                              title={`Panel member ${member.label} of ${reviewer.label}`}
                            >
                              {member.label}
                            </th>
                          )),
                          <th
                            key={`${reviewer.key}-consolidator`}
                            className="pr-2 pb-1 font-normal"
                            title={`The consolidator of ${reviewer.label} — its word is the step's`}
                          >
                            consolidator
                          </th>,
                        ],
                  )}
                </tr>
              )}
            </thead>
            {lines.map((line) =>
              line.kind === 'row' ? (
                <LedgerTableRow
                  key={line.row.id}
                  row={line.row}
                  reviewers={reviewers}
                  columns={columns}
                  span={span}
                  failures={placed.byRow.get(line.row.id) ?? []}
                  labelOf={labelOf}
                  fileAccess={fileAccess}
                  defaultOpen={needsAttention(line.row, failedIds)}
                />
              ) : (
                <tbody key={`fold-${line.documentId}`}>
                  <FoldRow line={line} span={span} fileAccess={fileAccess} />
                </tbody>
              ),
            )}
            <tbody>
              {lines.length === 0 && rows.length > 0 && (
                <EmptyUnderFilter filter={filter} span={span} />
              )}
              {placed.own.map(({ key, entry }) => (
                <FailedEntryRow key={key} entry={entry} span={span} labelOf={labelOf} />
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </Disclosure>
  );
}

// The filter at the top of the list (2.4), each choice with its count over the whole list.
function ApplicabilityPicker({
  rows,
  filter,
  onFilter,
}: {
  readonly rows: readonly LedgerRow[];
  readonly filter: ApplicabilityFilter;
  readonly onFilter: (filter: ApplicabilityFilter) => void;
}) {
  const counts = applicabilityCounts(rows);
  const countOf = new Map<ApplicabilityFilter, number>([
    ['applicable', counts.applicable],
    ['not_applicable', counts.notApplicable],
    ['all', counts.all],
  ]);
  return (
    <SegmentedControl
      aria-label="Applicability"
      size="sm"
      data-testid="obligation-ledger-filter"
      options={FILTERS.map(({ value, label }) => ({
        value,
        label: (
          <>
            {label}{' '}
            <span className="tabular-nums text-muted-foreground">
              {String(countOf.get(value) ?? 0)}
            </span>
          </>
        ),
      }))}
      value={filter}
      onValueChange={onFilter}
    />
  );
}

// What a filter that shows no row says instead.
function EmptyUnderFilter({
  filter,
  span,
}: {
  readonly filter: ApplicabilityFilter;
  readonly span: number;
}) {
  return (
    <tr className="border-t" data-testid="obligation-ledger-empty">
      <td className="py-1 pr-2 text-muted-foreground" colSpan={span}>
        {EMPTY_UNDER.get(filter)}
      </td>
    </tr>
  );
}

// Which of the chain's columns this ledger shows.
interface LedgerColumns {
  readonly codeCheck: boolean;
  readonly judge: boolean;
  // Some row is on the round's failed list.
  readonly failed: boolean;
}

function ReviewerHeader({
  reviewer,
  doer,
  rowSpan,
}: {
  readonly reviewer: LedgerReviewer;
  readonly doer: LedgerDoer;
  readonly rowSpan: number;
}) {
  // A reviewer's rows against any other list are refused at the gate (7.2) — a mismatch here
  // must never happen, so it is said out loud when it does.
  const mismatch =
    doer.ledger !== null &&
    reviewer.attestedDigest !== null &&
    reviewer.attestedDigest !== doer.ledger.digest;
  return (
    <th
      className={PILL_HEADER}
      data-testid="obligation-reviewer"
      rowSpan={rowSpan}
      colSpan={reviewer.members.length + 1}
    >
      <div>{reviewer.label}</div>
      {reviewer.standing !== 'final' && (
        <Pill
          data-testid="obligation-reviewer-standing"
          className={
            reviewer.standing === 'superseded'
              ? 'bg-muted font-normal text-muted-foreground'
              : 'bg-warning/10 font-normal text-warning'
          }
          title={
            reviewer.standing === 'superseded'
              ? 'A later run of this reviewer in the same cycle replaced this verdict'
              : 'Not the verdict that stands: a later run of this reviewer was due to replace it'
          }
        >
          {reviewer.standing}
        </Pill>
      )}
      {mismatch && (
        <div
          className="font-normal text-warning"
          title="This reviewer attested a different list than the one shown"
        >
          attested ledger {reviewer.attestedDigest}
        </div>
      )}
    </th>
  );
}

// The chevron that opens a row's detail, or a folded document's items.
function RowToggle({
  open,
  name,
  onToggle,
}: {
  readonly open: boolean;
  readonly name: string;
  readonly onToggle: () => void;
}) {
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      aria-expanded={open}
      aria-label={`${open ? 'Hide' : 'Show'} ${name}`}
      className="size-4 shrink-0 text-muted-foreground hover:text-foreground"
      data-testid="obligation-toggle"
      onClick={onToggle}
    >
      <ChevronDownIcon className={cn('transition-transform', !open && '-rotate-90')} />
    </Button>
  );
}

// One part of a row's detail: in the row and in the DOM while closed, only hidden — a row-scoped
// lookup still finds it (2.1). No display class here: it would override `hidden`.
function Detail({
  open,
  testId,
  children,
}: {
  readonly open: boolean;
  readonly testId?: string;
  readonly children: ReactNode;
}) {
  return (
    <div hidden={!open} className="space-y-0.5" data-testid={testId}>
      {children}
    </div>
  );
}

function LedgerTableRow({
  row,
  reviewers,
  columns,
  span,
  failures,
  labelOf,
  fileAccess,
  defaultOpen,
}: {
  readonly row: LedgerRow;
  readonly reviewers: readonly LedgerReviewer[];
  readonly columns: LedgerColumns;
  readonly span: number;
  readonly failures: readonly ReviewerFailedEntry[];
  readonly labelOf: (activityType: string) => string;
  readonly fileAccess: FileAccess | undefined;
  // Disputed, failed or unanswered: the rows needing a person start open (2.3).
  readonly defaultOpen: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const failed = failures.length > 0;
  return (
    <tbody
      className={cn((row.disputed || failed) && 'bg-destructive/5')}
      data-testid="obligation-row"
      data-obligation-id={row.id}
      data-disputed={row.disputed ? 'true' : 'false'}
      data-failed={failed ? 'true' : 'false'}
      data-open={open ? 'true' : 'false'}
    >
      <tr className="border-t align-top">
        <td className="py-1 pr-2">
          <ObligationCell
            row={row}
            open={open}
            onToggle={() => {
              setOpen((was) => !was);
            }}
            fileAccess={fileAccess}
          />
        </td>
        <td className="py-1 pr-2">
          <AnswerCell row={row} />
        </td>
        {columns.codeCheck && (
          <td className="py-1 pr-2" data-testid="obligation-code-check">
            <CodeCheckCell row={row} />
          </td>
        )}
        {columns.judge && (
          <td className="py-1 pr-2" data-testid="obligation-judge">
            <JudgeCell row={row} />
          </td>
        )}
        {columns.failed && (
          <td className="py-1 pr-2" data-testid="obligation-failed">
            <FailedCell failures={failures} labelOf={labelOf} />
          </td>
        )}
        {reviewers.flatMap((reviewer) => [
          ...reviewer.members.map((member) => (
            <td key={member.key} className="py-1 pr-1" data-testid="obligation-member-verdict">
              <MemberCell verdict={row.memberVerdicts.get(member.key)} member={member} />
            </td>
          )),
          <td key={reviewer.key} className="py-1 pr-2" data-testid="obligation-verdict">
            <VerdictCell row={row} reviewer={reviewer} />
          </td>,
        ])}
      </tr>
      <tr hidden={!open} data-testid="obligation-detail">
        <td colSpan={span} className="pr-2 pb-2 pl-5">
          <div className="grid gap-x-6 gap-y-2 md:grid-cols-2">
            <RuleDetail row={row} open={open} />
            <AnswerDetail row={row} fileAccess={fileAccess} open={open} />
            {columns.judge && <JudgeDetail row={row} open={open} />}
            {failed && <FailedDetails failures={failures} labelOf={labelOf} open={open} />}
            {reviewers.map((reviewer) => (
              <VerdictDetail key={reviewer.key} row={row} reviewer={reviewer} open={open} />
            ))}
          </div>
        </td>
      </tr>
    </tbody>
  );
}

// One labelled part of an open row's detail.
function DetailSection({
  label,
  open,
  testId,
  children,
}: {
  readonly label: string;
  readonly open: boolean;
  readonly testId?: string;
  readonly children: ReactNode;
}) {
  return (
    <section className="min-w-0 space-y-0.5">
      <h4 className="text-[11px] font-medium text-muted-foreground">{label}</h4>
      <Detail open={open} {...(testId !== undefined && { testId })}>
        {children}
      </Detail>
    </section>
  );
}

// The plain title, its level and the id (small, muted), its document's file under it. A
// pre-ledger row is its document id, untitled.
function ObligationCell({
  row,
  open,
  onToggle,
  fileAccess,
}: {
  readonly row: LedgerRow;
  readonly open: boolean;
  readonly onToggle: () => void;
  readonly fileAccess: FileAccess | undefined;
}) {
  const level = row.obligation?.level;
  const titled = row.title !== null && row.title !== '';
  const documentPath = row.obligation?.documentPath;
  return (
    <div className="flex min-w-48 items-start gap-1">
      <RowToggle open={open} name={row.id} onToggle={onToggle} />
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
        {titled && (
          <span className="font-medium text-foreground" data-testid="obligation-title">
            {row.title}
          </span>
        )}
        {level !== undefined && (
          <Pill className={obligationLevelChip(level)} data-testid="obligation-level">
            {level}
          </Pill>
        )}
        {level === undefined && row.severity !== null && (
          <Pill className={DEFAULT_STATUS_CHIP}>{row.severity}</Pill>
        )}
        <code
          className={cn(
            'break-all font-mono',
            titled ? 'text-[11px] text-muted-foreground' : 'text-foreground',
          )}
          title={documentPath ?? row.documentId}
        >
          {row.id}
        </code>
        {documentPath !== undefined && <DocumentPath path={documentPath} fileAccess={fileAccess} />}
      </div>
    </div>
  );
}

// An obligation's document file (conversation-windows-and-detail-level 5.4): one click opens the
// whole file — the CR's worktree, or its target branch once that is gone, so the text is today's,
// not the one the obligation was taken from. Without file access it is the path as plain text. A
// line of its own: in the id cell's wrapping row too.
function DocumentPath({
  path,
  fileAccess,
}: {
  readonly path: string;
  readonly fileAccess: FileAccess | undefined;
}) {
  return (
    <div className="basis-full break-all" data-testid="obligation-document-path">
      {fileAccess === undefined ? (
        <span className="font-mono text-[11px] text-muted-foreground">{path}</span>
      ) : (
        <CitationChip
          path={path}
          line={undefined}
          crId={fileAccess.crId}
          apiUrl={fileAccess.apiUrl}
          accessToken={fileAccess.accessToken}
        />
      )}
    </div>
  );
}

// The rule's text, as Markdown.
function RuleDetail({ row, open }: { readonly row: LedgerRow; readonly open: boolean }) {
  if (row.body === null || row.body === '') return null;
  return (
    <DetailSection label="Rule" open={open} testId="obligation-body">
      <Markdown source={row.body} className={cn(PROSE, 'text-foreground')} />
    </DetailSection>
  );
}

function AnswerCell({ row }: { readonly row: LedgerRow }) {
  const answer = row.answer;
  if (answer === null) {
    // A guideline is listed only — nothing is owed on it (7.11).
    if (row.obligation?.level === 'guideline') {
      return <span className="whitespace-nowrap text-muted-foreground">not owed</span>;
    }
    return <Pill className={OBLIGATION_NO_ANSWER_CHIP}>no answer</Pill>;
  }
  return (
    <div className="flex flex-wrap items-center gap-1">
      <Pill className={obligationAnswerChip(answer.status)}>{words(answer.status)}</Pill>
      {row.answerCarriedFrom !== null && (
        <CarriedFromPill
          from={row.answerCarriedFrom}
          title={`Answered in record ${row.answerCarriedFrom}'s run; this revise delivered it unchanged`}
          testId="obligation-answer-carried"
        />
      )}
    </div>
  );
}

// The answer's evidence, its reason and the decision it names.
function AnswerDetail({
  row,
  fileAccess,
  open,
}: {
  readonly row: LedgerRow;
  readonly fileAccess: FileAccess | undefined;
  readonly open: boolean;
}) {
  const answer = row.answer;
  if (answer === null) return null;
  const wholeDocument = answer.fromDocument && row.obligation !== null;
  const locator = answer.locator ?? '';
  // Every further citation (3.3), each shown as the locator is; none on an answer citing one place.
  const further = furtherLocatorsOf(answer);
  const reason = answer.reason ?? '';
  const decision = answer.decisionId ?? '';
  if (!wholeDocument && locator === '' && reason === '' && decision === '') return null;
  return (
    <DetailSection label="Answer" open={open}>
      {wholeDocument && <div className="text-muted-foreground">for the whole document</div>}
      {locator !== '' && (
        <EvidenceLocator locator={locator} evidence={row.evidence} fileAccess={fileAccess} />
      )}
      {locator !== '' &&
        further.map((cited) => (
          <EvidenceLocator
            key={cited}
            locator={cited}
            evidence={row.evidence}
            fileAccess={fileAccess}
          />
        ))}
      {reason !== '' && (
        <Markdown source={reason} className={cn(PROSE, AGENT_VOICE, 'text-muted-foreground')} />
      )}
      {decision !== '' && <div className="text-muted-foreground">decision {decision}</div>}
    </DetailSection>
  );
}

// `path`, `path:line`, `path#Heading` or `path:line — quoted text` — a repo path, never a
// sentence. Parsed by hand: the address is everything before the first spaced dash, the line its
// trailing `:<n>`, the section everything after its `#` (a heading may hold spaces — 7.7).
const SPACED_DASH = /\s[—–-]\s/;
const LINE_NUMBER = /^\d+$/;

interface LocatorParts {
  readonly path: string;
  readonly line: number | undefined;
  readonly section: string | undefined;
  readonly quote: string | undefined;
}

function locatorParts(locator: string): LocatorParts | null {
  const trimmed = locator.trim();
  const dash = SPACED_DASH.exec(trimmed);
  const full = dash === null ? trimmed : trimmed.slice(0, dash.index);
  const quote = dash === null ? '' : trimmed.slice(dash.index + dash[0].length).trim();
  const hash = full.indexOf('#');
  const address = hash === -1 ? full : full.slice(0, hash);
  const section = hash === -1 ? '' : full.slice(hash + 1).trim();
  if (address === '' || /\s/.test(address)) return null;
  const colon = address.lastIndexOf(':');
  const lineText = colon === -1 ? '' : address.slice(colon + 1);
  const hasLine = LINE_NUMBER.test(lineText);
  const path = hasLine ? address.slice(0, colon) : address;
  if (path === '' || !/[/.]/.test(path)) return null;
  return {
    path,
    line: hasLine ? Number(lineText) : undefined,
    section: section === '' ? undefined : section,
    quote: quote === '' ? undefined : quote,
  };
}

// The doer's evidence, as the document asked for it: a test name is a name; a file, or a
// `path:line — quote`, opens the cited file at that line — the same `CitationChip` the design's
// citations use. Without file access it is the same address as plain text.
function EvidenceLocator({
  locator,
  evidence,
  fileAccess,
}: {
  readonly locator: string;
  readonly evidence: DocumentEvidence | null;
  readonly fileAccess: FileAccess | undefined;
}) {
  const parts = evidence === 'name_test' ? null : locatorParts(locator);
  if (parts === null) {
    return (
      <div className="break-all font-mono text-muted-foreground" data-testid="obligation-locator">
        {locator}
      </div>
    );
  }
  return (
    <div className="break-all text-muted-foreground" data-testid="obligation-locator">
      {fileAccess === undefined ? (
        <span className="font-mono text-foreground">
          {parts.path}
          {parts.line === undefined ? '' : `:${String(parts.line)}`}
        </span>
      ) : (
        <CitationChip
          path={parts.path}
          line={parts.line}
          crId={fileAccess.crId}
          apiUrl={fileAccess.apiUrl}
          accessToken={fileAccess.accessToken}
        />
      )}
      {parts.section !== undefined && (
        <span className="text-foreground" data-testid="obligation-locator-section">
          {' '}
          § {parts.section}
        </span>
      )}
      {parts.quote !== undefined && <> — {parts.quote}</>}
    </div>
  );
}

function VerdictCell({
  row,
  reviewer,
}: {
  readonly row: LedgerRow;
  readonly reviewer: LedgerReviewer;
}) {
  const verdict = row.verdicts.get(reviewer.key);
  if (verdict === undefined) {
    // Findings with no word: they are in the detail.
    if ((row.findings.get(reviewer.key) ?? []).length > 0) return null;
    return (
      <span className="text-muted-foreground" title="Not attested by this reviewer">
        —
      </span>
    );
  }
  return <VerdictPills verdict={verdict} />;
}

// A reviewer's reason and the findings that name the obligation.
function VerdictDetail({
  row,
  reviewer,
  open,
}: {
  readonly row: LedgerRow;
  readonly reviewer: LedgerReviewer;
  readonly open: boolean;
}) {
  const reason = row.verdicts.get(reviewer.key)?.reason ?? '';
  const findings = row.findings.get(reviewer.key) ?? [];
  if (reason === '' && findings.length === 0) return null;
  return (
    <DetailSection label={reviewer.label} open={open} testId="obligation-verdict-detail">
      {reason !== '' && (
        <Markdown source={reason} className={cn(PROSE, AGENT_VOICE, 'text-muted-foreground')} />
      )}
      {findings.length > 0 && <FindingRefs findings={findings} />}
    </DetailSection>
  );
}

// A reviewer's word; a confirm carried from an earlier round, marked with the round and naming
// the record that made it (4.3); and — on a confirm that gave none — a flag that it gave no
// reason (6.1).
function VerdictPills({ verdict }: { readonly verdict: LedgerVerdict }) {
  const carried = verdict.carried;
  return (
    <span className="inline-flex flex-wrap items-center gap-1">
      <Pill className={attestationChip(verdict.assessment)}>{verdict.assessment}</Pill>
      {carried !== undefined && (
        <CarriedFromPill
          from={carried.fromRecordId}
          label={`carried from round ${String(carried.round)}`}
          title={`Confirmed in round ${String(carried.round)} (record ${carried.fromRecordId}) on the same answer and the same cited files; not attested again`}
          testId="obligation-verdict-carried"
        />
      )}
      {isReasonlessConfirm(verdict) && (
        <Pill
          className={attestationChip('confirmed_no_reason')}
          data-testid="obligation-no-reason"
          title="Confirmed without saying what was checked"
        >
          no reason
        </Pill>
      )}
    </span>
  );
}

// A panel member's word on the row: narrow — its reason on hover. Shown, never counted.
function MemberCell({
  verdict,
  member,
}: {
  readonly verdict: LedgerVerdict | undefined;
  readonly member: LedgerReviewer;
}) {
  if (verdict === undefined) {
    return (
      <span className="text-muted-foreground" title={`No word from ${member.label}`}>
        —
      </span>
    );
  }
  return (
    <span
      title={verdict.reason === undefined || verdict.reason === '' ? undefined : verdict.reason}
    >
      <VerdictPills verdict={verdict} />
    </span>
  );
}

// What the gate's code checked of the answer: every refused submit that named the obligation,
// then what the accepted answer's check came to.
function CodeCheckCell({ row }: { readonly row: LedgerRow }) {
  const check = row.codeCheck;
  if (check === null || (check.verified === null && check.refusedIn.length === 0)) {
    return <span className="text-muted-foreground">—</span>;
  }
  const refused = check.refusedIn.length;
  return (
    <span className="inline-flex flex-wrap items-center gap-1">
      {refused > 0 && (
        <Pill
          className={evidenceCheckChip('refused')}
          data-testid="obligation-code-check-refused"
          title={`Refused at submit ${check.refusedIn.map(String).join(', ')}`}
        >
          {refused === 1 ? 'refused' : `refused ×${String(refused)}`}
        </Pill>
      )}
      {check.verified === 'checked' && (
        <Pill
          className={evidenceCheckChip('passed')}
          title="The gate read the cited evidence and it held"
        >
          checked
        </Pill>
      )}
      {check.verified === 'not_checked' && (
        <Pill
          className={evidenceCheckChip('not_checked')}
          title="Nothing code can check of this evidence kind, or it could not be read"
        >
          not checked
        </Pill>
      )}
    </span>
  );
}

// The judge's call on the delivered answer. A call a revise carried from its base
// (obligation-list-review-and-scoped-revision 3.3) is marked as carried from that record: judged
// in its run, not this one.
function JudgeCell({ row }: { readonly row: LedgerRow }) {
  const judge = row.judge;
  if (judge === null) return <span className="text-muted-foreground">—</span>;
  const { delivered } = judge;
  if (delivered === null) return <span className="text-muted-foreground">—</span>;
  return (
    <div className="flex flex-wrap items-center gap-1">
      <Pill className={judgeCallChip(delivered.result)} data-testid="obligation-judge-call">
        {words(delivered.result)}
      </Pill>
      {delivered.carriedFrom !== undefined && <CarriedFromPill from={delivered.carriedFrom} />}
      {delivered.result === 'dropped' && delivered.call !== undefined && (
        <span className="whitespace-nowrap text-muted-foreground">
          {delivered.call}, never told
        </span>
      )}
      {delivered.result === 'not_checked' && delivered.reason !== undefined && (
        <span className="whitespace-nowrap text-muted-foreground">{words(delivered.reason)}</span>
      )}
    </div>
  );
}

// The judge's sentence and quote, the doer's reply, and the calls on an earlier answer the doer
// fixed or answered before it delivered. The quote is left out when the answer's evidence already
// carries it: the same words twice, side by side, say nothing.
function JudgeDetail({ row, open }: { readonly row: LedgerRow; readonly open: boolean }) {
  const judge = row.judge;
  if (judge === null) return null;
  const { delivered, earlier } = judge;
  const reply = delivered?.reply ?? row.answer?.judgeReply ?? '';
  const sentence = delivered?.sentence ?? '';
  const quote = delivered?.quote ?? '';
  const showQuote = quote !== '' && !(row.answer?.locator ?? '').includes(quote.trim());
  if (sentence === '' && !showQuote && reply === '' && earlier.length === 0) return null;
  return (
    <DetailSection label="Judge" open={open} testId="obligation-judge-detail">
      {sentence !== '' && (
        <Markdown source={sentence} className={cn(PROSE, AGENT_VOICE, 'text-foreground')} />
      )}
      {showQuote && <div className="border-l-2 pl-1.5 text-muted-foreground">{quote}</div>}
      {reply !== '' && (
        <div
          className={cn(AGENT_VOICE, 'text-muted-foreground')}
          data-testid="obligation-judge-reply"
        >
          <span>Doer replied: </span>
          <Markdown source={reply} className={PROSE} />
        </div>
      )}
      {earlier.length > 0 && (
        <ul className="space-y-0.5 text-muted-foreground" data-testid="obligation-judge-earlier">
          {earlier.map((entry) => (
            <li key={`${String(entry.round)}-${entry.workDigest}`}>
              {entry.carriedFrom === undefined
                ? `round ${String(entry.round)}`
                : `carried from ${shortRecordId(entry.carriedFrom)}`}
              : {words(entry.call ?? entry.result)}
              {entry.result === 'dropped' && ', never told'} on an earlier answer
            </li>
          ))}
        </ul>
      )}
    </DetailSection>
  );
}

// The round's failed list on one row: each rejecting reviewer's dispute.
function FailedCell({
  failures,
  labelOf,
}: {
  readonly failures: readonly ReviewerFailedEntry[];
  readonly labelOf: (activityType: string) => string;
}) {
  if (failures.length === 0) return <span className="text-muted-foreground">—</span>;
  return (
    <ul className="space-y-1">
      {failures.map((entry) => (
        <li
          key={entry.origin?.id ?? `${entry.reviewer}-${entry.findingId ?? entry.reason}`}
          className="inline-flex flex-wrap items-center gap-1"
        >
          <Pill className={attestationChip('failed')} data-testid="obligation-failed-pill">
            {entry.history?.status.replaceAll('_', ' ') ?? 'failed'}
          </Pill>
          <span className="whitespace-nowrap text-muted-foreground">{labelOf(entry.reviewer)}</span>
        </li>
      ))}
    </ul>
  );
}

// Each dispute's reason and what the work must hold to.
function FailedDetails({
  failures,
  labelOf,
  open,
}: {
  readonly failures: readonly ReviewerFailedEntry[];
  readonly labelOf: (activityType: string) => string;
  readonly open: boolean;
}) {
  return (
    <DetailSection label="Failed list" open={open} testId="obligation-failed-detail">
      <ul className="space-y-1">
        {failures.map((entry) => (
          <li
            key={entry.origin?.id ?? `${entry.reviewer}-${entry.findingId ?? entry.reason}`}
            className="space-y-0.5"
          >
            <div className="text-muted-foreground">{labelOf(entry.reviewer)}</div>
            <FindingDetail entry={entry} />
          </li>
        ))}
      </ul>
    </DetailSection>
  );
}

// A document answered not applicable as a whole, folded to one line (2.5): its title (its id on a
// record stored before obligations carried it, and beside the title otherwise), its file under
// the id, how many items it holds, the reason once — and, opened, each item's id and title.
function FoldRow({
  line,
  span,
  fileAccess,
}: {
  readonly line: Extract<LedgerLine, { readonly kind: 'fold' }>;
  readonly span: number;
  readonly fileAccess: FileAccess | undefined;
}) {
  const [open, setOpen] = useState(false);
  const reason = line.reason ?? '';
  return (
    <tr
      className="border-t align-top"
      data-testid="obligation-fold"
      data-document-id={line.documentId}
      data-open={open ? 'true' : 'false'}
    >
      <td className="py-1 pr-2">
        <div className="min-w-48 space-y-0.5">
          <div className="flex items-start gap-1">
            <RowToggle
              open={open}
              name={`the items of ${line.documentId}`}
              onToggle={() => {
                setOpen((was) => !was);
              }}
            />
            <div className="min-w-0 space-y-0.5">
              {line.documentTitle !== null && (
                <div className="text-foreground" data-testid="obligation-fold-title">
                  {line.documentTitle}
                </div>
              )}
              <code
                className={cn(
                  'break-all font-mono',
                  line.documentTitle === null
                    ? 'text-foreground'
                    : 'text-[11px] text-muted-foreground',
                )}
              >
                {line.documentId}
              </code>
              {line.documentPath !== null && (
                <DocumentPath path={line.documentPath} fileAccess={fileAccess} />
              )}
              <div className="text-muted-foreground" data-testid="obligation-fold-count">
                {String(line.rows.length)} items · not applicable
              </div>
            </div>
          </div>
          <ul hidden={!open} className="space-y-0.5 pl-5" data-testid="obligation-fold-items">
            {line.rows.map((row) => (
              <li key={row.id} data-obligation-id={row.id}>
                <code className="font-mono text-[11px] text-muted-foreground">{row.id}</code>{' '}
                <span className="text-foreground">{row.title}</span>
              </li>
            ))}
          </ul>
        </div>
      </td>
      <td className="py-1 pr-2" colSpan={Math.max(1, span - 1)}>
        {reason !== '' && (
          <Markdown source={reason} className={cn(PROSE, AGENT_VOICE, 'text-muted-foreground')} />
        )}
      </td>
    </tr>
  );
}

// One entry of the round's failed list no row of this list stands for: a failed verification, a
// person's send-back comment, a dispute of another producer's obligation.
function FailedEntryRow({
  entry,
  span,
  labelOf,
}: {
  readonly entry: FailedEntry;
  readonly span: number;
  readonly labelOf: (activityType: string) => string;
}) {
  return (
    <tr
      className="border-t bg-destructive/5 align-top"
      data-testid="failed-entry-row"
      data-source={entry.source}
    >
      <td className="py-1 pr-2">
        <FailedSource entry={entry} labelOf={labelOf} className="min-w-48" />
      </td>
      <td className="py-1 pr-2" colSpan={Math.max(1, span - 1)}>
        <FailedEntryBody entry={entry} labelOf={labelOf} />
      </td>
    </tr>
  );
}

function FindingRefs({ findings }: { readonly findings: readonly LedgerFinding[] }) {
  return (
    <ul className="space-y-0.5" data-testid="obligation-findings">
      {findings.map((finding) => (
        <li key={finding.id} className="text-muted-foreground">
          <span className="font-mono text-foreground">{finding.id}</span>
          {finding.weight !== '' && <> · {words(finding.weight)}</>}
          {finding.text !== '' && <> — {finding.text}</>}
        </li>
      ))}
    </ul>
  );
}

// ── Placements ─────────────────────────────────────────────────────────────────────────────

interface PlacementProps {
  readonly record: ActivityRecordRow | null;
  readonly snapshot?: CrSnapshot | undefined;
  readonly crId?: string | undefined;
  readonly apiUrl?: string | undefined;
  readonly accessToken?: string | undefined;
  readonly title?: string;
  readonly expanded?: boolean;
  readonly collapsed?: boolean;
}

function fileAccessOf(props: PlacementProps): FileAccess | undefined {
  const { crId, apiUrl, accessToken } = props;
  return crId !== undefined && apiUrl !== undefined && accessToken !== undefined
    ? { crId, apiUrl, accessToken }
    : undefined;
}

function labelsOf(snapshot: CrSnapshot | undefined): (activityType: string) => string {
  const labels = activityLabels(snapshot ?? { activities: [] });
  return (activityType) => activityLabel(labels, activityType);
}

/** A doer's list on its own card, with a column per reviewer that attested it. */
export function DoerObligationLedger(props: PlacementProps) {
  const { record, snapshot } = props;
  const labelOf = labelsOf(snapshot);
  const doer = doerOf(record);
  if (record === null || doer === null) return null;
  const reviewers = snapshot === undefined ? [] : reviewersFor(record, snapshot, labelOf);
  const failed =
    snapshot === undefined ? [] : (roundFailedListFor(record, snapshot)?.entries ?? []);
  return (
    <ObligationLedger
      doer={doer}
      reviewers={reviewers}
      {...(props.title !== undefined && { title: props.title })}
      expanded={props.expanded ?? false}
      collapsed={props.collapsed ?? false}
      fileAccess={fileAccessOf(props)}
      failed={failed}
      labelOf={labelOf}
    />
  );
}

/**
 * One doer's lists in the bottom panel: the CR-level doer's one list, or one per phase for a
 * phased doer — each with the doer's answers and a column per reviewer that checked them.
 */
export function DoerObligationsTab(
  props: Omit<PlacementProps, 'record' | 'title' | 'expanded'> & {
    readonly records: readonly ActivityRecordRow[];
  },
) {
  const { records, ...rest } = props;
  const onePerPhase = records.some((r) => r.phaseId !== null);
  return (
    <div className="space-y-2" data-testid="doer-obligations-tab">
      {records.map((record) => {
        const phase = phaseNumberOf(record, props.snapshot);
        const title =
          onePerPhase && phase !== null ? `Obligations — phase ${String(phase)}` : 'Obligations';
        return (
          <DoerObligationLedger
            key={record.id}
            {...rest}
            record={record}
            title={title}
            expanded={records.length === 1}
          />
        );
      })}
    </div>
  );
}

/**
 * Inside a review: every producer list it attested, with its own column. A review stored before
 * the ledger, whose producer is not on the snapshot, shows its own per-document rows — the
 * documents it did not hold the work to.
 */
export function ReviewObligationLedgers(props: PlacementProps) {
  const { record, snapshot } = props;
  if (record === null) return null;
  const labelOf = labelsOf(snapshot);
  const ledgers = producersAttestedBy(record).flatMap((producer) => {
    const producerRecord =
      snapshot === undefined ? null : producerRecordFor(record, producer, snapshot);
    const doer = doerOf(producerRecord);
    return doer === null ? [] : [{ producer, doer }];
  });
  if (ledgers.length === 0) {
    const own = doerOf(record);
    if (own === null) return null;
    return (
      <ObligationLedger
        doer={own}
        reviewers={[]}
        title="Documents not held to"
        exceptionsOnly
        fileAccess={fileAccessOf(props)}
      />
    );
  }
  return (
    <div className="space-y-2" data-testid="review-obligation-ledgers">
      {ledgers.map(({ producer, doer }) => (
        <ReviewLedger
          key={producer}
          {...props}
          record={record}
          producer={producer}
          doer={doer}
          labelOf={labelOf}
        />
      ))}
    </div>
  );
}

// One producer's list inside a review, with that review's column.
function ReviewLedger(
  props: PlacementProps & {
    readonly record: ActivityRecordRow;
    readonly producer: string;
    readonly doer: LedgerDoer;
    readonly labelOf: (activityType: string) => string;
  },
) {
  const { record, snapshot, producer, doer, labelOf } = props;
  const reviewers = [
    reviewerOf(
      record,
      producer,
      labelOf(record.activityType),
      snapshot === undefined ? new Set<string>() : supersededInSnapshot(snapshot),
      snapshot === undefined
        ? []
        : [...snapshot.crActivityRecords, ...snapshot.phases.flatMap((p) => p.activityRecords)],
    ),
  ];
  // The review's own disputes on this producer's list, as it stamped them (2.2).
  const failed = (stampedFailedListOf(record, snapshot) ?? []).filter(
    (entry) => entry.source === 'reviewer' && onListOf(entry.producer, doer.activityType),
  );
  return (
    <ObligationLedger
      doer={doer}
      reviewers={reviewers}
      title={`Obligations attested — ${labelOf(producer)}`}
      fileAccess={fileAccessOf(props)}
      failed={failed}
      labelOf={labelOf}
    />
  );
}
