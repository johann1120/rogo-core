// The change request's evidence through the CR store (one-cr-store Phase 6.6): `ICrEvidence`, the
// port every reader and writer of evidence uses, kept as it was, over `ICrStore`'s
// `doc.evidence` — each entry its kind, key, generation and digest — and the content as a blob
// (`ICrStore.evidence`). A save is fenced at the generation it names: the store refuses it from
// any other, as `PrismaCrEvidence` refused it against the state projection's.
//
// An entry's id is its (change request, generation, key), digested — the same on every retry and
// for every adapter. Saving it again with the same content returns the first save; with other
// content (or another kind) it is refused.

import type { CrViewEvidence } from '@rogo/api-schemas';

import { canonicalJson, sha256 } from '../../../shared/core/domain/content-digest.js';
import { decideAndApply } from '../domain/cr-store/decide.js';
import type { CrEvidenceInput, ICrEvidence } from '../ports/CrEvidence.port.js';
import { CrProjectionConflictError } from '../ports/CrStateProjection.port.js';
import { CrGenerationMismatchError, type ICrStore } from '../ports/CrStore.port.js';

export function crEvidenceId(changeRequestId: string, generation: number, key: string): string {
  return sha256(JSON.stringify([changeRequestId, generation, key]));
}

// The evidence's content as its blob holds it: an object, its digest checked when the entry's
// digest is the content's own.
export function evidencePayloadOf(entry: CrViewEvidence, stored: unknown): Record<string, unknown> {
  if (stored === undefined || stored === null)
    throw new Error(`CR evidence ${entry.id} content is missing`);
  const payload =
    stored instanceof Uint8Array
      ? (JSON.parse(Buffer.from(stored).toString('utf8')) as unknown)
      : stored;
  if (payload === null || typeof payload !== 'object' || Array.isArray(payload))
    throw new Error(`CR evidence ${entry.id} payload is not an object`);
  if (entry.checked && sha256(canonicalJson(payload)) !== entry.digest)
    throw new Error(`CR evidence ${entry.id} digest does not match its content`);
  return payload as Record<string, unknown>;
}

export class CrStoreEvidence implements ICrEvidence {
  constructor(
    private readonly store: () => ICrStore,
    private readonly now: () => Date = () => new Date(),
  ) {}

  private async contentOf(crId: string, entry: CrViewEvidence): Promise<Record<string, unknown>> {
    const contents = await this.store().evidence.contents(crId, [entry.digest]);
    return evidencePayloadOf(entry, contents.get(entry.digest));
  }

  async findByKey(
    changeRequestId: string,
    generation: number,
    key: string,
  ): Promise<{ id: string; kind: string; payload: Record<string, unknown> } | null> {
    const read = await this.store().read(changeRequestId);
    const entry = read?.view.evidence?.find(
      (one) => one.generation === generation && one.key === key,
    );
    if (entry === undefined) return null;
    return {
      id: entry.id,
      kind: entry.kind,
      payload: await this.contentOf(changeRequestId, entry),
    };
  }

  async save(input: CrEvidenceInput): Promise<{ id: string; createdAt: string }> {
    const id = crEvidenceId(input.changeRequestId, input.generation, input.key);
    const digest = sha256(canonicalJson(input.payload));
    const entry: CrViewEvidence & { checked: true } = {
      id,
      generation: input.generation,
      key: input.key,
      kind: input.kind,
      digest,
      checked: true,
      createdAt: this.now().toISOString(),
    };
    let existing: CrViewEvidence | undefined;
    const store = this.store();
    let decided: Awaited<ReturnType<typeof decideAndApply>>;
    try {
      decided = await decideAndApply(
        store,
        input.changeRequestId,
        (read) => {
          // The fence first, as it always came first: evidence of another generation is refused
          // even where the document holds it.
          if (read.generation !== input.generation)
            throw new CrProjectionConflictError('evidence generation not authorized');
          existing = read.view.evidence?.find(
            (one) =>
              one.id === id || (one.generation === input.generation && one.key === input.key),
          );
          if (existing !== undefined) return null;
          return {
            change: { kind: 'evidenceSaved', evidence: entry },
            opId: `evidence:${id}`,
            generation: input.generation,
          };
        },
        (fence, change) =>
          store.evidence.save(
            input.changeRequestId,
            fence,
            change.kind === 'evidenceSaved' ? change.evidence : entry,
            input.payload,
          ),
      );
    } catch (error) {
      if (error instanceof CrGenerationMismatchError)
        throw new CrProjectionConflictError('evidence generation not authorized');
      throw error;
    }
    if (decided === null) throw new CrProjectionConflictError('evidence generation not authorized');
    if (existing === undefined) return { id, createdAt: entry.createdAt };
    const found = existing;
    const sameContent = found.checked
      ? found.digest === digest
      : sha256(canonicalJson(await this.contentOf(input.changeRequestId, found))) === digest;
    if (found.kind !== input.kind || !sameContent)
      throw new CrProjectionConflictError('evidence key already contains different content');
    return { id: found.id, createdAt: found.createdAt };
  }

  async load(changeRequestId: string, id: string): Promise<Record<string, unknown>> {
    const read = await this.store().read(changeRequestId);
    const entry = read?.view.evidence?.find((one) => one.id === id);
    if (entry === undefined) throw new Error(`CR evidence ${id} not found for ${changeRequestId}`);
    return await this.contentOf(changeRequestId, entry);
  }
}
