'use client';

// The run audit on the CR page (_plans/cr-retro/run-audit-service.md, 5.2): once the CR has
// ended, its latest audit — blocking and advisory failures, errored checks, each finding linked to
// its step, and what the run cost — or that the audit is pending (the record is sealed, the audit
// not yet written; read again every 15 s) or that the run was not recorded. From `audit@4` on it
// also shows each obligation where it stood at seal — disputed first, with its disputes and
// whether they were resolved (design-review-convergence 7.9) — and the coverage gauge: changed
// code no obligation reached, findings no obligation covers (7.10). From `audit@6` on, how each
// reviewer attested — its confirm rate and its confirms with no reason — and every obligation a
// panel member disputed that its consolidator confirmed, with both reasons
// (in-session-doer-validation 10.3, 11.8); what backed each doer's claims per document — code,
// the judge, a review, or nothing — and what became of the judge's calls; and which of the doer's
// in-session checks caught each item — the gate, the ready-for-review turn, the judge — with the
// ones a reviewer still disputed (10.4, 11.8). A redone CR has a run record per run that ended; the
// panel shows the latest run's audit and names the run once there was more than one
// (_plans/one-redo-always-available.md 1.8).

import type {
  RunAuditAttestationWire,
  RunAuditCatcher,
  RunAuditCheckWire,
  RunAuditCostWire,
  RunAuditCoverageWire,
  RunAuditDoerClaimsWire,
  RunAuditFindingWire,
  RunAuditJudgeRunWire,
  RunAuditObligationWire,
  RunAuditPanelDivergenceWire,
  RunAuditReadyCheckWire,
  RunAuditResponse,
  RunAuditWire,
} from '@rogo/api-schemas';
import { countOf } from '@rogo/api-schemas/primitives';
import Link from 'next/link';
import { useEffect, useMemo, useState } from 'react';
import { fetchRunAudit } from '@/run-insights/lib/runAuditClient';
import { Banner } from '@/shared/components/ui/banner';
import { Disclosure } from '@/shared/components/ui/disclosure';
import { LoadError } from '@/shared/components/ui/load-error';
import { Pill } from '@/shared/components/ui/pill';
import type { BrowserApi } from '@/shared/lib/browserApi';
import { attestationChip, runAuditChip } from '@/shared/lib/status';

const ENDED = new Set(['completed', 'failed', 'cancelled']);
const PENDING_POLL_MS = 15_000;

function usd(value: number): string {
  return `$${value.toFixed(value >= 10 ? 2 : 4)}`;
}

function tokens(value: number): string {
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`;
  if (value >= 1000) return `${(value / 1000).toFixed(0)}k`;
  return String(value);
}

function costLine(cost: RunAuditCostWire): string {
  const parts = [
    `${usd(cost.costUsd)}${cost.unpricedSessions > 0 ? '+' : ''}`,
    `${tokens(cost.tokensIn)} in · ${tokens(cost.tokensOut)} out`,
    `${String(cost.attempts)} attempts`,
  ];
  if (cost.retries > 0) parts.push(`${String(cost.retries)} retried`);
  if (cost.redos > 0) parts.push(`${String(cost.redos)} redone`);
  if (cost.unpricedSessions > 0) parts.push(`${String(cost.unpricedSessions)} sessions not priced`);
  if (cost.subscriptionSessions > 0) {
    parts.push(`${String(cost.subscriptionSessions)} on a subscription`);
  }
  return parts.join(' · ');
}

// The checks a person looks at: failed or errored, blocking first.
function failedChecks(audit: RunAuditWire): RunAuditCheckWire[] {
  return audit.checks
    .filter((c) => c.status === 'fail' || c.status === 'error')
    .toSorted(
      (a, b) =>
        Number(a.severity === 'advisory') - Number(b.severity === 'advisory') ||
        a.checkId.localeCompare(b.checkId),
    );
}

// "run 2" for a redone CR's second run (generation 1); nothing for a CR that ran once.
export function runOf(generation: number | null): string | null {
  return generation === null || generation === 0 ? null : `run ${String(generation + 1)}`;
}

function Summary({ audit }: { readonly audit: RunAuditWire }) {
  const clean = audit.blockingFailed === 0 && audit.advisoryFailed === 0 && audit.complete;
  const run = runOf(audit.generation);
  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <span className="font-medium">Run audit</span>
      {run !== null && (
        <span className="text-xs text-muted-foreground" data-testid="run-audit-run">
          of {run}, the latest
        </span>
      )}
      {clean && <Pill className={runAuditChip('pass')}>all checks passed</Pill>}
      {audit.blockingFailed > 0 && (
        <Pill className={runAuditChip('blocking')}>{audit.blockingFailed} blocking</Pill>
      )}
      {audit.advisoryFailed > 0 && (
        <Pill className={runAuditChip('advisory')}>{audit.advisoryFailed} advisory</Pill>
      )}
      {audit.errored > 0 && <Pill className={runAuditChip('error')}>{audit.errored} errored</Pill>}
      {!audit.complete && <Pill className={runAuditChip('blocking')}>incomplete</Pill>}
      <span className="text-xs text-muted-foreground">{costLine(audit.cost)}</span>
    </span>
  );
}

function FindingRow({
  crId,
  finding,
}: {
  readonly crId: string;
  readonly finding: RunAuditFindingWire;
}) {
  return (
    <li className="flex flex-col gap-0.5" data-testid="run-audit-finding">
      <span className="flex flex-wrap items-center gap-2">
        <Pill className={runAuditChip(finding.severity)}>{finding.severity}</Pill>
        <span>{finding.title}</span>
      </span>
      <span className="text-xs text-muted-foreground">
        {finding.checkId}
        {finding.step !== null && (
          <>
            {' · '}
            <Link
              href={`/change-requests/${crId}?step=${encodeURIComponent(finding.step)}`}
              className="text-info hover:underline"
            >
              {finding.step}
            </Link>
          </>
        )}
      </span>
      {finding.suggestion !== null && <span className="text-xs">{finding.suggestion}</span>}
    </li>
  );
}

// "24 obligations · 22 confirmed · 2 disputed · 1 resolved": the header of the ledger.
function obligationCounts(obligations: readonly RunAuditObligationWire[]): string {
  const of = (standing: string) => obligations.filter((o) => o.standing === standing).length;
  const parts = [
    `${String(obligations.length)} obligations`,
    `${String(of('confirmed'))} confirmed`,
    `${String(of('disputed'))} disputed`,
  ];
  const unattested = of('unattested');
  if (unattested > 0) parts.push(`${String(unattested)} unattested`);
  const resolved = obligations.filter((o) => o.resolved).length;
  if (resolved > 0) parts.push(`${String(resolved)} resolved`);
  return parts.join(' · ');
}

// Obligation id → title, from the CR's own ledgers (obligation-readability 3.3) — the audit's
// wire carries the id alone. An id the map does not hold shows alone.
type ObligationTitles = ReadonlyMap<string, string>;

function ObligationRow({
  obligation,
  title,
}: {
  readonly obligation: RunAuditObligationWire;
  readonly title: string | null;
}) {
  return (
    <li className="flex flex-col gap-0.5" data-testid="run-audit-obligation">
      <span className="flex flex-wrap items-center gap-2">
        <Pill className={runAuditChip(obligation.standing)}>
          {obligation.standing.replaceAll('_', ' ')}
        </Pill>
        {obligation.resolved && <Pill className={runAuditChip('resolved')}>resolved</Pill>}
        <span className="font-mono text-xs">{obligation.obligationId}</span>
        {title !== null && (
          <span className="text-xs" data-testid="run-audit-obligation-title">
            {title}
          </span>
        )}
        {obligation.level !== null && (
          <span className="text-xs text-muted-foreground">{obligation.level}</span>
        )}
      </span>
      <span className="text-xs text-muted-foreground">
        {obligation.producer}
        {obligation.answer !== null && ` answered ${obligation.answer.replaceAll('_', ' ')}`}
        {obligation.disputes > 0 &&
          ` · ${String(obligation.disputes)} ${obligation.disputes === 1 ? 'dispute' : 'disputes'}`}
        {obligation.disputedBy.length > 0 && ` · disputed by ${obligation.disputedBy.join(', ')}`}
      </span>
      {obligation.reason !== null && <span className="text-xs">{obligation.reason}</span>}
    </li>
  );
}

// The obligations a person looks at: where a review disputed, skipped or resolved one.
function Obligations({
  obligations,
  titles,
}: {
  readonly obligations: readonly RunAuditObligationWire[];
  readonly titles: ObligationTitles | undefined;
}) {
  if (obligations.length === 0) return null;
  const notable = obligations.filter(
    (o) => o.standing === 'disputed' || o.standing === 'unattested' || o.disputes > 0,
  );
  return (
    <section className="flex flex-col gap-1" aria-label="Obligations">
      <span className="text-xs font-medium" data-testid="run-audit-obligation-counts">
        {obligationCounts(obligations)}
      </span>
      {notable.length > 0 && (
        <ul className="flex flex-col gap-2">
          {notable.map((obligation) => (
            <ObligationRow
              key={`${obligation.producer}/${obligation.obligationId}`}
              obligation={obligation}
              title={titles?.get(obligation.obligationId) ?? null}
            />
          ))}
        </ul>
      )}
    </section>
  );
}

// One reviewer — its activity type, a member's key after it — over every record it delivered,
// provisional verdicts a re-run replaced included, as the check counts them.
interface ReviewerTally {
  reviewer: string;
  role: string;
  attested: number;
  confirmed: number;
  confirmedNoReason: number;
  disputed: number;
}

function reviewerTallies(rows: readonly RunAuditAttestationWire[]): ReviewerTally[] {
  const byReviewer = new Map<string, ReviewerTally>();
  for (const row of rows) {
    const tally = byReviewer.get(row.reviewer) ?? {
      reviewer: row.reviewer,
      role: row.role,
      attested: 0,
      confirmed: 0,
      confirmedNoReason: 0,
      disputed: 0,
    };
    tally.attested += row.attested;
    tally.confirmed += row.confirmed;
    tally.confirmedNoReason += row.confirmedNoReason;
    tally.disputed += row.disputed;
    byReviewer.set(row.reviewer, tally);
  }
  return [...byReviewer.values()];
}

function confirmRate(tally: ReviewerTally): string | null {
  if (tally.attested === 0) return null;
  return `${String(Math.round((tally.confirmed / tally.attested) * 100))}% confirmed`;
}

function NoReasonPill({ count }: { readonly count: number }) {
  return (
    <Pill className={attestationChip('confirmed_no_reason')} data-testid="run-audit-no-reason">
      {count} {count === 1 ? 'confirm' : 'confirms'} with no reason
    </Pill>
  );
}

function ReviewerRow({ tally }: { readonly tally: ReviewerTally }) {
  const rate = confirmRate(tally);
  return (
    <li className="flex flex-wrap items-center gap-2 text-xs" data-testid="run-audit-reviewer">
      <span className="font-mono">{tally.reviewer}</span>
      <span className="text-muted-foreground">{tally.role.replaceAll('_', ' ')}</span>
      <span>
        {tally.confirmed} of {tally.attested} confirmed
        {tally.disputed > 0 && ` · ${String(tally.disputed)} disputed`}
      </span>
      {rate !== null && <span className="text-muted-foreground">{rate}</span>}
      {tally.confirmedNoReason > 0 && <NoReasonPill count={tally.confirmedNoReason} />}
    </li>
  );
}

function DivergenceRow({ divergence }: { readonly divergence: RunAuditPanelDivergenceWire }) {
  const members = divergence.disputedBy.length > 0 ? divergence.disputedBy.join(', ') : 'a member';
  const where = [
    divergence.reviewer,
    divergence.producer,
    divergence.stepId,
    divergence.cycle === null ? null : `cycle ${String(divergence.cycle)}`,
  ].filter((part): part is string => part !== null);
  return (
    <li className="flex flex-col gap-0.5" data-testid="run-audit-divergence">
      <span className="flex flex-wrap items-center gap-2">
        <Pill className={attestationChip('disputed')}>{members} disputed</Pill>
        <Pill className={attestationChip('confirmed')}>consolidator confirmed</Pill>
        {divergence.superseded && <Pill className={runAuditChip('superseded')}>superseded</Pill>}
        <span className="font-mono text-xs">{divergence.obligationId}</span>
      </span>
      <span className="text-xs text-muted-foreground">
        {where.join(' · ')}
        {divergence.superseded && ' · a provisional verdict, later re-run'}
      </span>
      <span className="text-xs" data-testid="run-audit-divergence-member">
        {members}: {divergence.memberReason ?? 'disputed with no reason'}
      </span>
      <span
        className={divergence.reason === null ? 'text-xs text-warning' : 'text-xs'}
        data-testid="run-audit-divergence-consolidator"
      >
        Consolidator: {divergence.reason ?? 'confirmed with no reason'}
      </span>
    </li>
  );
}

// How the reviewers attested: per reviewer, its confirm rate and its confirms with no reason; and
// every member dispute a panel's consolidator confirmed.
function Attestation({
  attestations,
  divergences,
}: {
  readonly attestations: readonly RunAuditAttestationWire[];
  readonly divergences: readonly RunAuditPanelDivergenceWire[];
}) {
  if (attestations.length === 0 && divergences.length === 0) return null;
  const tallies = reviewerTallies(attestations);
  const noReason = tallies.reduce((sum, t) => sum + t.confirmedNoReason, 0);
  const counts = [
    `${String(tallies.length)} ${tallies.length === 1 ? 'reviewer' : 'reviewers'}`,
    `${String(tallies.reduce((sum, t) => sum + t.attested, 0))} attested`,
    `${String(tallies.reduce((sum, t) => sum + t.confirmed, 0))} confirmed`,
    `${String(tallies.reduce((sum, t) => sum + t.disputed, 0))} disputed`,
  ];
  if (divergences.length > 0) {
    counts.push(
      `${String(divergences.length)} member ${divergences.length === 1 ? 'dispute' : 'disputes'} confirmed by the consolidator`,
    );
  }
  return (
    <section className="flex flex-col gap-1" aria-label="Attestation quality">
      <span className="flex flex-wrap items-center gap-2">
        <span className="text-xs font-medium" data-testid="run-audit-attestation-counts">
          Attestation: {counts.join(' · ')}
        </span>
        {noReason > 0 && <NoReasonPill count={noReason} />}
      </span>
      {tallies.length > 0 && (
        <ul className="flex flex-col gap-1" aria-label="Reviewers">
          {tallies.map((tally) => (
            <ReviewerRow key={tally.reviewer} tally={tally} />
          ))}
        </ul>
      )}
      {divergences.length > 0 && (
        <ul className="flex flex-col gap-2" aria-label="Panel divergences">
          {divergences.map((divergence) => (
            <DivergenceRow
              key={`${divergence.panelRecordId ?? divergence.reviewer}/${divergence.producer}/${divergence.obligationId}`}
              divergence={divergence}
            />
          ))}
        </ul>
      )}
    </section>
  );
}

function sumOf<T>(rows: readonly T[], value: (row: T) => number): number {
  return rows.reduce((total, row) => total + value(row), 0);
}

// "9 claims · 1 code-checked · 5 judged · 3 reviewer-attested · 2 claim-only": a claim can be
// backed more than one way; claim-only is the doer's word alone.
function claimCounts(rows: readonly RunAuditDoerClaimsWire[]): string {
  return [
    countOf(
      sumOf(rows, (r) => r.claims),
      'claim',
    ),
    `${String(sumOf(rows, (r) => r.codeChecked))} code-checked`,
    `${String(sumOf(rows, (r) => r.judged))} judged`,
    `${String(sumOf(rows, (r) => r.reviewerAttested))} reviewer-attested`,
    `${String(sumOf(rows, (r) => r.claimOnly))} claim-only`,
  ].join(' · ');
}

// The judge over every record: its rounds and calls, and what became of the calls the doer was
// told of; a call a bound dropped never reached the doer.
function judgeLine(runs: readonly RunAuditJudgeRunWire[]): string {
  const parts = [
    countOf(
      sumOf(runs, (r) => r.rounds ?? 0),
      'round',
    ),
    countOf(
      sumOf(runs, (r) => r.calls ?? 0),
      'call',
    ),
    `${String(sumOf(runs, (r) => r.calledOut))} called out`,
    `${String(sumOf(runs, (r) => r.fixed))} fixed`,
    `${String(sumOf(runs, (r) => r.answered))} answered`,
  ];
  const notRejudged = sumOf(runs, (r) => r.notRejudged);
  if (notRejudged > 0) parts.push(`${String(notRejudged)} not re-judged`);
  const dropped = sumOf(runs, (r) => r.dropped);
  if (dropped > 0) parts.push(`${String(dropped)} dropped at a bound`);
  return `Judge: ${parts.join(' · ')}`;
}

function ClaimDocumentRow({ row }: { readonly row: RunAuditDoerClaimsWire }) {
  const backed = [
    `${String(row.codeChecked)} code-checked`,
    `${String(row.judged)} judged`,
    `${String(row.reviewerAttested)} reviewer-attested`,
  ];
  if (row.judgeCalledOut > 0) {
    backed.push(
      `judge called out ${String(row.judgeCalledOut)}, ${String(row.judgeFixed)} fixed, ${String(row.judgeAnswered)} answered`,
    );
  }
  return (
    <li
      className="flex flex-wrap items-center gap-2 text-xs"
      data-testid="run-audit-claim-document"
    >
      <span className="font-mono">{row.documentId}</span>
      <span className="text-muted-foreground">{row.producer}</span>
      <span>{countOf(row.claims, 'claim')}</span>
      <span className="text-muted-foreground">{backed.join(' · ')}</span>
      {row.claimOnly > 0 && (
        <Pill className={runAuditChip('claim_only')}>{row.claimOnly} claim-only</Pill>
      )}
      {row.judgeUnresolved > 0 && (
        <Pill className={runAuditChip('unresolved')}>
          {row.judgeUnresolved} judge {row.judgeUnresolved === 1 ? 'call' : 'calls'} unresolved
        </Pill>
      )}
    </li>
  );
}

// What backed the doer's claims on the records the run sealed with, per document, and the judge's
// run inside its sessions.
function DoerClaims({
  claims,
  judgeRuns,
}: {
  readonly claims: readonly RunAuditDoerClaimsWire[];
  readonly judgeRuns: readonly RunAuditJudgeRunWire[];
}) {
  if (claims.length === 0 && judgeRuns.length === 0) return null;
  const claimOnly = sumOf(claims, (r) => r.claimOnly);
  const unresolved = sumOf(judgeRuns, (r) => r.unresolved);
  return (
    <section className="flex flex-col gap-1" aria-label="Doer claims">
      <span className="flex flex-wrap items-center gap-2">
        <span className="text-xs font-medium" data-testid="run-audit-claim-counts">
          Claims: {claimCounts(claims)}
        </span>
        {claimOnly > 0 && (
          <Pill className={runAuditChip('claim_only')} data-testid="run-audit-claim-only">
            {claimOnly} on the doer’s word alone
          </Pill>
        )}
      </span>
      {judgeRuns.length > 0 && (
        <span className="flex flex-wrap items-center gap-2 text-xs">
          <span data-testid="run-audit-judge">{judgeLine(judgeRuns)}</span>
          {unresolved > 0 && (
            <Pill className={runAuditChip('unresolved')} data-testid="run-audit-judge-unresolved">
              {unresolved} unresolved
            </Pill>
          )}
        </span>
      )}
      {claims.length > 0 && (
        <ul className="flex flex-col gap-1" aria-label="Claims per document">
          {claims.map((row) => (
            <ClaimDocumentRow key={`${row.producer}/${row.documentId}`} row={row} />
          ))}
        </ul>
      )}
    </section>
  );
}

const CATCHER_LABEL: Record<RunAuditCatcher, string> = {
  gate: 'gate',
  ready_check: 'ready check',
  judge: 'judge',
  none: 'not caught',
  unknown: 'gate unknown',
};

function catcherChip(caughtBy: RunAuditCatcher): string {
  if (caughtBy === 'none') return runAuditChip('not_caught');
  if (caughtBy === 'unknown') return runAuditChip('gate_unknown');
  return runAuditChip('caught');
}

// "8 items · gate 1 · ready check 2 · judge 4 · not caught 2": an item can be caught by more
// than one check.
function catchCounts(rows: readonly RunAuditReadyCheckWire[]): string {
  const of = (match: (row: RunAuditReadyCheckWire) => boolean) =>
    rows.filter((row) => match(row)).length;
  const parts = [
    countOf(rows.length, 'item'),
    `gate ${String(of((r) => r.caughtByGate === true))}`,
    `ready check ${String(of((r) => r.caughtByReadyCheck))}`,
    `judge ${String(of((r) => r.caughtByJudge === true))}`,
    `not caught ${String(of((r) => r.caughtBy === 'none'))}`,
  ];
  const disputed = of((r) => r.disputedLater === true);
  if (disputed > 0) parts.push(`${String(disputed)} a reviewer disputed later`);
  return parts.join(' · ');
}

function CatchRow({ row }: { readonly row: RunAuditReadyCheckWire }) {
  return (
    <li className="flex flex-wrap items-center gap-2 text-xs" data-testid="run-audit-catch">
      <Pill className={catcherChip(row.caughtBy)}>{CATCHER_LABEL[row.caughtBy]}</Pill>
      <span className="font-mono">{row.ref}</span>
      <span className="text-muted-foreground">
        {row.activityType}
        {row.outcome !== null && ` · ready turn: ${row.outcome}`}
        {row.judgeDropped === true && ' · judge’s call dropped at a bound'}
      </span>
      {row.disputedLater === true && (
        <span className="text-warning">disputed later by {row.disputedBy ?? 'a reviewer'}</span>
      )}
    </li>
  );
}

// Which of a run's in-session checks caught each item, and the ones a reviewer still disputed —
// those first. A gate catch is unknown on a refusal stored without its obligation ids.
function ReadyChecks({ rows }: { readonly rows: readonly RunAuditReadyCheckWire[] }) {
  if (rows.length === 0) return null;
  const unknown = rows.filter((row) => row.caughtBy === 'unknown').length;
  const ordered = rows.toSorted(
    (a, b) => Number(b.disputedLater === true) - Number(a.disputedLater === true),
  );
  return (
    <section className="flex flex-col gap-1" aria-label="Caught in session">
      <span className="flex flex-wrap items-center gap-2">
        <span className="text-xs font-medium" data-testid="run-audit-catch-counts">
          Caught in session: {catchCounts(rows)}
        </span>
        {unknown > 0 && (
          <Pill className={runAuditChip('gate_unknown')} data-testid="run-audit-gate-unknown">
            gate unknown for {countOf(unknown, 'item')}
          </Pill>
        )}
      </span>
      <ul className="flex flex-col gap-1" aria-label="Items">
        {ordered.map((row) => (
          <CatchRow key={`${row.attemptId}/${row.ref}`} row={row} />
        ))}
      </ul>
    </section>
  );
}

function coverageLabel(kind: RunAuditCoverageWire['kind']): string {
  if (kind === 'area') return 'area no obligation reached';
  if (kind === 'path') return 'file no obligation reached';
  if (kind === 'off_list') return 'finding on no obligation';
  return 'refused: blocking finding on no disputed obligation';
}

function Coverage({ coverage }: { readonly coverage: readonly RunAuditCoverageWire[] }) {
  if (coverage.length === 0) return null;
  return (
    <section className="flex flex-col gap-1" aria-label="Coverage">
      <span className="text-xs font-medium">
        Coverage: where more <span className="font-mono">_rogo/</span> documents may be needed
      </span>
      <ul className="flex flex-col gap-1">
        {coverage.map((fact) => (
          <li
            key={`${fact.kind}/${fact.key}`}
            className="flex flex-wrap items-center gap-2 text-xs"
            data-testid="run-audit-coverage"
          >
            <Pill
              className={runAuditChip(
                fact.kind === 'area' || fact.kind === 'path' ? 'uncovered' : fact.kind,
              )}
            >
              {coverageLabel(fact.kind)}
            </Pill>
            {(fact.kind === 'area' || fact.kind === 'path') && (
              <span className="font-mono">{fact.key}</span>
            )}
            {fact.kind !== 'area' && fact.kind !== 'path' && (
              <span className="text-muted-foreground">
                {[fact.step, fact.weight, fact.area, fact.concern]
                  .filter((part): part is string => part !== null)
                  .join(' · ')}
              </span>
            )}
            {fact.detail !== null && <span>{fact.detail}</span>}
          </li>
        ))}
      </ul>
    </section>
  );
}

export function RunAuditView({
  crId,
  response,
  obligationTitles,
}: {
  readonly crId: string;
  readonly response: RunAuditResponse;
  readonly obligationTitles?: ObligationTitles | undefined;
}) {
  if (response.state === 'not_recorded') {
    return (
      <p className="text-xs text-muted-foreground" data-testid="run-audit">
        Run audit: no run record — this change request ended before recording began.
      </p>
    );
  }
  if (response.state === 'pending') {
    const run = runOf(response.generation);
    return (
      <Banner tone="info" data-testid="run-audit">
        Run audit pending: the run record{run === null ? '' : ` of ${run}`} is sealed and its audit
        is being written.
      </Banner>
    );
  }
  const { audit } = response;
  const failed = failedChecks(audit);
  return (
    <Disclosure
      data-testid="run-audit"
      className="rounded border px-3 py-2 text-sm"
      summary={<Summary audit={audit} />}
      summaryClassName="cursor-pointer"
    >
      <div className="mt-2 flex max-h-80 flex-col gap-3 overflow-y-auto">
        {failed.length > 0 && (
          <ul className="flex flex-col gap-1" aria-label="Failed checks">
            {failed.map((check) => (
              <li key={check.checkId} className="flex flex-wrap items-center gap-2">
                <Pill className={runAuditChip(check.status === 'error' ? 'error' : check.severity)}>
                  {check.status === 'error' ? 'error' : check.severity}
                </Pill>
                <span>{check.title}</span>
                <span className="text-xs text-muted-foreground">{check.checkId}</span>
                {check.error !== null && (
                  <span className="text-xs text-destructive">{check.error}</span>
                )}
              </li>
            ))}
          </ul>
        )}
        {audit.findings.length > 0 && (
          <ul className="flex flex-col gap-2" aria-label="Findings">
            {audit.findings.map((finding) => (
              <FindingRow key={finding.id} crId={crId} finding={finding} />
            ))}
          </ul>
        )}
        <Obligations obligations={audit.obligations} titles={obligationTitles} />
        <Attestation attestations={audit.attestations} divergences={audit.panelDivergences} />
        <DoerClaims claims={audit.doerClaims} judgeRuns={audit.judgeRuns} />
        <ReadyChecks rows={audit.readyChecks} />
        <Coverage coverage={audit.coverage} />
        <p className="text-xs text-muted-foreground">
          {audit.checkSet} · {audit.passed} of {audit.checks.length} checks passed
          {(audit.waivedChecks ?? 0) > 0 && (
            <span> · {audit.waivedChecks} submission checks waived by a person</span>
          )}
          {audit.rebuild ? ' · rebuilt' : ''}
        </p>
      </div>
    </Disclosure>
  );
}

export function RunAuditPanel({
  crId,
  status,
  apiUrl,
  accessToken,
  obligationTitles,
}: {
  readonly crId: string;
  readonly status: string;
  readonly apiUrl: string;
  readonly accessToken: string;
  // Obligation id → title from the CR snapshot's ledgers; without it each obligation shows its id.
  readonly obligationTitles?: ObligationTitles | undefined;
}) {
  const api = useMemo<BrowserApi>(() => ({ apiUrl, accessToken }), [apiUrl, accessToken]);
  const ended = ENDED.has(status);
  const [response, setResponse] = useState<RunAuditResponse | null>(null);
  const [error, setError] = useState<unknown>(null);

  useEffect(() => {
    if (!ended) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const read = (): void => {
      fetchRunAudit(api, crId).then(
        (next) => {
          if (!live) return;
          setError(null);
          setResponse(next);
          if (next.state === 'pending') timer = setTimeout(read, PENDING_POLL_MS);
        },
        (readError: unknown) => {
          // A read that failed says so (failures-always-visible 3.4), never
          // an audit that is simply not there.
          if (live) setError(readError ?? new Error('The server did not answer.'));
        },
      );
    };
    read();
    return () => {
      live = false;
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [api, crId, ended]);

  if (!ended) return null;
  if (response === null && error !== null) {
    return <LoadError className="mt-2" what="the run audit" error={error} />;
  }
  if (response === null) return null;
  return (
    <div className="mt-2">
      <RunAuditView crId={crId} response={response} obligationTitles={obligationTitles} />
    </div>
  );
}
