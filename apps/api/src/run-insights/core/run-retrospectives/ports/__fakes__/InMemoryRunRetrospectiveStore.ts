// The retrospective store in memory, held to the same contract as the Prisma adapter
// (test/port-contracts/RunRetrospectiveStore.contract.ts). Its views read the analyses' findings
// the way the SQL views read `run_insights.findings`: through what it is given.

import type { Finding } from '../../../run-analysis/domain/finding.js';
import {
  type AcrossFindingRow,
  type Change,
  type Decision,
  type DecisionWorkItem,
  type FindingRow,
  type FindingsAcrossFilter,
  type FindingsCursor,
  type FingerprintHistory,
  type FingerprintScope,
  type FollowUp,
  type NewChange,
  type NewDecision,
  type NewFollowUp,
  type NewProposal,
  type NewRetrospective,
  type Proposal,
  type Retrospective,
  type RetrospectiveCountInput,
  scopeOf,
  targetMatches,
} from '../../domain.js';
import type { RunRetrospectiveStore } from '../RunRetrospectiveStore.port.js';

export interface InMemoryRunRetrospectiveStoreOptions {
  // Every finding of every analysis, as `run_insights.findings` holds them.
  findings?: () => readonly Finding[];
  now?: () => Date;
  retrospectivesSince?: Date;
}

// A clock that never repeats an instant, so the latest of two rows written in one millisecond is
// still the latest (Postgres stamps microseconds).
function monotonic(): () => Date {
  let last = 0;
  return () => {
    last = Math.max(Date.now(), last + 1);
    return new Date(last);
  };
}

const sameScope = (a: FingerprintScope, b: FingerprintScope): boolean =>
  a.customerId === b.customerId &&
  a.repositoryId === b.repositoryId &&
  a.fingerprint === b.fingerprint;

// Whether `a` comes after `b` newest first: older, or as old with a lower id (as Postgres orders
// `(created_at, id)`).
function before(a: FindingsCursor, b: FindingsCursor): boolean {
  return a.createdUs < b.createdUs || (a.createdUs === b.createdUs && a.findingId < b.findingId);
}

function newestCursorFirst(left: FindingsCursor, right: FindingsCursor): number {
  if (before(left, right)) return 1;
  return before(right, left) ? -1 : 0;
}

const newestFirst = <T extends { createdAt: Date }>(rows: readonly T[]): T[] =>
  rows.toSorted((a, b) => b.createdAt.getTime() - a.createdAt.getTime());

export class InMemoryRunRetrospectiveStore implements RunRetrospectiveStore {
  readonly retrospectives = new Map<string, Retrospective>();
  readonly followUpRows: FollowUp[] = [];
  readonly proposalRows: Proposal[] = [];
  readonly decisionRows: Decision[] = [];
  readonly links: DecisionWorkItem[] = [];
  readonly changeRows: Change[] = [];
  private lease: { holder: string; until: number } | null = null;
  private readonly now: () => Date;
  private readonly findings: () => readonly Finding[];
  private since: Date;

  constructor(options: InMemoryRunRetrospectiveStoreOptions = {}) {
    this.now = options.now ?? monotonic();
    this.findings = options.findings ?? (() => []);
    this.since = options.retrospectivesSince ?? new Date(0);
  }

  setRetrospectivesSince(since: Date): void {
    this.since = since;
  }

  retrospectiveCount(input: RetrospectiveCountInput): Promise<number> {
    const count = [...this.retrospectives.values()].filter(
      (r) =>
        r.analysisId !== null &&
        input.typeIds.includes(r.typeId) &&
        r.createdAt.getTime() > input.since.getTime() &&
        (input.customerId === undefined || r.customerId === input.customerId) &&
        (input.repositoryId === undefined || r.repositoryId === input.repositoryId),
    ).length;
    return Promise.resolve(count);
  }

  // ── settings ──

  retrospectivesSince(): Promise<Date> {
    return Promise.resolve(this.since);
  }

  takeLease(holder: string, ttlMs: number): Promise<boolean> {
    const at = this.now().getTime();
    if (this.lease !== null && this.lease.holder !== holder && this.lease.until > at) {
      return Promise.resolve(false);
    }
    this.lease = { holder, until: at + ttlMs };
    return Promise.resolve(true);
  }

  releaseLease(holder: string): Promise<void> {
    if (this.lease?.holder === holder) this.lease = null;
    return Promise.resolve();
  }

  // ── retrospectives ──

  create(retrospective: NewRetrospective): Promise<Retrospective | null> {
    if (
      retrospective.trigger === 'auto' &&
      [...this.retrospectives.values()].some(
        (r) =>
          r.trigger === 'auto' &&
          r.recordId === retrospective.recordId &&
          r.typeId === retrospective.typeId,
      )
    ) {
      return Promise.resolve(null);
    }
    const created: Retrospective = {
      ...structuredClone(retrospective),
      checksAnalysisId: null,
      analysisId: null,
      failure: null,
      announcedAt: null,
      createdAt: this.now(),
    };
    this.retrospectives.set(created.id, created);
    return Promise.resolve(structuredClone(created));
  }

  get(id: string): Promise<Retrospective | null> {
    const found = this.retrospectives.get(id);
    return Promise.resolve(found === undefined ? null : structuredClone(found));
  }

  byAnalysis(analysisId: string): Promise<Retrospective | null> {
    const [found] = this.where((r) => r.analysisId === analysisId);
    return Promise.resolve(found ?? null);
  }

  ofChangeRequest(changeRequestId: string): Promise<Retrospective[]> {
    return Promise.resolve(this.where((r) => r.changeRequestId === changeRequestId));
  }

  link(
    id: string,
    analyses: { checksAnalysisId: string | null; analysisId: string },
  ): Promise<boolean> {
    const found = this.retrospectives.get(id);
    if (found?.analysisId !== null || found.failure !== null) {
      return Promise.resolve(false);
    }
    this.retrospectives.set(id, { ...found, ...analyses });
    return Promise.resolve(true);
  }

  fail(id: string, failure: string): Promise<boolean> {
    const found = this.retrospectives.get(id);
    if (found?.analysisId !== null || found.failure !== null) {
      return Promise.resolve(false);
    }
    this.retrospectives.set(id, { ...found, failure });
    return Promise.resolve(true);
  }

  queuedAutomatic(limit: number): Promise<Retrospective[]> {
    return Promise.resolve(
      this.where((r) => r.trigger === 'auto' && r.analysisId === null && r.failure === null).slice(
        0,
        limit,
      ),
    );
  }

  runningAutomatic(): Promise<Retrospective[]> {
    return Promise.resolve(
      this.where((r) => r.trigger === 'auto' && r.analysisId !== null && r.announcedAt === null),
    );
  }

  unstarted(olderThan: Date, limit: number): Promise<Retrospective[]> {
    return Promise.resolve(
      this.where(
        (r) =>
          r.trigger !== 'auto' &&
          r.analysisId === null &&
          r.failure === null &&
          r.createdAt.getTime() < olderThan.getTime(),
      ).slice(0, limit),
    );
  }

  unannounced(limit: number): Promise<Retrospective[]> {
    return Promise.resolve(
      this.where(
        (r) => (r.analysisId !== null || r.failure !== null) && r.announcedAt === null,
      ).slice(0, limit),
    );
  }

  announce(id: string, change: NewChange): Promise<boolean> {
    const found = this.retrospectives.get(id);
    if (found?.announcedAt !== null) return Promise.resolve(false);
    this.retrospectives.set(id, { ...found, announcedAt: this.now() });
    this.append(change);
    return Promise.resolve(true);
  }

  // ── follow-ups ──

  addFollowUp(followUp: NewFollowUp): Promise<FollowUp> {
    const seq =
      Math.max(
        0,
        ...this.followUpRows
          .filter((f) => f.retrospectiveId === followUp.retrospectiveId)
          .map((f) => f.seq),
      ) + 1;
    const added: FollowUp = {
      ...structuredClone(followUp),
      seq,
      announcedAt: null,
      createdAt: this.now(),
    };
    this.followUpRows.push(added);
    return Promise.resolve(structuredClone(added));
  }

  followUps(retrospectiveId: string): Promise<FollowUp[]> {
    return Promise.resolve(
      this.followUpRows
        .filter((f) => f.retrospectiveId === retrospectiveId)
        .toSorted((a, b) => a.seq - b.seq)
        .map((f) => structuredClone(f)),
    );
  }

  unannouncedFollowUps(limit: number): Promise<FollowUp[]> {
    return Promise.resolve(
      this.followUpRows
        .filter((f) => f.announcedAt === null)
        .slice(0, limit)
        .map((f) => structuredClone(f)),
    );
  }

  announceFollowUp(retrospectiveId: string, seq: number, change: NewChange): Promise<boolean> {
    const found = this.followUpRows.find(
      (f) => f.retrospectiveId === retrospectiveId && f.seq === seq,
    );
    if (found?.announcedAt !== null) return Promise.resolve(false);
    found.announcedAt = this.now();
    this.append(change);
    return Promise.resolve(true);
  }

  // ── proposals and decisions ──

  addProposal(proposal: NewProposal): Promise<Proposal> {
    const added: Proposal = { ...structuredClone(proposal), createdAt: this.now() };
    this.proposalRows.push(added);
    this.append({
      customerId: proposal.customerId,
      retrospectiveId: proposal.retrospectiveId,
      findingId: proposal.findingId,
      change: 'proposed',
    });
    return Promise.resolve(structuredClone(added));
  }

  proposalsOf(retrospectiveId: string): Promise<Proposal[]> {
    return Promise.resolve(
      this.proposalRows
        .filter((p) => p.retrospectiveId === retrospectiveId)
        .map((p) => structuredClone(p)),
    );
  }

  decide(decision: NewDecision): Promise<Decision | null> {
    // As `decisions_one_accept` and `decisions_one_fixed`: one accept and one `fixed` per finding.
    if (
      decision.decision !== 'not_now' &&
      this.decisionRows.some(
        (d) => d.findingId === decision.findingId && d.decision === decision.decision,
      )
    ) {
      return Promise.resolve(null);
    }
    const added: Decision = {
      ...structuredClone(decision),
      fixedIn: decision.fixedIn ?? null,
      filingError: null,
      createdAt: this.now(),
    };
    this.decisionRows.push(added);
    this.append({
      customerId: decision.customerId,
      retrospectiveId: decision.retrospectiveId,
      findingId: decision.findingId,
      change: 'decided',
    });
    return Promise.resolve(structuredClone(added));
  }

  decisionsOf(findingId: string): Promise<Decision[]> {
    return Promise.resolve(
      newestFirst(this.decisionRows.filter((d) => d.findingId === findingId)).map((d) =>
        structuredClone(d),
      ),
    );
  }

  setFilingError(decisionId: string, error: string): Promise<void> {
    const decision = this.decisionRows.find((d) => d.id === decisionId);
    if (decision !== undefined) decision.filingError = error;
    return Promise.resolve();
  }

  linkWorkItem(
    decisionId: string,
    workItem: { id: string; ref: string },
    filed: boolean,
  ): Promise<boolean> {
    if (this.links.some((l) => l.decisionId === decisionId)) return Promise.resolve(false);
    const decision = this.decisionRows.find((d) => d.id === decisionId);
    if (decision !== undefined) decision.filingError = null;
    this.links.push({
      decisionId,
      workItemId: workItem.id,
      workItemRef: workItem.ref,
      filed,
      createdAt: this.now(),
    });
    return Promise.resolve(true);
  }

  linkOf(decisionId: string): Promise<DecisionWorkItem | null> {
    const found = this.links.find((l) => l.decisionId === decisionId);
    return Promise.resolve(found === undefined ? null : structuredClone(found));
  }

  // ── the views ──

  findingRows(retrospectiveId: string): Promise<FindingRow[]> {
    const retrospective = this.retrospectives.get(retrospectiveId);
    if (retrospective?.analysisId == null) return Promise.resolve([]);
    const { analysisId } = retrospective;
    const rows = this.findings()
      .filter((f) => f.analysisId === analysisId)
      .toSorted((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
      .map((f) => this.rowOf(retrospective, f));
    return Promise.resolve(rows);
  }

  history(scope: FingerprintScope): Promise<FingerprintHistory | null> {
    return Promise.resolve(this.historyOf(scope));
  }

  findingsAcross(filter: FindingsAcrossFilter): Promise<AcrossFindingRow[]> {
    const rows = this.scoped()
      .map(({ finding, retrospective }) => ({
        ...this.rowOf(retrospective, finding),
        typeId: retrospective.typeId,
        changeRequestId: retrospective.changeRequestId,
        recordId: retrospective.recordId,
        customerId: retrospective.customerId,
        repositoryId: retrospective.repositoryId,
        // This store stamps milliseconds; Postgres microseconds.
        cursor: { createdUs: finding.createdAt.getTime() * 1000, findingId: finding.id },
      }))
      .filter((row) => {
        const at = row.createdAt.getTime();
        if (at < filter.since.getTime()) return false;
        if (filter.until !== undefined && at >= filter.until.getTime()) return false;
        if (filter.customerId !== undefined && row.customerId !== filter.customerId) return false;
        if (filter.target !== undefined && !targetMatches(row.target, filter.target)) return false;
        if (filter.severities !== undefined && !filter.severities.includes(row.severity))
          return false;
        if (
          filter.open &&
          (row.decision !== null || (row.scopeDecision !== null && row.scopeDecision !== 'fixed'))
        )
          return false;
        return filter.after === undefined || before(row.cursor, filter.after);
      })
      .toSorted((a, b) => newestCursorFirst(a.cursor, b.cursor));
    return Promise.resolve(rows.slice(0, filter.limit).map((row) => structuredClone(row)));
  }

  // ── the feed ──

  changes(input: {
    customerId: string;
    after: number;
    limit: number;
    settledBefore: Date;
  }): Promise<Change[]> {
    return Promise.resolve(
      this.changeRows
        .filter(
          (c) =>
            c.customerId === input.customerId &&
            c.seq > input.after &&
            c.createdAt.getTime() < input.settledBefore.getTime(),
        )
        .slice(0, input.limit)
        .map((c) => structuredClone(c)),
    );
  }

  // ── helpers ──

  private where(match: (r: Retrospective) => boolean): Retrospective[] {
    return [...this.retrospectives.values()]
      .filter((r) => match(r))
      .toSorted((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
      .map((r) => structuredClone(r));
  }

  private append(change: NewChange): void {
    this.changeRows.push({ ...change, seq: this.changeRows.length + 1, createdAt: this.now() });
  }

  // Every finding of every retrospective, with the scope its history is kept in.
  private scoped(): { finding: Finding; retrospective: Retrospective; scope: FingerprintScope }[] {
    const byAnalysis = new Map(
      [...this.retrospectives.values()].flatMap((r) =>
        r.analysisId === null ? [] : [[r.analysisId, r] as const],
      ),
    );
    return this.findings().flatMap((finding) => {
      const retrospective = byAnalysis.get(finding.analysisId);
      if (retrospective === undefined) return [];
      const scope = scopeOf(
        finding.target,
        retrospective.customerId,
        retrospective.repositoryId,
        finding.fingerprint,
      );
      return [{ finding, retrospective, scope }];
    });
  }

  private historyOf(scope: FingerprintScope): FingerprintHistory | null {
    const seen = this.scoped().filter((s) => sameScope(s.scope, scope));
    if (seen.length === 0) return null;
    const times = seen.map((s) => s.finding.createdAt.getTime());
    const decisions = newestFirst(this.decisionRows.filter((d) => sameScope(d, scope)));
    const [latest] = decisions;
    const fixed = decisions.find((d) => d.decision === 'fixed');
    const accepted = decisions
      .filter((d) => d.decision === 'accepted')
      .toReversed()
      .flatMap((d) => this.links.filter((l) => l.decisionId === d.id));
    return {
      ...scope,
      crCount: new Set(seen.map((s) => s.retrospective.changeRequestId)).size,
      firstSeen: new Date(Math.min(...times)),
      lastSeen: new Date(Math.max(...times)),
      latestDecision: latest?.decision ?? null,
      latestDecisionAt: latest?.createdAt ?? null,
      acceptedWorkItemId: accepted.at(0)?.workItemId ?? null,
      acceptedWorkItemRef: accepted.at(0)?.workItemRef ?? null,
      fixedIn: fixed?.fixedIn ?? null,
      fixedAt: fixed?.createdAt ?? null,
    };
  }

  private rowOf(retrospective: Retrospective, f: Finding): FindingRow {
    const scope = scopeOf(
      f.target,
      retrospective.customerId,
      retrospective.repositoryId,
      f.fingerprint,
    );
    const own = newestFirst(this.decisionRows.filter((d) => d.findingId === f.id));
    const [latest] = own;
    const accept = own.find((d) => d.decision === 'accepted');
    const link =
      accept === undefined ? undefined : this.links.find((l) => l.decisionId === accept.id);
    const history = this.historyOf(scope);
    return {
      findingId: f.id,
      retrospectiveId: retrospective.id,
      fingerprint: f.fingerprint,
      scope,
      category: f.category,
      target: f.target,
      severity: f.severity,
      step: f.step ?? null,
      key: f.key ?? null,
      title: f.title,
      suggestion: f.suggestion ?? null,
      evidence: structuredClone(f.evidence),
      decision: latest?.decision ?? null,
      decidedAt: latest?.createdAt ?? null,
      decidedBy: latest?.decidedBy ?? null,
      decisionNote: latest?.note ?? null,
      fixedIn: latest?.fixedIn ?? null,
      accepted: accept !== undefined,
      acceptedAt: accept?.createdAt ?? null,
      acceptedDecisionId: accept?.id ?? null,
      workItemId: link?.workItemId ?? null,
      workItemRef: link?.workItemRef ?? null,
      workItemFiled: link?.filed ?? null,
      filingError: accept?.filingError ?? null,
      proposals: this.proposalRows.filter((p) => p.findingId === f.id).length,
      seenInCrs: history?.crCount ?? 0,
      scopeDecision: history?.latestDecision ?? null,
      scopeDecisionAt: history?.latestDecisionAt ?? null,
      scopeWorkItemId: history?.acceptedWorkItemId ?? null,
      scopeWorkItemRef: history?.acceptedWorkItemRef ?? null,
      scopeFixedIn: history?.fixedIn ?? null,
      scopeFixedAt: history?.fixedAt ?? null,
      createdAt: f.createdAt,
    };
  }
}
