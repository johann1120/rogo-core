import type { ICodeMapRevisionReader } from '../ports/CodeMapRevisionReader.port.js';

// Snapshot lookup/publication owns freshness. Git and canonical document loading stay adapters.

import { canonicalJson } from '../../../shared/core/domain/content-digest.js';
import type { DispatchChangeRequest } from '../facts/facts.js';
import type { IOverlapEvidence, OverlapEvidenceOptions } from '../ports/OverlapEvidence.port.js';
import type { IOverlapSnapshotStore } from '../ports/OverlapSnapshotStore.port.js';
import type { IOverlapSourceReader } from '../ports/OverlapSources.port.js';
import type { OverlapDetails } from './evidence.js';
import { type OverlapSnapshot, snapshotOf } from './snapshot.js';

export class OverlapEvidenceService implements IOverlapEvidence {
  constructor(
    private readonly snapshots: IOverlapSnapshotStore,
    private readonly sources: IOverlapSourceReader,
    private readonly loader: IOverlapEvidence,
    private readonly freshnessMs?: number,
    private readonly mapRevisions?: ICodeMapRevisionReader,
  ) {}

  async of(
    cr: DispatchChangeRequest,
    now: Date,
    options: OverlapEvidenceOptions = {},
  ): Promise<OverlapDetails | null> {
    options.signal?.throwIfAborted();
    const prepared = await this.prepare(cr, now);
    if (prepared === null) return null;
    cr = prepared;
    const manifest = snapshotOf(cr, now, this.freshnessMs);
    if (manifest === null) return null;
    const identity = { ...manifest.identity, snapshotId: manifest.id };
    if (cr.overlapIdentity?.snapshotId !== manifest.id) return null;
    if (!(await this.mapMatches(manifest))) return null;
    const captured = await this.sources.capture(cr.ref.id);
    if (captured === null || canonicalJson(captured.identity) !== canonicalJson(manifest.identity))
      return null;
    const retained = await this.snapshots.get(manifest.id);
    const snapshot: OverlapSnapshot = retained ?? manifest;
    const detail = await this.loader.of(
      { ...cr, overlapIdentity: identity, overlapSources: snapshot.sources },
      new Date(snapshot.churn.asOf),
      options,
    );
    if (detail === null) return null;
    options.signal?.throwIfAborted();
    const published = await this.publish(cr.ref.id, captured.identity, snapshot);
    return published ? { ...detail, ...identity } : null;
  }

  private async prepare(
    cr: DispatchChangeRequest,
    now: Date,
  ): Promise<DispatchChangeRequest | null> {
    if (cr.overlapSources == null) {
      await this.sources.prepare(cr.ref.id);
      const refreshed = await this.sources.capture(cr.ref.id);
      if (refreshed === null) return null;
      cr = { ...cr, overlapIdentity: refreshed.identity, overlapSources: refreshed.sources };
      const refreshedManifest = snapshotOf(cr, now, this.freshnessMs);
      if (refreshedManifest === null) return null;
      cr = { ...cr, overlapIdentity: { ...refreshed.identity, snapshotId: refreshedManifest.id } };
    }
    return cr;
  }

  private async mapMatches(snapshot: OverlapSnapshot, transaction?: unknown): Promise<boolean> {
    if (this.mapRevisions === undefined) return true;
    const current = await this.mapRevisions.current(snapshot.repositoryId, transaction);
    return current?.version === snapshot.codeMapVersion;
  }

  private async publish(
    crId: string,
    identity: import('../ports/OverlapSources.port.js').OverlapSourceCapture['identity'],
    snapshot: OverlapSnapshot,
  ): Promise<boolean> {
    try {
      return await this.sources.publishIfCurrent(crId, identity, async (transaction) => {
        if (!(await this.mapMatches(snapshot, transaction))) throw new StaleSnapshotMapError();
        await this.snapshots.save(snapshot, transaction);
      });
    } catch (error) {
      if (error instanceof StaleSnapshotMapError) return false;
      throw error;
    }
  }
}

class StaleSnapshotMapError extends Error {
  constructor() {
    super('Overlap code-map revision changed during construction');
  }
}
