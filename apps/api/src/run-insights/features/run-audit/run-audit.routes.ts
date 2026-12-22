// The Run Audit Service's route (_plans/cr-retro/run-audit-service.md, 5.1), mounted at
// `/api/change-requests/:id/run-audit`, before the change request routes: the CR's latest audit —
// its latest final record's, the run a redo started last (_plans/one-redo-always-available.md 1.8) —
// its checks, findings and what the run cost — or `pending` (the record is sealed, the audit not
// yet written) or `not_recorded` (still running, or ended before the recording cutoff). People
// read it, and so do Systems, for their own customer: the audit's stored customer, read on the
// server, so a bot reads an audit after its CR is deleted. From `audit@6` on it carries how each
// reviewer attested and where a panel's consolidator confirmed a member's dispute
// (in-session-doer-validation 10.3, 11.0), what backed each of a doer's claims per document, the
// judge's run per producer record, and which of the doer's checks caught each ready-check item
// (10.4, 11.0).

import {
  type RunAuditAttestationWire,
  type RunAuditCostWire,
  type RunAuditCoverageWire,
  type RunAuditDoerClaimsWire,
  type RunAuditJudgeRunWire,
  type RunAuditObligationWire,
  type RunAuditPanelDivergenceWire,
  type RunAuditReadyCheckWire,
  type RunAuditResponse,
  type RunAuditSeverity,
  runAuditCatcherSchema,
  runAuditCrParamSchema,
} from '@rogo/api-schemas';
import { type Router as ExpressRouter, type Request, Router } from 'express';

import { getChangeRequestGateway } from '../../../change-requests/core/ports/ChangeRequestGateway.port.js';
import { getOrgDirectory } from '../../../organization/core/ports/OrgDirectory.port.js';
import { allowsSystems } from '../../../platform/features/middleware/systems.js';
import { validate } from '../../../platform/features/middleware/validate.js';
import { Viewer } from '../../../shared/core/domain/access-scope.js';
import { checkTitleOf } from '../../core/run-audit/check-sets.js';
import type {
  AuditAttestationRow,
  AuditCoverageRow,
  AuditDoerClaimRow,
  AuditNumber,
  AuditObligationRow,
  AuditReadyCheckRow,
  RunAudit,
} from '../../core/run-audit/domain.js';
import {
  type AuditFinding,
  type ChangeRequestAudit,
  getRunAuditService,
} from '../../core/run-audit/RunAuditService.js';

const OWNER = Viewer.rogo('the customer a change request belongs to');

export const crRunAuditRouter: ExpressRouter = Router({ mergeParams: true });

const crIdOf = (req: Request): string => (req.params as { id: string }).id;

// The customer a System must be: the audit's, else its sealed record's, else the CR's. The bots'
// toolset checks `run_audit` with it too.
export async function auditCustomerOf(changeRequestId: string): Promise<string | null> {
  const found = await getRunAuditService().auditOfChangeRequest(changeRequestId);
  if (found.state === 'audited') return found.audit.customerId;
  if (found.state === 'pending') return found.customerId;
  const [summary] = await getChangeRequestGateway().summaries([changeRequestId], OWNER);
  return summary === undefined
    ? null
    : getOrgDirectory().customerOfRepository(summary.repositoryId);
}

async function customerOf(req: Request): Promise<string | null> {
  if (!runAuditCrParamSchema.safeParse(req.params).success) return null;
  return auditCustomerOf(crIdOf(req));
}

function costOf(numbers: readonly AuditNumber[]): RunAuditCostWire {
  const run = new Map(numbers.filter((n) => n.scope === 'run').map((n) => [n.metric, n.value]));
  const of = (metric: string): number => run.get(metric) ?? 0;
  return {
    costUsd: of('cost_usd'),
    unpricedSessions: of('unpriced_sessions'),
    subscriptionSessions: of('unpriced_subscription_sessions'),
    tokensIn: of('tokens_in'),
    tokensCached: of('tokens_cached'),
    tokensOut: of('tokens_out'),
    attempts: of('attempts'),
    retries: of('retries'),
    redos: of('redos'),
    wallMs: of('wall_ms'),
  };
}

// Where each obligation stood at seal: the final record's doer rows, with the reviews whose dispute
// stands (design-review-convergence 7.9). Disputed first.
const STANDING_ORDER = ['disputed', 'unattested', 'not_reviewed', 'confirmed', 'not_owed'];

function obligationsOf(rows: readonly AuditObligationRow[]): RunAuditObligationWire[] {
  const finals = rows.filter((row) => row.role === 'doer' && row.final === true);
  return finals
    .map((row): RunAuditObligationWire => {
      const disputes = rows.filter(
        (r) =>
          r.role === 'reviewer' &&
          r.producerAttemptId === row.attemptId &&
          r.obligationId === row.obligationId &&
          r.assessment === 'disputed',
      );
      const standing = row.standing ?? 'not_reviewed';
      return {
        producer: row.producer,
        obligationId: row.obligationId,
        documentId: row.documentId,
        level: row.level,
        answer: row.answer,
        standing,
        disputes: row.disputes ?? 0,
        resolved: row.resolved === true,
        disputedBy:
          standing === 'disputed' ? [...new Set(disputes.map((r) => r.activityType))] : [],
        reason: disputes.at(-1)?.reason ?? null,
      };
    })
    .toSorted(
      (a, b) =>
        STANDING_ORDER.indexOf(a.standing) - STANDING_ORDER.indexOf(b.standing) ||
        b.disputes - a.disputes ||
        a.obligationId.localeCompare(b.obligationId),
    );
}

// The coverage facts a person acts on (7.10): changed code no obligation reached, and findings no
// obligation covers.
function coverageOf(rows: readonly AuditCoverageRow[]): RunAuditCoverageWire[] {
  return rows.flatMap((row): RunAuditCoverageWire[] => {
    const kind = row.kind;
    if (kind !== 'area' && kind !== 'path' && kind !== 'off_list' && kind !== 'refused') return [];
    if ((kind === 'area' || kind === 'path') && row.uncovered !== true) return [];
    return [
      {
        kind,
        key: row.key,
        step: row.activityType,
        area: row.area,
        concern: row.concern,
        weight: row.weight,
        detail: row.detail,
      },
    ];
  });
}

// `attestation.quality@1`'s rows (10.3), in the audit's order: one per reviewer record × producer it
// attested, and one per obligation a panel member disputed and its consolidator confirmed.
function attestationsOf(rows: readonly AuditAttestationRow[]): RunAuditAttestationWire[] {
  return rows
    .filter((row) => row.kind === 'reviewer')
    .map((row) => ({
      reviewer: row.reviewer,
      activityType: row.activityType,
      role: row.role,
      memberKey: row.memberKey,
      panelRecordId: row.panelRecordId,
      stepId: row.stepId,
      cycle: row.cycle,
      producer: row.producer,
      superseded: row.superseded,
      person: row.person,
      attested: row.attested ?? 0,
      confirmed: row.confirmed ?? 0,
      confirmedNoReason: row.confirmedNoReason ?? 0,
      disputed: row.disputed ?? 0,
      confirmRate: row.confirmRate,
    }));
}

function panelDivergencesOf(rows: readonly AuditAttestationRow[]): RunAuditPanelDivergenceWire[] {
  return rows.flatMap((row): RunAuditPanelDivergenceWire[] => {
    if (row.kind !== 'divergence' || row.obligationId === null) return [];
    const disputedBy = (row.disputedBy ?? '').split(',').filter((key) => key !== '');
    return [
      {
        reviewer: row.reviewer,
        panelRecordId: row.panelRecordId,
        stepId: row.stepId,
        cycle: row.cycle,
        producer: row.producer,
        obligationId: row.obligationId,
        disputedBy,
        membersDisputing: row.membersDisputing ?? disputedBy.length,
        reason: row.reason,
        memberReason: row.memberReason,
        superseded: row.superseded,
      },
    ];
  });
}

// `doer.claims@1`'s claim rows (10.4) on the records the run sealed with, per producer and
// document in the audit's order: what backed them, and what became of the judge's calls.
function doerClaimsOf(rows: readonly AuditDoerClaimRow[]): RunAuditDoerClaimsWire[] {
  const byDocument = new Map<
    string,
    { producer: string; documentId: string; claims: AuditDoerClaimRow[] }
  >();
  for (const row of rows) {
    if (row.kind !== 'claim' || !row.final || row.documentId === null) continue;
    const key = `${row.activityType}\n${row.documentId}`;
    const group = byDocument.get(key) ?? {
      producer: row.activityType,
      documentId: row.documentId,
      claims: [],
    };
    group.claims.push(row);
    byDocument.set(key, group);
  }
  return [...byDocument.values()].map(({ producer, documentId, claims }) => {
    const count = (match: (row: AuditDoerClaimRow) => boolean): number =>
      claims.filter((row) => match(row)).length;
    return {
      producer,
      documentId,
      claims: claims.length,
      codeChecked: count((row) => row.codeChecked === true),
      judged: count((row) => row.judged === true),
      reviewerAttested: count((row) => row.attested === true),
      claimOnly: count((row) => row.claimClass === 'claim_only'),
      judgeCalledOut: count((row) => row.judgeFix !== null),
      judgeFixed: count((row) => row.judgeFix === 'fixed'),
      judgeAnswered: count((row) => row.judgeFix === 'answered'),
      judgeNotRejudged: count((row) => row.judgeFix === 'not_rejudged'),
      judgeUnresolved: count((row) => row.judgeFix === 'unresolved'),
    };
  });
}

// `doer.claims@1`'s judge rows: the judge's run on each producer record.
function judgeRunsOf(rows: readonly AuditDoerClaimRow[]): RunAuditJudgeRunWire[] {
  return rows
    .filter((row) => row.kind === 'judge')
    .map((row) => ({
      producer: row.activityType,
      attemptId: row.attemptId,
      final: row.final,
      rounds: row.rounds,
      calls: row.calls,
      supports: row.supports ?? 0,
      contradicts: row.contradicts ?? 0,
      unsupported: row.unsupported ?? 0,
      notChecked: row.notChecked ?? 0,
      dropped: row.dropped ?? 0,
      calledOut: row.calledOut ?? 0,
      fixed: row.fixed ?? 0,
      answered: row.answered ?? 0,
      notRejudged: row.notRejudged ?? 0,
      unresolved: row.unresolved ?? 0,
    }));
}

// `review.ready_check@2`'s rows (10.4), in the audit's order; a row whose catcher this wire does
// not know is left out rather than mislabelled.
function readyChecksOf(rows: readonly AuditReadyCheckRow[]): RunAuditReadyCheckWire[] {
  return rows.flatMap((row): RunAuditReadyCheckWire[] => {
    const caughtBy = runAuditCatcherSchema.safeParse(row.caughtBy);
    if (!caughtBy.success) return [];
    return [
      {
        activityType: row.activityType,
        role: row.role,
        attemptId: row.attemptId,
        ref: row.ref,
        kind: row.kind,
        outcome: row.outcome,
        caughtByGate: row.caughtByGate,
        caughtByReadyCheck: row.caughtByReadyCheck,
        caughtByJudge: row.caughtByJudge,
        judgeDropped: row.judgeDropped,
        caughtBy: caughtBy.data,
        disputedLater: row.disputedLater,
        disputedBy: row.disputedBy,
      },
    ];
  });
}

function severityOfFinding(audit: RunAudit, finding: AuditFinding): RunAuditSeverity {
  const check = audit.checks.find((c) => c.checkId === finding.checkOrKind);
  if (check !== undefined) return check.severity;
  return finding.severity === 'major' ? 'blocking' : 'advisory';
}

export function wireRunAudit(found: ChangeRequestAudit): RunAuditResponse {
  if (found.state === 'not_recorded') return { state: 'not_recorded' };
  if (found.state === 'pending') {
    return {
      state: 'pending',
      recordId: found.recordId,
      sealedAt: found.sealedAt.toISOString(),
      generation: found.generation,
    };
  }
  const { audit, findings, generation } = found;
  return {
    state: 'audited',
    audit: {
      id: audit.id,
      recordId: audit.recordId,
      generation,
      changeRequestId: audit.changeRequestId,
      crNumber: audit.crNumber,
      checkSet: audit.checkSet,
      crStatus: audit.crStatus,
      sealedAt: audit.sealedAt?.toISOString() ?? null,
      auditedAt: audit.auditedAt.toISOString(),
      rebuild: audit.rebuild,
      complete: audit.complete,
      blockingFailed: audit.blockingFailed,
      advisoryFailed: audit.advisoryFailed,
      errored: audit.errored,
      passed: audit.passed,
      ...(audit.numbers.some(
        (number) => number.scope === 'run' && number.metric === 'checks_waived' && number.value > 0,
      ) && {
        waivedChecks:
          audit.numbers.find(
            (number) => number.scope === 'run' && number.metric === 'checks_waived',
          )?.value ?? 0,
      }),
      checks: audit.checks.map((c) => ({
        checkId: c.checkId,
        title: checkTitleOf(c.checkId),
        severity: c.severity,
        status: c.status,
        error: c.error,
      })),
      findings: findings.map((f) => ({
        id: f.id,
        checkId: f.checkOrKind,
        severity: severityOfFinding(audit, f),
        step: f.step ?? null,
        key: f.key ?? null,
        title: f.title,
        suggestion: f.suggestion ?? null,
      })),
      cost: costOf(audit.numbers),
      obligations: obligationsOf(audit.obligations),
      coverage: coverageOf(audit.coverage),
      attestations: attestationsOf(audit.attestations),
      panelDivergences: panelDivergencesOf(audit.attestations),
      doerClaims: doerClaimsOf(audit.doerClaims),
      judgeRuns: judgeRunsOf(audit.doerClaims),
      readyChecks: readyChecksOf(audit.readyChecks),
      stepIns: audit.stepIns.map((row) => ({
        stepInId: row.stepInId,
        activityRecordId: row.activityRecordId,
        activityType: row.activityType,
        mode: row.mode,
        by: row.by,
        outcome: row.outcome,
        requestedAt: row.requestedAt?.toISOString() ?? null,
        stopWaitMs: row.stopWaitMs,
        chatMs: row.chatMs,
        carriedOn: row.carriedOn,
        resumed: row.resumed,
      })),
    },
  };
}

crRunAuditRouter.get(
  '/',
  allowsSystems({ customerOf }),
  validate({ params: runAuditCrParamSchema }),
  async (req, res) => {
    const found = await getRunAuditService().auditOfChangeRequest(crIdOf(req));
    res.json({ data: wireRunAudit(found) });
  },
);
