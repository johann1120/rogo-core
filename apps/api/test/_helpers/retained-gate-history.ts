import type { CrState } from '@rogo/api-schemas';
import { parseStepPath } from '../../src/change-requests/core/deliverables/layout.js';
import type { ActivityRecordRow } from '../../src/change-requests/core/domain/activity-record.js';
import {
  registerActivityRecordRepository,
  resetActivityRecordRepository,
} from '../../src/change-requests/core/ports/ActivityRecordRepository.port.js';
import {
  registerCrEvidence,
  resetCrEvidence,
} from '../../src/change-requests/core/ports/CrEvidence.port.js';
import {
  registerCrStateReader,
  resetCrStateReader,
} from '../../src/change-requests/core/ports/CrStateReader.port.js';
import {
  type ProducedDocumentRevision,
  registerProducedDocumentRepository,
  resetProducedDocumentRepository,
} from '../../src/change-requests/core/ports/ProducedDocumentRepository.port.js';
import type { PathCommit } from '../../src/shared/core/ports/GitService.port.js';

// Equivalent durable fixtures for the historical byte-for-byte prompt baselines.
export class RetainedGateHistory {
  readonly files = new Map<string, string>();
  readonly rows = new Map<string, ActivityRecordRow>();
  readonly revisions: ProducedDocumentRevision[] = [];
  fail = false;
  reads = 0;
  bundled = false;
  readonly excluded = new Set<string>();
  private readonly bundles = new Map<string, string[]>();
  constructor(
    private readonly crId: string,
    private readonly phaseId: string,
  ) {
    registerCrStateReader({
      read: () => {
        this.reads += 1;
        if (this.fail) return Promise.reject(new Error('projection unavailable'));
        const steps = new Map<string, { recordIds: string[] }>();
        for (const record of this.rows.values()) {
          if (this.excluded.has(record.id)) continue;
          const physical = String(record.inputData?.['stepId']);
          const unscoped = physical.replace(/^phase-\d+--/, '');
          const suffix = `--${record.activityType}`;
          const logical = unscoped.endsWith(suffix) ? unscoped.slice(0, -suffix.length) : unscoped;
          const scope = record.phaseId === null ? 'cr' : `phase:${record.phaseId}`;
          const key = `${scope}/${logical}`;
          const step = steps.get(key) ?? { recordIds: [] };
          step.recordIds.push(record.id);
          steps.set(key, step);
        }
        if (this.bundled)
          for (const [key, step] of steps) {
            this.bundles.set(key, step.recordIds);
            Object.assign(step, {
              recordIds: [],
              recordBundleRef: { kind: 'record_bundle', id: key, field: 'bundle' },
            });
          }
        return Promise.resolve({
          state: {
            steps: Object.fromEntries(steps),
            gates: {},
            phases: [{ id: this.phaseId, number: 1 }],
          } as unknown as CrState,
          generation: 0,
          seq: 0,
          updatedAt: '',
        });
      },
      readMany: () => Promise.resolve([]),
    });
    registerCrEvidence({
      load: (_cr, id) => Promise.resolve({ bundle: { recordIds: this.bundles.get(id) } }),
      save: () => Promise.reject(new Error('read-only fixture')),
      findByKey: () => Promise.resolve(null),
    });
    registerActivityRecordRepository({
      listForChangeRequest: () => Promise.resolve([...this.rows.values()]),
      insertMany: () => Promise.resolve([]),
    });
    registerProducedDocumentRepository({
      revisionMetadata: () => Promise.resolve([]),
      byRecord: (_cr, id) =>
        Promise.resolve(this.revisions.filter((doc) => doc.activityRecordId === id)),
      save: () => Promise.reject(new Error('read-only fixture')),
      revision: () => Promise.reject(new Error('revision forbidden')),
      history: () => Promise.reject(new Error('history forbidden')),
      latest: () => Promise.reject(new Error('latest forbidden')),
      underPath: () => Promise.reject(new Error('underPath forbidden')),
      rebuildIndex: () => Promise.reject(new Error('read-only fixture')),
    });
  }
  put(file: string, content: string, commit?: PathCommit): void {
    this.files.set(file, content);
    const parsed = parseStepPath(file);
    if (parsed === null) return;
    const id = parsed.stepKey;
    const at = new Date((commit?.at ?? 0) * 1000);
    const activityType = parsed.stepId.split('--').at(-1) ?? '';
    if (commit !== undefined || !this.rows.has(id))
      this.rows.set(id, {
        id,
        changeRequestId: this.crId,
        phaseId: parsed.stepId.startsWith('phase-') ? this.phaseId : null,
        activityType,
        inputData: { stepId: parsed.stepId },
        outputData: null,
        agentId: null,
        status: 'success',
        attemptNumber: 1,
        maxAttempts: 1,
        errorMessage: null,
        correlationId: null,
        deliveredSha: commit?.sha ?? null,
        startedAt: at,
        completedAt: at,
        createdAt: at,
        updatedAt: at,
      });
    const prior = this.revisions.findIndex(
      (doc) => doc.path === file && doc.activityRecordId === id,
    );
    if (prior !== -1) this.revisions.splice(prior, 1);
    this.document(id, file, content);
  }
  commits(commits: ReadonlyMap<string, PathCommit>): void {
    for (const [file, content] of this.files) this.put(file, content, commits.get(file));
  }
  document(id: string, path: string, content: string): void {
    this.revisions.push({
      id: `${id}:${path}:${this.revisions.length}`,
      changeRequestId: this.crId,
      activityRecordId: id,
      path,
      content,
      contentHash: content,
      writeIntentId: null,
      sequence: this.revisions.length + 1,
      createdAt: new Date(0),
    });
  }
  documents(paths: readonly string[], changed: readonly string[]): void {
    const producers = [...this.rows.values()]
      .filter((r) =>
        ['solution_architect', 'detailed_design', 'release_planner'].includes(r.activityType),
      )
      .toSorted((a, b) => (a.completedAt?.getTime() ?? 0) - (b.completedAt?.getTime() ?? 0));
    for (const [index, record] of producers.entries())
      for (const file of paths)
        this.document(
          record.id,
          file,
          changed.includes(file) && index > 0
            ? 'revised durable content'
            : 'original durable content',
        );
  }
  reset(): void {
    resetCrEvidence();
    resetActivityRecordRepository();
    resetCrStateReader();
    resetProducedDocumentRepository();
  }
}
