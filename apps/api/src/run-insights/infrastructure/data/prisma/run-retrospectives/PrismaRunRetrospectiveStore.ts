// RunRetrospectiveStore on Postgres (_plans/cr-retro/run-retrospective-service.md, 4.1): schema
// `run_retrospectives`. The partial unique indexes make an automatic retrospective and an accept
// once-only; the views answer a finding's history. The shared lease helper also holds the legacy
// lease during expansion; the retrospective cutoff is read through the shared cursor port.

import type {
  RunRetrospective,
  RunRetrospectiveChange,
  RunRetrospectiveDecision,
  RunRetrospectiveDecisionWorkItem,
  RunRetrospectiveFollowUp,
  RunRetrospectiveProposal,
} from '@prisma/client';
import { Prisma, type PrismaClient } from '@prisma/client';
import type { ISweepCursors } from '../../../../../shared/core/ports/SweepCursors.port.js';
import type { ISweepLeases } from '../../../../../shared/core/ports/SweepLeases.port.js';

import type {
  FindingSeverity,
  FindingTarget,
} from '../../../../core/run-analysis/domain/finding.js';
import type {
  AcrossFindingRow,
  Change,
  ChangeKind,
  Decision,
  DecisionKind,
  DecisionWorkItem,
  FindingRow,
  FindingsAcrossFilter,
  FingerprintHistory,
  FingerprintScope,
  FollowUp,
  NewChange,
  NewDecision,
  NewFollowUp,
  NewProposal,
  NewRetrospective,
  Proposal,
  ProposalDraft,
  Requester,
  Retrospective,
  RetrospectiveCountInput,
} from '../../../../core/run-retrospectives/domain.js';
import type { RunRetrospectiveStore } from '../../../../core/run-retrospectives/ports/RunRetrospectiveStore.port.js';
import type { RetrospectiveTrigger } from '../../../../core/run-retrospectives/types/type.js';

const SINCE_KEY = 'retrospectives_since';

function retrospectiveOf(row: RunRetrospective): Retrospective {
  return {
    id: row.id,
    changeRequestId: row.changeRequestId,
    customerId: row.customerId,
    repositoryId: row.repositoryId,
    recordId: row.recordId,
    typeId: row.typeId,
    trigger: row.trigger as RetrospectiveTrigger,
    requestedBy: { kind: row.requestedByKind as Requester['kind'], id: row.requestedById },
    note: row.note,
    onSnapshot: row.onSnapshot,
    checksAnalysisId: row.checksAnalysisId,
    analysisId: row.analysisId,
    failure: row.failure,
    announcedAt: row.announcedAt,
    createdAt: row.createdAt,
  };
}

function followUpOf(row: RunRetrospectiveFollowUp): FollowUp {
  return {
    retrospectiveId: row.retrospectiveId,
    seq: row.seq,
    analysisId: row.analysisId,
    conversationId: row.conversationId,
    askedBy: { kind: row.askedByKind as Requester['kind'], id: row.askedById },
    announcedAt: row.announcedAt,
    createdAt: row.createdAt,
  };
}

function proposalOf(row: RunRetrospectiveProposal): Proposal {
  if ((row.proposedBySub === null) === (row.proposedBySystemId === null)) {
    throw new Error('A finding proposal must have a proposer.');
  }
  return {
    id: row.id,
    findingId: row.findingId,
    retrospectiveId: row.retrospectiveId,
    customerId: row.customerId,
    proposer:
      row.proposedBySub === null
        ? { kind: 'system', id: row.proposedBySystemId ?? '' }
        : { kind: 'person', sub: row.proposedBySub },
    rationale: row.rationale,
    draft: row.draft as ProposalDraft,
    createdAt: row.createdAt,
  };
}

function decisionOf(row: RunRetrospectiveDecision): Decision {
  return {
    id: row.id,
    findingId: row.findingId,
    retrospectiveId: row.retrospectiveId,
    customerId: row.customerId,
    repositoryId: row.repositoryId,
    fingerprint: row.fingerprint,
    decision: row.decision as DecisionKind,
    decidedBy: row.decidedBy,
    note: row.note,
    fixedIn: row.fixedIn,
    filingError: row.filingError,
    createdAt: row.createdAt,
  };
}

function linkOf(row: RunRetrospectiveDecisionWorkItem): DecisionWorkItem {
  return {
    decisionId: row.decisionId,
    workItemId: row.workItemId,
    workItemRef: row.workItemRef,
    filed: row.filed,
    createdAt: row.createdAt,
  };
}

function changeOf(row: RunRetrospectiveChange): Change {
  return {
    seq: Number(row.seq),
    customerId: row.customerId,
    retrospectiveId: row.retrospectiveId,
    findingId: row.findingId,
    change: row.change as ChangeKind,
    createdAt: row.createdAt,
  };
}

function changeData(change: NewChange) {
  return {
    customerId: change.customerId,
    retrospectiveId: change.retrospectiveId,
    findingId: change.findingId,
    change: change.change,
  };
}

const isUniqueViolation = (error: unknown): boolean =>
  error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';

interface FindingViewRow {
  finding_id: string;
  retrospective_id: string;
  customer_id: string | null;
  repository_id: string | null;
  fingerprint: string;
  category: string;
  target: string;
  severity: string;
  step: string | null;
  key: string | null;
  title: string;
  suggestion: string | null;
  evidence: unknown;
  created_at: Date;
  decision: string | null;
  decided_at: Date | null;
  decided_by: string | null;
  decision_note: string | null;
  accepted_decision_id: string | null;
  work_item_id: string | null;
  work_item_ref: string | null;
  work_item_filed: boolean | null;
  filing_error: string | null;
  proposals: number;
  seen_in_crs: number;
  scope_decision: string | null;
  scope_decision_at: Date | null;
  scope_work_item_id: string | null;
  scope_work_item_ref: string | null;
  accepted: boolean;
  accepted_at: Date | null;
  fixed_in: string | null;
  scope_fixed_in: string | null;
  scope_fixed_at: Date | null;
}

interface AcrossViewRow extends FindingViewRow {
  created_us: bigint;
  type_id: string;
  change_request_id: string;
  record_id: string;
  retrospective_customer_id: string | null;
  retrospective_repository_id: string | null;
}

// A finding's time as a whole number of microseconds: exact, as the cursor compares it.
const CREATED_US = Prisma.sql`floor(extract(epoch from v.created_at) * 1000000)::bigint`;

// What `findingsAcross` filters on, in SQL.
function acrossWhere(filter: FindingsAcrossFilter): Prisma.Sql[] {
  const where = [Prisma.sql`v.created_at >= ${filter.since}`];
  if (filter.until !== undefined) where.push(Prisma.sql`v.created_at < ${filter.until}`);
  if (filter.customerId !== undefined) {
    where.push(Prisma.sql`r.customer_id = ${filter.customerId}::uuid`);
  }
  if (filter.target === 'rogo') where.push(Prisma.sql`v.target LIKE 'rogo\_%'`);
  else if (filter.target === 'target') where.push(Prisma.sql`v.target LIKE 'target\_%'`);
  else if (filter.target !== undefined) where.push(Prisma.sql`v.target = ${filter.target}`);
  if (filter.severities !== undefined) {
    where.push(
      filter.severities.length === 0
        ? Prisma.sql`false`
        : Prisma.sql`v.severity IN (${Prisma.join([...filter.severities])})`,
    );
  }
  if (filter.open) {
    where.push(
      Prisma.sql`v.decision IS NULL AND (v.scope_decision IS NULL OR v.scope_decision = 'fixed')`,
    );
  }
  if (filter.after !== undefined) {
    where.push(
      Prisma.sql`(${CREATED_US}, v.finding_id) < (${BigInt(filter.after.createdUs)}::bigint, ${filter.after.findingId}::uuid)`,
    );
  }
  return where;
}

interface FingerprintViewRow {
  customer_id: string | null;
  repository_id: string | null;
  fingerprint: string;
  cr_count: number;
  first_seen: Date;
  last_seen: Date;
  latest_decision: string | null;
  latest_decision_at: Date | null;
  accepted_work_item_id: string | null;
  accepted_work_item_ref: string | null;
  fixed_in: string | null;
  fixed_at: Date | null;
}

function findingRowOf(row: FindingViewRow): FindingRow {
  return {
    findingId: row.finding_id,
    retrospectiveId: row.retrospective_id,
    fingerprint: row.fingerprint,
    scope: {
      customerId: row.customer_id,
      repositoryId: row.repository_id,
      fingerprint: row.fingerprint,
    },
    category: row.category,
    target: row.target as FindingTarget,
    severity: row.severity as FindingSeverity,
    step: row.step,
    key: row.key,
    title: row.title,
    suggestion: row.suggestion,
    evidence: Array.isArray(row.evidence) ? row.evidence : [],
    decision: row.decision as DecisionKind | null,
    decidedAt: row.decided_at,
    decidedBy: row.decided_by,
    decisionNote: row.decision_note,
    fixedIn: row.fixed_in,
    accepted: row.accepted,
    acceptedAt: row.accepted_at,
    acceptedDecisionId: row.accepted_decision_id,
    workItemId: row.work_item_id,
    workItemRef: row.work_item_ref,
    workItemFiled: row.work_item_filed,
    filingError: row.filing_error,
    proposals: row.proposals,
    seenInCrs: row.seen_in_crs,
    scopeDecision: row.scope_decision as DecisionKind | null,
    scopeDecisionAt: row.scope_decision_at,
    scopeWorkItemId: row.scope_work_item_id,
    scopeWorkItemRef: row.scope_work_item_ref,
    scopeFixedIn: row.scope_fixed_in,
    scopeFixedAt: row.scope_fixed_at,
    createdAt: row.created_at,
  };
}

export class PrismaRunRetrospectiveStore implements RunRetrospectiveStore {
  private readonly leaseKey: string;

  // `leaseKey`: the settings row the reconciler's lease lives in (a test takes its own).
  constructor(
    private readonly prisma: PrismaClient,
    private readonly leases: ISweepLeases,
    private readonly cursors: ISweepCursors,
    options: { leaseKey?: string } = {},
  ) {
    this.leaseKey = options.leaseKey ?? 'reconcile_lease';
  }

  // ── settings ──

  async retrospectivesSince(): Promise<Date> {
    const value = await this.cursors.get(`run_insights.run_retrospective_settings:${SINCE_KEY}`);
    return value === null ? new Date(0) : new Date(value);
  }

  takeLease(holder: string, ttlMs: number): Promise<boolean> {
    return this.leases.acquire(
      `run_insights.run_retrospective_settings:${this.leaseKey}`,
      holder,
      ttlMs,
    );
  }

  releaseLease(holder: string): Promise<void> {
    return this.leases.release(`run_insights.run_retrospective_settings:${this.leaseKey}`, holder);
  }

  // ── retrospectives ──

  async create(retrospective: NewRetrospective): Promise<Retrospective | null> {
    try {
      const row = await this.prisma.runRetrospective.create({
        data: {
          id: retrospective.id,
          changeRequestId: retrospective.changeRequestId,
          customerId: retrospective.customerId,
          repositoryId: retrospective.repositoryId,
          recordId: retrospective.recordId,
          typeId: retrospective.typeId,
          trigger: retrospective.trigger,
          requestedByKind: retrospective.requestedBy.kind,
          requestedById: retrospective.requestedBy.id,
          note: retrospective.note,
          onSnapshot: retrospective.onSnapshot,
        },
      });
      return retrospectiveOf(row);
    } catch (error) {
      if (retrospective.trigger === 'auto' && isUniqueViolation(error)) return null;
      throw error;
    }
  }

  async get(id: string): Promise<Retrospective | null> {
    const row = await this.prisma.runRetrospective.findUnique({ where: { id } });
    return row === null ? null : retrospectiveOf(row);
  }

  async byAnalysis(analysisId: string): Promise<Retrospective | null> {
    const row = await this.prisma.runRetrospective.findFirst({ where: { analysisId } });
    return row === null ? null : retrospectiveOf(row);
  }

  async ofChangeRequest(changeRequestId: string): Promise<Retrospective[]> {
    const rows = await this.prisma.runRetrospective.findMany({
      where: { changeRequestId },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    return rows.map((row) => retrospectiveOf(row));
  }

  async link(
    id: string,
    analyses: { checksAnalysisId: string | null; analysisId: string },
  ): Promise<boolean> {
    const { count } = await this.prisma.runRetrospective.updateMany({
      where: { id, analysisId: null, failure: null },
      data: { checksAnalysisId: analyses.checksAnalysisId, analysisId: analyses.analysisId },
    });
    return count > 0;
  }

  async fail(id: string, failure: string): Promise<boolean> {
    const { count } = await this.prisma.runRetrospective.updateMany({
      where: { id, analysisId: null, failure: null },
      data: { failure },
    });
    return count > 0;
  }

  async queuedAutomatic(limit: number): Promise<Retrospective[]> {
    const rows = await this.prisma.runRetrospective.findMany({
      where: { trigger: 'auto', analysisId: null, failure: null },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      take: limit,
    });
    return rows.map((row) => retrospectiveOf(row));
  }

  async runningAutomatic(): Promise<Retrospective[]> {
    const rows = await this.prisma.runRetrospective.findMany({
      where: { trigger: 'auto', analysisId: { not: null }, announcedAt: null },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    return rows.map((row) => retrospectiveOf(row));
  }

  retrospectiveCount(input: RetrospectiveCountInput): Promise<number> {
    return this.prisma.runRetrospective.count({
      where: {
        typeId: { in: [...input.typeIds] },
        analysisId: { not: null },
        createdAt: { gt: input.since },
        ...(input.customerId !== undefined && { customerId: input.customerId }),
        ...(input.repositoryId !== undefined && { repositoryId: input.repositoryId }),
      },
    });
  }

  async unstarted(olderThan: Date, limit: number): Promise<Retrospective[]> {
    const rows = await this.prisma.runRetrospective.findMany({
      where: {
        trigger: { not: 'auto' },
        analysisId: null,
        failure: null,
        createdAt: { lt: olderThan },
      },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      take: limit,
    });
    return rows.map((row) => retrospectiveOf(row));
  }

  async unannounced(limit: number): Promise<Retrospective[]> {
    const rows = await this.prisma.runRetrospective.findMany({
      where: {
        announcedAt: null,
        OR: [{ analysisId: { not: null } }, { failure: { not: null } }],
      },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      take: limit,
    });
    return rows.map((row) => retrospectiveOf(row));
  }

  async announce(id: string, change: NewChange): Promise<boolean> {
    return this.prisma.$transaction(async (tx) => {
      const { count } = await tx.runRetrospective.updateMany({
        where: { id, announcedAt: null },
        data: { announcedAt: new Date() },
      });
      if (count === 0) return false;
      await tx.runRetrospectiveChange.create({ data: changeData(change) });
      return true;
    });
  }

  // ── follow-ups ──

  async addFollowUp(followUp: NewFollowUp): Promise<FollowUp> {
    // The next seq in its retrospective; a concurrent one that took it is retried.
    for (let attempt = 0; ; attempt += 1) {
      const last = await this.prisma.runRetrospectiveFollowUp.findFirst({
        where: { retrospectiveId: followUp.retrospectiveId },
        orderBy: { seq: 'desc' },
        select: { seq: true },
      });
      try {
        const row = await this.prisma.runRetrospectiveFollowUp.create({
          data: {
            retrospectiveId: followUp.retrospectiveId,
            seq: (last?.seq ?? 0) + 1,
            analysisId: followUp.analysisId,
            conversationId: followUp.conversationId,
            askedByKind: followUp.askedBy.kind,
            askedById: followUp.askedBy.id,
          },
        });
        return followUpOf(row);
      } catch (error) {
        if (!isUniqueViolation(error) || attempt >= 5) throw error;
      }
    }
  }

  async followUps(retrospectiveId: string): Promise<FollowUp[]> {
    const rows = await this.prisma.runRetrospectiveFollowUp.findMany({
      where: { retrospectiveId },
      orderBy: { seq: 'asc' },
    });
    return rows.map((row) => followUpOf(row));
  }

  async unannouncedFollowUps(limit: number): Promise<FollowUp[]> {
    const rows = await this.prisma.runRetrospectiveFollowUp.findMany({
      where: { announcedAt: null },
      orderBy: [{ createdAt: 'asc' }, { seq: 'asc' }],
      take: limit,
    });
    return rows.map((row) => followUpOf(row));
  }

  async announceFollowUp(
    retrospectiveId: string,
    seq: number,
    change: NewChange,
  ): Promise<boolean> {
    return this.prisma.$transaction(async (tx) => {
      const { count } = await tx.runRetrospectiveFollowUp.updateMany({
        where: { retrospectiveId, seq, announcedAt: null },
        data: { announcedAt: new Date() },
      });
      if (count === 0) return false;
      await tx.runRetrospectiveChange.create({ data: changeData(change) });
      return true;
    });
  }

  // ── proposals and decisions ──

  async addProposal(proposal: NewProposal): Promise<Proposal> {
    return this.prisma.$transaction(async (tx) => {
      const row = await tx.runRetrospectiveProposal.create({
        data: {
          id: proposal.id,
          findingId: proposal.findingId,
          retrospectiveId: proposal.retrospectiveId,
          customerId: proposal.customerId,
          proposedBySystemId: proposal.proposer.kind === 'system' ? proposal.proposer.id : null,
          proposedBySub: proposal.proposer.kind === 'person' ? proposal.proposer.sub : null,
          rationale: proposal.rationale,
          draft: proposal.draft as Prisma.InputJsonObject,
        },
      });
      await tx.runRetrospectiveChange.create({
        data: changeData({
          customerId: proposal.customerId,
          retrospectiveId: proposal.retrospectiveId,
          findingId: proposal.findingId,
          change: 'proposed',
        }),
      });
      return proposalOf(row);
    });
  }

  async proposalsOf(retrospectiveId: string): Promise<Proposal[]> {
    const rows = await this.prisma.runRetrospectiveProposal.findMany({
      where: { retrospectiveId },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    return rows.map((row) => proposalOf(row));
  }

  async decide(decision: NewDecision): Promise<Decision | null> {
    try {
      return await this.prisma.$transaction(async (tx) => {
        const row = await tx.runRetrospectiveDecision.create({
          data: {
            id: decision.id,
            findingId: decision.findingId,
            retrospectiveId: decision.retrospectiveId,
            customerId: decision.customerId,
            repositoryId: decision.repositoryId,
            fingerprint: decision.fingerprint,
            decision: decision.decision,
            decidedBy: decision.decidedBy,
            note: decision.note,
            fixedIn: decision.fixedIn ?? null,
          },
        });
        await tx.runRetrospectiveChange.create({
          data: changeData({
            customerId: decision.customerId,
            retrospectiveId: decision.retrospectiveId,
            findingId: decision.findingId,
            change: 'decided',
          }),
        });
        return decisionOf(row);
      });
    } catch (error) {
      // `decisions_one_accept` and `decisions_one_fixed`: a second accept or `fixed` is refused.
      if (decision.decision !== 'not_now' && isUniqueViolation(error)) return null;
      throw error;
    }
  }

  async decisionsOf(findingId: string): Promise<Decision[]> {
    const rows = await this.prisma.runRetrospectiveDecision.findMany({
      where: { findingId },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    });
    return rows.map((row) => decisionOf(row));
  }

  async setFilingError(decisionId: string, error: string): Promise<void> {
    await this.prisma.runRetrospectiveDecision.updateMany({
      where: { id: decisionId },
      data: { filingError: error },
    });
  }

  async linkWorkItem(
    decisionId: string,
    workItem: { id: string; ref: string },
    filed: boolean,
  ): Promise<boolean> {
    try {
      await this.prisma.$transaction([
        this.prisma.runRetrospectiveDecisionWorkItem.create({
          data: { decisionId, workItemId: workItem.id, workItemRef: workItem.ref, filed },
        }),
        this.prisma.runRetrospectiveDecision.updateMany({
          where: { id: decisionId },
          data: { filingError: null },
        }),
      ]);
      return true;
    } catch (error) {
      if (isUniqueViolation(error)) return false;
      throw error;
    }
  }

  async linkOf(decisionId: string): Promise<DecisionWorkItem | null> {
    const row = await this.prisma.runRetrospectiveDecisionWorkItem.findUnique({
      where: { decisionId },
    });
    return row === null ? null : linkOf(row);
  }

  // ── the views ──

  async findingRows(retrospectiveId: string): Promise<FindingRow[]> {
    const rows = await this.prisma.$queryRaw<FindingViewRow[]>`
      SELECT * FROM run_insights.v_run_retrospective_findings
      WHERE retrospective_id = ${retrospectiveId}::uuid
      ORDER BY created_at ASC, finding_id ASC`;
    return rows.map((row) => findingRowOf(row));
  }

  async findingsAcross(filter: FindingsAcrossFilter): Promise<AcrossFindingRow[]> {
    const rows = await this.prisma.$queryRaw<AcrossViewRow[]>`
      SELECT v.*, ${CREATED_US} AS created_us, r.type_id, r.change_request_id, r.record_id,
        r.customer_id AS retrospective_customer_id,
        r.repository_id AS retrospective_repository_id
      FROM run_insights.v_run_retrospective_findings v
      JOIN run_insights.retrospectives r ON r.id = v.retrospective_id
      WHERE ${Prisma.join(acrossWhere(filter), ' AND ')}
      ORDER BY created_us DESC, v.finding_id DESC
      LIMIT ${filter.limit}`;
    return rows.map((row) => ({
      ...findingRowOf(row),
      typeId: row.type_id,
      changeRequestId: row.change_request_id,
      recordId: row.record_id,
      customerId: row.retrospective_customer_id,
      repositoryId: row.retrospective_repository_id,
      cursor: { createdUs: Number(row.created_us), findingId: row.finding_id },
    }));
  }

  async history(scope: FingerprintScope): Promise<FingerprintHistory | null> {
    const [row] = await this.prisma.$queryRaw<FingerprintViewRow[]>`
      SELECT * FROM run_insights.v_fingerprints
      WHERE customer_id IS NOT DISTINCT FROM ${scope.customerId}::uuid
        AND repository_id IS NOT DISTINCT FROM ${scope.repositoryId}::uuid
        AND fingerprint = ${scope.fingerprint}`;
    if (row === undefined) return null;
    return {
      customerId: row.customer_id,
      repositoryId: row.repository_id,
      fingerprint: row.fingerprint,
      crCount: row.cr_count,
      firstSeen: row.first_seen,
      lastSeen: row.last_seen,
      latestDecision: row.latest_decision as DecisionKind | null,
      latestDecisionAt: row.latest_decision_at,
      acceptedWorkItemId: row.accepted_work_item_id,
      acceptedWorkItemRef: row.accepted_work_item_ref,
      fixedIn: row.fixed_in,
      fixedAt: row.fixed_at,
    };
  }

  // ── the feed ──

  async changes(input: {
    customerId: string;
    after: number;
    limit: number;
    settledBefore: Date;
  }): Promise<Change[]> {
    const rows = await this.prisma.runRetrospectiveChange.findMany({
      where: {
        customerId: input.customerId,
        seq: { gt: BigInt(input.after) },
        createdAt: { lt: input.settledBefore },
      },
      orderBy: { seq: 'asc' },
      take: input.limit,
    });
    return rows.map((row) => changeOf(row));
  }
}
