// The analysis and finding stores in memory, held to the same contract as the Prisma adapters
// (test/port-contracts/AnalysisStore.contract.ts): an ended analysis and every finding never change.

import type { Analysis, AnalysisEnd, NewAnalysis } from '../../domain/analysis.js';
import type { Finding } from '../../domain/finding.js';
import type { AnalysisFilter, AnalysisStore } from '../AnalysisStore.port.js';
import type { FindingStore, NewFinding } from '../FindingStore.port.js';

export class InMemoryAnalysisStore implements AnalysisStore, FindingStore {
  readonly analyses = new Map<string, Analysis>();
  readonly findings: Finding[] = [];

  constructor(private readonly now: () => Date = () => new Date()) {}

  create(analysis: NewAnalysis): Promise<Analysis> {
    const created: Analysis = {
      ...structuredClone(analysis),
      primer: analysis.primer ?? null,
      answerText: null,
      answer: null,
      evidence: null,
      error: null,
      model: null,
      harness: null,
      subscriptionLink: null,
      tokensInput: null,
      tokensOutput: null,
      costUsd: null,
      durationMs: null,
      authMode: null,
      tokensCachedInput: null,
      createdAt: this.now(),
      startedAt: analysis.state === 'running' ? this.now() : null,
      endedAt: null,
    };
    this.analyses.set(created.id, created);
    return Promise.resolve(structuredClone(created));
  }

  markRunning(analysisId: string): Promise<boolean> {
    const found = this.analyses.get(analysisId);
    if (found?.state !== 'queued') return Promise.resolve(false);
    this.analyses.set(analysisId, { ...found, state: 'running', startedAt: this.now() });
    return Promise.resolve(true);
  }

  end(analysisId: string, end: AnalysisEnd): Promise<boolean> {
    const found = this.analyses.get(analysisId);
    if (found === undefined || (found.state !== 'queued' && found.state !== 'running')) {
      return Promise.resolve(false);
    }
    const usage = end.usage ?? {};
    this.analyses.set(analysisId, {
      ...found,
      state: end.state,
      ...(end.state === 'answered'
        ? { answerText: end.answerText, answer: end.answer, evidence: end.evidence }
        : { error: end.error }),
      model: usage.model ?? found.model,
      harness: usage.harness ?? found.harness,
      subscriptionLink: usage.subscriptionLink ?? found.subscriptionLink,
      tokensInput: usage.tokensInput ?? found.tokensInput,
      tokensOutput: usage.tokensOutput ?? found.tokensOutput,
      costUsd: usage.costUsd ?? found.costUsd,
      durationMs: usage.durationMs ?? found.durationMs,
      authMode: usage.authMode ?? found.authMode,
      tokensCachedInput: usage.tokensCachedInput ?? found.tokensCachedInput,
      endedAt: this.now(),
    });
    return Promise.resolve(true);
  }

  get(analysisId: string): Promise<Analysis | null> {
    const found = this.analyses.get(analysisId);
    return Promise.resolve(found === undefined ? null : structuredClone(found));
  }

  list(filter: AnalysisFilter): Promise<Analysis[]> {
    const limit = Math.min(Math.max(filter.limit ?? 50, 1), 500);
    return Promise.resolve(
      [...this.analyses.values()]
        .filter(
          (a) =>
            (filter.changeRequestId === undefined ||
              a.changeRequestId === filter.changeRequestId) &&
            (filter.conversationId === undefined || a.conversationId === filter.conversationId) &&
            (filter.customerId === undefined || a.customerId === filter.customerId) &&
            (filter.states === undefined || filter.states.includes(a.state)) &&
            (filter.askedByActivityId === undefined ||
              (a.asker.kind === 'step' && a.asker.activityRecordId === filter.askedByActivityId)),
        )
        .toSorted((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
        .slice(0, limit)
        .map((a) => structuredClone(a)),
    );
  }

  add(findings: readonly NewFinding[]): Promise<void> {
    for (const finding of findings)
      this.findings.push({ ...structuredClone(finding), createdAt: this.now() });
    return Promise.resolve();
  }

  byId(findingId: string): Promise<Finding | null> {
    const found = this.findings.find((f) => f.id === findingId);
    return Promise.resolve(found === undefined ? null : structuredClone(found));
  }

  ofAnalysis(analysisId: string): Promise<Finding[]> {
    return Promise.resolve(
      this.findings.filter((f) => f.analysisId === analysisId).map((f) => structuredClone(f)),
    );
  }

  ofRecord(recordId: string): Promise<Finding[]> {
    return Promise.resolve(
      this.findings.filter((f) => f.recordId === recordId).map((f) => structuredClone(f)),
    );
  }

  byFingerprint(fingerprint: string, limit: number): Promise<Finding[]> {
    return Promise.resolve(
      this.findings
        .filter((f) => f.fingerprint === fingerprint)
        .toSorted((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
        .slice(0, limit)
        .map((f) => structuredClone(f)),
    );
  }
}
