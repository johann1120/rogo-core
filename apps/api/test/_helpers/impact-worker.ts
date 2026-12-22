// A real durable impact worker over the in-memory ports, attached explicitly to a Dispatcher
// rig. Request evaluations only enqueue; tests choose when a worker pass runs and settles.
import { expect } from 'vitest';
import { NO_DESIGN } from '../../src/change-requests/core/pipeline/in-flight/areas.js';
import { overlapIdentityOf } from '../../src/change-requests/core/pipeline/in-flight/overlap-identity.js';
import { selectOverlapSources } from '../../src/change-requests/core/pipeline/in-flight/overlap-sources.js';
import type { ProjectedProducerDelivery } from '../../src/change-requests/core/pipeline/in-flight/projected-designs.js';
import { FakeSelectedEvidenceDocuments } from '../../src/change-requests/core/ports/__fakes__/FakeSelectedEvidenceDocuments.js';
import type { ProducedDocument } from '../../src/change-requests/core/ports/ProducedDocumentRepository.port.js';
import type { JudgeInput } from '../../src/dispatch/core/design-currency/judge.js';
import { ImpactEvidenceService } from '../../src/dispatch/core/impact-jobs/ImpactEvidenceService.js';
import {
  type ImpactAvailability,
  ImpactJobService,
} from '../../src/dispatch/core/impact-jobs/ImpactJobService.js';
import { FakeImpactJobs } from '../../src/dispatch/core/ports/__fakes__/FakeImpactJobs.js';
import { FakeOverlapSourceReader } from '../../src/dispatch/core/ports/__fakes__/FakeOverlapSourceReader.js';
import { askHasModel } from '../../src/models/core/ask/ask.js';
import { sha256 } from '../../src/shared/core/domain/content-digest.js';
import { CUSTOMER, type Rig } from './dispatch.js';
import { EVERYONE } from './tool-call.js';

async function flush() {
  for (let turn = 0; turn < 100; turn += 1) await Promise.resolve();
}

export function attachImpactWorker(
  rig: Rig,
  options: {
    availability?: () => Promise<ImpactAvailability>;
    shadow?: (input: JudgeInput) => void;
  } = {},
) {
  const jobs = new FakeImpactJobs(rig.store, rig.deps.now);
  const selected = new FakeSelectedEvidenceDocuments();
  const sources = new FakeOverlapSourceReader();
  const documents = new Map<string, readonly ProducedDocument[]>();
  const original = rig.deps.work.of.bind(rig.deps.work);
  rig.deps.work.of = async (customerId, input) => {
    const work = await original(customerId, input);
    const items = [];
    for (const item of work.view.items) {
      if (item.type !== 'change_request') {
        items.push(item);
        continue;
      }
      const brief = rig.gateway.briefTexts.get(item.id) ?? '';
      selected.briefs.set(item.id, brief);
      const revisions = (documents.get(item.id) ?? []).map((document, index) => ({
        ...document,
        id: sha256(`${item.id}:${document.path}:${document.content}`),
        contentHash: sha256(document.content),
        sourceContentHash: sha256(document.content),
        writeIntentId: null,
        sequence: index + 1,
        activityRecordId: document.activityRecordId ?? `selected-${String(index)}`,
      }));
      const deliveries: ProjectedProducerDelivery[] = revisions.map((revision) => ({
        recordId: revision.activityRecordId,
        activityType: 'solution_architect',
        output: { payload: {}, delivered: { documents: [revision.path] } },
      }));
      for (const revision of revisions) selected.revisions.set(revision.id, revision);
      for (const delivery of deliveries)
        selected.deliveries.set(`${item.id}:${delivery.recordId}`, delivery.output);
      const selection = selectOverlapSources({ brief, revisions, deliveries, intakeRecordIds: [] });
      if (selection === null) throw new Error('Invalid selected impact fixture');
      const identity = overlapIdentityOf(item.id, NO_DESIGN, [], item.basis.baseSha ?? null, {
        generation: 0,
        sources: selection,
      });
      await sources.set(item.id, { identity, sources: selection }, brief);
      items.push({
        ...item,
        overlapIdentity: identity,
        overlapSources: {
          ...selection,
          accepted: [...selection.accepted],
          documents: [...selection.documents],
        },
      });
    }
    return { ...work, view: { ...work.view, items } };
  };
  const evidence = new ImpactEvidenceService(selected, rig.gateway);
  const worker = new ImpactJobService({
    jobs,
    evidence,
    facts: async (customerId) => {
      const read = await rig.service.factsOf(customerId, EVERYONE);
      return read.facts;
    },
    availability:
      options.availability ??
      (async () =>
        (await askHasModel('change_impact')) ? { kind: 'ready' } : { kind: 'no_model' }),
    publishIfCurrent: async (input, publish) => {
      let written = false;
      const current = await sources.publishIfCurrent(
        input.changeRequestId,
        input.sourceIdentity,
        async (tx) => {
          written = await publish(tx);
        },
      );
      return current && written;
    },
    signal: rig.signal,
    owner: 'test-impact-worker',
    now: rig.deps.now,
    settings: {
      concurrency: 2,
      perCustomer: 1,
      maxPerPass: 16,
      runtimeMs: 1000,
      leaseMs: 3000,
      maxPerDay: rig.deps.settings.judgeMaxPerDay,
      maxAttempts: 2,
      retryMs: rig.deps.settings.judgeRetryMs,
      pollMs: 1,
    },
    ...(options.shadow === undefined ? {} : { shadow: options.shadow }),
    warn: () => {
      /* Assertions read the durable outcomes. */
    },
  });
  rig.deps.impactJobs = jobs;
  rig.deps.impactScoring = worker;
  return {
    worker,
    jobs,
    selected,
    setDocuments(crId: string, values: readonly ProducedDocument[]) {
      documents.set(crId, values);
    },
    async run(customerId = CUSTOMER) {
      for (let pass = 0; pass < 32; pass += 1) {
        await flush();
        if ((await worker.pass()) === 0) return;
        for (let turn = 0; turn < 100; turn += 1) {
          await flush();
          if (!(await jobs.forCustomer(customerId)).some((job) => job.state === 'running')) break;
        }
        expect((await jobs.forCustomer(customerId)).some((job) => job.state === 'running')).toBe(
          false,
        );
        await flush();
      }
      throw new Error('Impact fixture did not quiesce');
    },
    stop: () => worker.drain(),
  };
}
export type ImpactWorkerFixture = ReturnType<typeof attachImpactWorker>;
