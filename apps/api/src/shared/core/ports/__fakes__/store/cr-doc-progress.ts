// The in-memory store's `crProjections`, read and written through the CR store documents
// (`crDocuments`), where the workflow's progress lives since `cr_state` folded into `cr.doc`
// (one-cr-store 8.6, `doc.progress`). Every fake that reads a change request's state, and every
// spec that seeds one, keeps the map it always used; the document is the only place the progress
// is kept. Writing through it is a fixture's write — the progress put in its change request's
// document as it stands, past the rules (no version, no event), as `DocPhaseMap` puts a phase —
// never a production write path: those go through `ICrProgressProjection` (`CrStoreStateProjection`).
//
// A read hands the document's own state object back, so a fixture that edits a field of a state it
// read edits the stored one, as it did on the map.

import type { CrView } from '@rogo/api-schemas';

import type { CrProgressProjection } from '../../../../../change-requests/core/ports/CrStateReader.port.js';
import { statusOf } from '../../../../../change-requests/core/state/status.js';

// A change request's CR store row as the in-memory store keeps it (`FakeCrDocumentRow`).
interface DocRow {
  crId: string;
  view: CrView;
  generation: number;
  version: number;
  status: string;
  waitingOn: string | null;
  customerId: string | null;
  updatedAt: Date;
}
type Docs = Map<string, DocRow>;

function projectionOf(doc: DocRow): CrProgressProjection | undefined {
  const progress = doc.view.progress;
  if (progress === undefined) return undefined;
  return {
    state: progress.state,
    generation: progress.state.generation,
    seq: progress.state.seq,
    updatedAt: progress.updatedAt,
  };
}

const RECORD_FIELDS = ['recordIds', 'recordBundleRef', 'accumulatedRecordIds', 'reviseRecordIds'];

function withoutRecordIds(state: CrProgressProjection['state']): CrProgressProjection['state'] {
  const owners: object[] = [
    ...Object.values(state.steps),
    ...Object.values(state.gates),
    ...(state.park === null ? [] : [state.park]),
  ];
  for (const owner of owners)
    for (const field of RECORD_FIELDS) Reflect.deleteProperty(owner, field);
  return state;
}

export class DocProgressMap extends Map<string, CrProgressProjection> {
  constructor(private readonly docs: Docs) {
    super();
  }

  override get size(): number {
    return [...this.keys()].length;
  }

  override get(crId: string): CrProgressProjection | undefined {
    const doc = this.docs.get(crId);
    return doc === undefined ? undefined : projectionOf(doc);
  }

  override has(crId: string): boolean {
    return this.docs.get(crId)?.view.progress !== undefined;
  }

  // The progress in its change request's document, made for a change request that has none (at
  // the progress's generation, its status the progress's); a document behind the progress's
  // generation moves to it, as the recovery that wrote it would have moved it.
  // A snapshot put here is kept as its progress: the record ids are never stored (8.4) — taken off
  // the object itself, which the document then holds, as it held every state put here.
  override set(crId: string, projection: CrProgressProjection): this {
    const updatedAt = new Date(projection.updatedAt).toISOString();
    const state = withoutRecordIds(projection.state);
    const doc = this.docs.get(crId);
    if (doc === undefined) {
      this.docs.set(crId, {
        crId,
        view: { progress: { state, updatedAt } },
        generation: state.generation,
        version: 0,
        status: statusOf(state),
        waitingOn: state.park?.kind ?? null,
        customerId: null,
        updatedAt: new Date(),
      });
      return this;
    }
    doc.view = { ...doc.view, progress: { state, updatedAt } };
    if (doc.generation < state.generation) doc.generation = state.generation;
    return this;
  }

  override delete(crId: string): boolean {
    const doc = this.docs.get(crId);
    if (doc?.view.progress === undefined) return false;
    const rest = { ...doc.view };
    Reflect.deleteProperty(rest, 'progress');
    doc.view = rest;
    return true;
  }

  override clear(): void {
    for (const crId of this.keys()) this.delete(crId);
  }

  override *entries(): MapIterator<[string, CrProgressProjection]> {
    for (const doc of this.docs.values()) {
      const projection = projectionOf(doc);
      if (projection !== undefined) yield [doc.crId, projection];
    }
  }

  override *keys(): MapIterator<string> {
    for (const [key] of this.entries()) yield key;
  }

  override *values(): MapIterator<CrProgressProjection> {
    for (const [, value] of this.entries()) yield value;
  }

  override [Symbol.iterator](): MapIterator<[string, CrProgressProjection]> {
    return this.entries();
  }

  override forEach(
    callback: (
      value: CrProgressProjection,
      key: string,
      map: Map<string, CrProgressProjection>,
    ) => void,
    thisArg?: unknown,
  ): void {
    for (const [key, value] of this.entries()) callback.call(thisArg, value, key, this);
  }
}
