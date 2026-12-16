// The decision record in memory: rows unique by (purpose, subject), labels unique by (decision,
// question, source). `beforeClaim` / `beforeComplete` let a spec make the log slow, hang or fail.

import type { DecisionSubject } from '../../types.js';
import type {
  ClaimResult,
  DecisionClaim,
  DecisionCompletion,
  DecisionLabel,
  DecisionReportRow,
  DecisionRow,
  IDecisionLog,
} from '../DecisionLog.port.js';

function subjectKey(purpose: string, subject: DecisionSubject): string {
  return `${purpose}\u0000${subject.kind}\u0000${subject.key}`;
}

function labelKey(label: Pick<DecisionLabel, 'decisionId' | 'questionId' | 'source'>): string {
  return `${label.decisionId}\u0000${label.questionId}\u0000${label.source}`;
}

export class FakeDecisionLog implements IDecisionLog {
  readonly rows = new Map<string, DecisionRow>();
  readonly labels = new Map<string, DecisionLabel>();
  beforeClaim: (() => Promise<void>) | null = null;
  beforeComplete: (() => Promise<void>) | null = null;

  async claim(claim: DecisionClaim): Promise<ClaimResult> {
    await this.beforeClaim?.();
    const existing = this.findBySubject(claim.purpose, claim.subject);
    if (existing !== null) return { claimed: false, row: existing };
    const row: DecisionRow = {
      ...claim,
      outcome: 'pending',
      model: null,
      provider: null,
      modelEntryId: null,
      modelVersion: null,
      attempts: [],
      answers: null,
      tokensInput: 0,
      durationMs: null,
      costUsd: null,
      completedAt: null,
    };
    this.rows.set(claim.id, row);
    return { claimed: true, row };
  }

  async complete(id: string, completion: DecisionCompletion): Promise<void> {
    await this.beforeComplete?.();
    const row = this.rows.get(id);
    if (row === undefined) throw new Error(`FakeDecisionLog: no row ${id}`);
    this.rows.set(id, { ...row, ...completion });
  }

  async label(label: DecisionLabel): Promise<{ written: boolean }> {
    if (!this.rows.has(label.decisionId)) {
      throw new Error(`FakeDecisionLog: no row ${label.decisionId}`);
    }
    const key = labelKey(label);
    if (this.labels.get(key)?.source === 'person') return { written: false };
    this.labels.set(key, label);
    return { written: true };
  }

  get(id: string): Promise<DecisionRow | null> {
    return Promise.resolve(this.rows.get(id) ?? null);
  }

  bySubject(purpose: string, subject: DecisionSubject): Promise<DecisionRow | null> {
    return Promise.resolve(this.findBySubject(purpose, subject));
  }

  unlabelled(
    purpose: string,
    options: { limit: number; exceptSubjectKinds?: readonly string[] },
  ): Promise<DecisionRow[]> {
    const labelled = new Set(
      [...this.labels.values()].filter((l) => l.source === 'person').map((l) => l.decisionId),
    );
    const except = new Set(options.exceptSubjectKinds);
    return Promise.resolve(
      [...this.rows.values()]
        .filter((r) => r.purpose === purpose && r.outcome === 'ok' && !labelled.has(r.id))
        .filter((r) => !except.has(r.subject.kind))
        .toSorted((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
        .slice(0, options.limit),
    );
  }

  forReport(purpose: string, options: { since?: Date }): Promise<DecisionReportRow[]> {
    const since = options.since?.getTime() ?? Number.NEGATIVE_INFINITY;
    const labels = [...this.labels.values()];
    return Promise.resolve(
      [...this.rows.values()]
        .filter((r) => r.purpose === purpose && r.createdAt.getTime() >= since)
        .toSorted((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
        .map((row) => ({ row, labels: labels.filter((l) => l.decisionId === row.id) })),
    );
  }

  private findBySubject(purpose: string, subject: DecisionSubject): DecisionRow | null {
    const key = subjectKey(purpose, subject);
    for (const row of this.rows.values()) {
      if (subjectKey(row.purpose, row.subject) === key) return row;
    }
    return null;
  }
}
