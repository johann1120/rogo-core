// The in-memory store's `implementationPhases` and `supersededPhases`, read and written through
// the CR store documents (`crDocuments`), where the phases live since they folded into `cr.doc`
// (one-cr-store 6.2). Every fake that reads a phase, and every spec that seeds one, keeps the map
// and set it always used; the document is the only place the phase is kept. Writing through them
// is a fixture's write — the phase put in its change request's document as it stands, past the
// rules (as `TestPersonAsks.seed` puts an ask) — never a production write path: those go through
// `IPhaseService` (`CrStorePhases`).

import type { CrView, CrViewPhase } from '@rogo/api-schemas';

import type { PhaseRow, PhaseStatus } from '../../../../../change-requests/core/domain/workflow.js';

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

function rowOf(crId: string, phase: CrViewPhase): PhaseRow {
  return {
    id: phase.id,
    changeRequestId: crId,
    phaseNumber: phase.phaseNumber,
    phaseName: phase.phaseName,
    description: phase.description,
    status: phase.status as PhaseStatus,
    commitSha: phase.commitSha,
  };
}

function* phasesOf(docs: Docs): Generator<{ doc: DocRow; phase: CrViewPhase }> {
  for (const doc of docs.values()) for (const phase of doc.view.phases ?? []) yield { doc, phase };
}

function find(docs: Docs, id: string): { doc: DocRow; phase: CrViewPhase } | undefined {
  for (const at of phasesOf(docs)) if (at.phase.id === id) return at;
  return undefined;
}

function editPhases(doc: DocRow, edit: (phases: CrViewPhase[]) => CrViewPhase[]): void {
  doc.view = { ...doc.view, phases: edit([...(doc.view.phases ?? [])]) };
}

// The document a fixture's phase goes in, made empty for a change request that has none.
function docFor(docs: Docs, crId: string): DocRow {
  let doc = docs.get(crId);
  if (doc === undefined) {
    doc = {
      crId,
      view: {},
      generation: 0,
      version: 0,
      status: 'draft',
      waitingOn: null,
      customerId: null,
      updatedAt: new Date(),
    };
    docs.set(crId, doc);
  }
  return doc;
}

export class DocPhaseMap extends Map<string, PhaseRow> {
  constructor(private readonly docs: Docs) {
    super();
  }

  override get size(): number {
    return [...phasesOf(this.docs)].length;
  }

  override get(id: string): PhaseRow | undefined {
    const at = find(this.docs, id);
    return at === undefined ? undefined : rowOf(at.doc.crId, at.phase);
  }

  override has(id: string): boolean {
    return find(this.docs, id) !== undefined;
  }

  // The phase as `row` says, in its change request's document: one already there keeps its
  // generation, run and stamps; a new one takes the next generation of its number.
  override set(id: string, row: PhaseRow): this {
    const prior = find(this.docs, id);
    if (prior !== undefined && prior.doc.crId !== row.changeRequestId) {
      editPhases(prior.doc, (phases) => phases.filter((phase) => phase.id !== id));
    }
    const doc = docFor(this.docs, row.changeRequestId);
    const at = new Date().toISOString();
    editPhases(doc, (phases) => {
      const kept = phases.find((phase) => phase.id === id);
      const generation =
        phases
          .filter((phase) => phase.phaseNumber === row.phaseNumber && phase.id !== id)
          .reduce((max, phase) => Math.max(max, phase.generation), 0) + 1;
      const phase: CrViewPhase = {
        id,
        phaseNumber: row.phaseNumber,
        phaseName: row.phaseName,
        description: row.description ?? null,
        status: row.status,
        commitSha: row.commitSha ?? null,
        commitMessage: kept?.commitMessage ?? null,
        startedAt: kept?.startedAt ?? null,
        completedAt: kept?.completedAt ?? null,
        generation: kept?.generation ?? generation,
        supersededAt: kept?.supersededAt ?? null,
        runId: kept?.runId ?? null,
        createdAt: kept?.createdAt ?? at,
        updatedAt: at,
        changes: kept?.changes ?? null,
      };
      if (kept === undefined) return [...phases, phase];
      return phases.map((one) => (one.id === id ? phase : one));
    });
    return this;
  }

  override delete(id: string): boolean {
    const at = find(this.docs, id);
    if (at === undefined) return false;
    editPhases(at.doc, (phases) => phases.filter((phase) => phase.id !== id));
    return true;
  }

  override clear(): void {
    for (const doc of this.docs.values()) {
      if (doc.view.phases !== undefined) editPhases(doc, () => []);
    }
  }

  override *entries(): MapIterator<[string, PhaseRow]> {
    for (const { doc, phase } of phasesOf(this.docs)) yield [phase.id, rowOf(doc.crId, phase)];
  }

  override *keys(): MapIterator<string> {
    for (const { phase } of phasesOf(this.docs)) yield phase.id;
  }

  override *values(): MapIterator<PhaseRow> {
    for (const { doc, phase } of phasesOf(this.docs)) yield rowOf(doc.crId, phase);
  }

  override [Symbol.iterator](): MapIterator<[string, PhaseRow]> {
    return this.entries();
  }

  override forEach(
    callback: (value: PhaseRow, key: string, map: Map<string, PhaseRow>) => void,
    thisArg?: unknown,
  ): void {
    for (const [key, value] of this.entries()) callback.call(thisArg, value, key, this);
  }
}

// The phases archived (`supersededAt` set), by id.
export class DocSupersededPhases extends Set<string> {
  constructor(private readonly docs: Docs) {
    super();
  }

  private stamp(id: string, at: string | null): boolean {
    const found = find(this.docs, id);
    if (found === undefined) return false;
    editPhases(found.doc, (phases) =>
      phases.map((phase) => (phase.id === id ? { ...phase, supersededAt: at } : phase)),
    );
    return true;
  }

  override get size(): number {
    return [...this.values()].length;
  }

  override has(id: string): boolean {
    return (find(this.docs, id)?.phase.supersededAt ?? null) !== null;
  }

  // A phase already archived keeps its stamp.
  override add(id: string): this {
    if (!this.has(id)) this.stamp(id, new Date().toISOString());
    return this;
  }

  override delete(id: string): boolean {
    const was = this.has(id);
    if (was) this.stamp(id, null);
    return was;
  }

  override clear(): void {
    const archived = [...this.values()];
    for (const id of archived) this.stamp(id, null);
  }

  override *values(): SetIterator<string> {
    for (const { phase } of phasesOf(this.docs)) if (phase.supersededAt !== null) yield phase.id;
  }

  override keys(): SetIterator<string> {
    return this.values();
  }

  override *entries(): SetIterator<[string, string]> {
    for (const id of this.values()) yield [id, id];
  }

  override [Symbol.iterator](): SetIterator<string> {
    return this.values();
  }

  override forEach(
    callback: (value: string, key: string, set: Set<string>) => void,
    thisArg?: unknown,
  ): void {
    for (const id of this.values()) callback.call(thisArg, id, id, this);
  }
}
