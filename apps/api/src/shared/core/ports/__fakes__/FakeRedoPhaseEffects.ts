// In-memory `IRedoPhaseEffectsWriter` (one-cr-store 6.2): as `PrismaRedoPhaseEffects`, the redo
// read from the change request's CR store document (`doc.redos`, 6.3) and checked against the state
// (`redoPhaseEffectsPending`), the phases changed through the store's rules, the redo stamped.

import type { CrView } from '@rogo/api-schemas';

import { redoRequestOf } from '../../../../change-requests/core/cr-store-facts/redos.js';
import type { CrChange } from '../../../../change-requests/core/domain/cr-store/changes.js';
import type { IRedoPhaseEffectsWriter } from '../../../../change-requests/core/pipeline/cr-store-phases.js';
import { redoPhaseEffectsPending } from '../../../../change-requests/core/pipeline/redo/phase-effects.js';
import type { RedoPhaseEffects } from '../../../../change-requests/core/ports/PhaseService.port.js';
import type { RedoRequest } from '../../../../change-requests/core/ports/RedoRequests.port.js';
import { validatedCrProjection } from '../../../../change-requests/core/state/validated-projection.js';

import { applyFakeCrChange } from './FakeCrStore.js';
import type { InMemoryStore } from './store.js';

export class FakeRedoPhaseEffects implements IRedoPhaseEffectsWriter {
  constructor(private readonly store: InMemoryStore) {}

  apply(
    crId: string,
    effects: RedoPhaseEffects,
    decide: (view: CrView) => CrChange,
  ): Promise<RedoRequest> {
    try {
      return Promise.resolve(this.applied(crId, effects, decide));
    } catch (error) {
      return Promise.reject(error instanceof Error ? error : new Error(String(error)));
    }
  }

  private applied(
    crId: string,
    effects: RedoPhaseEffects,
    decide: (view: CrView) => CrChange,
  ): RedoRequest {
    const redo = this.store.crDocuments
      .get(crId)
      ?.view.redos?.find((one) => one.id === effects.owner.requestId);
    const request = redo === undefined ? null : redoRequestOf(crId, redo);
    const projection = this.store.crProjections.get(crId);
    const state = projection === undefined ? null : validatedCrProjection(crId, projection);
    if (!redoPhaseEffectsPending(crId, request, state, effects)) {
      if (request === null) throw new Error('validated redo missing');
      return request;
    }
    if (request === null) throw new Error('validated redo missing');
    const row = this.store.crDocuments.get(crId);
    // Decided even with no document, so a phase it does not hold is refused as Postgres refuses it.
    const change = decide(row?.view ?? {});
    if (row !== undefined) {
      applyFakeCrChange(
        this.store,
        crId,
        {
          generation: row.generation,
          version: row.version,
          opId: `phases:redone:${effects.owner.requestId}`,
        },
        change,
      );
    }
    return this.stamped(crId, request.id, new Date());
  }

  // The redo's `phasesSupersededAt`, as `stampRedoIn` stamps it.
  private stamped(crId: string, redoId: string, at: Date): RedoRequest {
    const row = this.store.crDocuments.get(crId);
    if (row === undefined) throw new Error('validated redo missing');
    const applied = applyFakeCrChange(
      this.store,
      crId,
      {
        generation: row.generation,
        version: row.version,
        opId: `redo:${redoId}:phases-superseded:${at.toISOString()}`,
      },
      { kind: 'redoStamped', redoId, stamp: { phasesSupersededAt: at.toISOString() } },
    );
    const stamped = applied.view.redos?.find((one) => one.id === redoId);
    if (stamped === undefined) throw new Error('validated redo missing');
    return redoRequestOf(crId, stamped);
  }
}
