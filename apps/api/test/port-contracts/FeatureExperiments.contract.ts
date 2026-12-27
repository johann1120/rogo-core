import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { DocumentSink } from '../../src/change-requests/core/ports/DocumentSink.port.js';
import type {
  FeatureExperiments,
  FeatureRepository,
} from '../../src/change-requests/core/ports/FeatureExperiments.port.js';

export interface FeatureExperimentsContractHarness {
  port: FeatureExperiments;
  // A repository this port can open a run on.
  repository(): FeatureRepository;
  sink(draft?: Record<string, unknown>): DocumentSink;
  // Gives the run a workspace, as its first trial does.
  occupy(runId: string): Promise<void>;
  // The runs that have a workspace.
  occupied(): Promise<string[]>;
  teardown?(): Promise<void>;
}

const fresh = () => `run-${randomUUID()}`;

const TRIED = {
  path: 'repository/src/a.test.ts',
  content: 'test\n',
  at: '2026-12-26T10:00:00.000Z',
  results: [{ check: 'unit-tests', state: 'passed', at: '2026-12-26T10:01:00.000Z' }],
};

export function describeFeatureExperimentsContract(
  name: string,
  setup: () => Promise<FeatureExperimentsContractHarness>,
): void {
  describe(`FeatureExperiments contract — ${name}`, () => {
    let h: FeatureExperimentsContractHarness;
    beforeAll(async () => {
      h = await setup();
    });
    afterAll(async () => {
      await h.teardown?.();
    });

    it('opens a run without making its workspace: that comes with the first trial', async () => {
      const runId = fresh();

      const facts = await h.port.open(runId, h.sink(), [h.repository()]);

      expect(facts).toBeTypeOf('object');
      expect(await h.occupied()).not.toContain(runId);
      h.port.stop(runId);
    });

    it('opens again a run that already tried something', async () => {
      const runId = fresh();
      const sink = h.sink({ experiments: [TRIED] });

      await h.port.open(runId, sink, [h.repository()]);
      await h.port.open(runId, sink, [h.repository()]);

      expect(h.port.triedIn(await sink.readDraft())).toEqual([TRIED]);
      h.port.stop(runId);
    });

    it('reads what a draft says was tried, and nothing from one that says none', () => {
      expect(h.port.triedIn({ experiments: [TRIED], other: 1 })).toEqual([TRIED]);
      expect(h.port.triedIn(null)).toEqual([]);
      expect(h.port.triedIn({})).toEqual([]);
      expect(h.port.triedIn({ experiments: 'none' })).toEqual([]);
      expect(h.port.triedIn({ experiments: [{ path: 'a' }] })).toEqual([]);
    });

    it('names one folder per run, the same every time', async () => {
      const runId = fresh();

      expect(await h.port.folderOf(runId)).toBe(await h.port.folderOf(runId));
      expect(await h.port.folderOf(runId)).not.toBe(await h.port.folderOf(fresh()));
      expect(await h.port.folderOf(runId)).toContain(runId);
    });

    it('a stop keeps the workspace: the run can go on', async () => {
      const runId = fresh();
      await h.occupy(runId);

      h.port.stop(runId);
      h.port.stop(fresh());

      expect(await h.occupied()).toContain(runId);
      await h.port.remove(runId);
    });

    it('removes a run’s workspace and no other, and again does nothing', async () => {
      const runId = fresh();
      const other = fresh();
      await h.occupy(runId);
      await h.occupy(other);

      await h.port.remove(runId);
      await h.port.remove(runId);
      await h.port.remove(fresh());

      expect(await h.occupied()).not.toContain(runId);
      expect(await h.occupied()).toContain(other);
      await h.port.remove(other);
    });

    it('sweeps the workspaces of runs no longer open, and says how many', async () => {
      const open = fresh();
      const gone = [fresh(), fresh()];
      for (const runId of [open, ...gone]) await h.occupy(runId);

      expect(await h.port.sweep([open, fresh()])).toBe(2);

      expect(await h.occupied()).toEqual([open]);
      expect(await h.port.sweep([open])).toBe(0);
      expect(await h.port.sweep([])).toBe(1);
      expect(await h.occupied()).toEqual([]);
    });
  });
}
