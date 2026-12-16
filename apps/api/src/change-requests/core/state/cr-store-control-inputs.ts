// The change request's control inputs through the CR store (one-cr-store Phase 6.5):
// `ICrControlInputs`, the port every reader and writer of a control input uses, kept as it was,
// over `ICrStore`'s `doc.inputs`. Each write reads the document, decides on it — what the table
// made with an upsert on its source or an `UPDATE … WHERE` on its disposition — and applies the one
// change for it; a write that lost a race decides again.
//
// One input per source in a document (its dedup key, `inputCreated`'s rule): creating it again
// with the same envelope and data returns it, with anything else is refused. The cross-CR sweep
// (`pending`) reads the store's index column of open inputs (`index.pendingInputs`).

import { type CrEvidenceRef, type CrViewInput, crStateInputSchema } from '@rogo/api-schemas';

import { inputIsFinal } from '../domain/cr-store/apply.js';
import type { CrChange } from '../domain/cr-store/changes.js';
import { decideAndApply } from '../domain/cr-store/decide.js';
import type {
  CrControlInputRow,
  CrInputReceipt,
  ICrControlInputs,
} from '../ports/CrControlInputs.port.js';
import type { CrRead, ICrStore } from '../ports/CrStore.port.js';
import { canonicalJson } from './projection.js';

const IDENTITY_TAKEN = 'CR input identity already belongs to another request';

// An input of a document as the port's row.
export function controlInputRowOf(crId: string, input: CrViewInput): CrControlInputRow {
  return {
    createdAt: input.createdAt,
    changeRequestId: crId,
    input: crStateInputSchema.parse(input.input),
    data: structuredClone(input.data),
    disposition: input.disposition,
    receipt:
      input.receipt === null ? null : (structuredClone(input.receipt) as unknown as CrInputReceipt),
  };
}

function bySource(read: CrRead | null, source: CrEvidenceRef): CrViewInput | undefined {
  return read?.view.inputs?.find(
    (input) => input.source.kind === source.kind && input.source.id === source.id,
  );
}

export class CrStoreControlInputs implements ICrControlInputs {
  constructor(
    private readonly store: () => ICrStore,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async create(
    row: Pick<CrControlInputRow, 'changeRequestId' | 'input' | 'data'>,
  ): Promise<CrControlInputRow> {
    const input = crStateInputSchema.parse(row.input);
    const at = this.now().toISOString();
    const created: CrViewInput = {
      id: input.id,
      source: { kind: input.source.kind, id: input.source.id },
      input: structuredClone(input),
      data: structuredClone(row.data),
      disposition: 'pending',
      receipt: null,
      createdAt: at,
      updatedAt: at,
    };
    const decided = await decideAndApply(this.store(), row.changeRequestId, (read) => {
      const existing =
        bySource(read, input.source) ?? read.view.inputs?.find((one) => one.id === input.id);
      if (existing === undefined) {
        return {
          change: {
            kind: 'inputCreated',
            input: { ...created, input, disposition: 'pending', receipt: null },
          } as CrChange,
          opId: `input:${input.id}:created`,
        };
      }
      if (
        existing.id !== input.id ||
        canonicalJson(existing.input) !== canonicalJson(input) ||
        canonicalJson(existing.data) !== canonicalJson(row.data)
      ) {
        throw new Error(IDENTITY_TAKEN);
      }
      return null;
    });
    if (decided === null) throw new Error(`Unknown change request ${row.changeRequestId}`);
    const saved = decided.read.view.inputs?.find((one) => one.id === input.id);
    if (saved === undefined) throw new Error(IDENTITY_TAKEN);
    return controlInputRowOf(row.changeRequestId, saved);
  }

  async findBySource(
    changeRequestId: string,
    source: CrEvidenceRef,
  ): Promise<CrControlInputRow | null> {
    const input = bySource(await this.store().read(changeRequestId), source);
    return input === undefined ? null : controlInputRowOf(changeRequestId, input);
  }

  async read(changeRequestId: string, inputId: string): Promise<CrControlInputRow | null> {
    const read = await this.store().read(changeRequestId);
    const input = read?.view.inputs?.find((one) => one.id === inputId);
    return input === undefined ? null : controlInputRowOf(changeRequestId, input);
  }

  // A receipt on an applied, refused or superseded input writes nothing: an acknowledged
  // application never regresses to merely accepted on a delayed answer.
  async record(changeRequestId: string, inputId: string, receipt: CrInputReceipt): Promise<void> {
    if (receipt.inputId !== inputId) throw new Error('CR input receipt identity mismatch');
    let disposition: 'accepted' | 'applied' | 'refused' = 'refused';
    if (receipt.accepted) disposition = receipt.applied === true ? 'applied' : 'accepted';
    const at = this.now().toISOString();
    const decided = await decideAndApply(this.store(), changeRequestId, (read) => {
      const input = read.view.inputs?.find((one) => one.id === inputId);
      if (input === undefined) throw new Error('Unknown CR input');
      if (inputIsFinal(input)) return null;
      return {
        change: { kind: 'inputRecorded', inputId, disposition, receipt: { ...receipt }, at },
        opId: `input:${inputId}:recorded:${String(receipt.seq)}`,
      };
    });
    if (decided === null) throw new Error('Unknown CR input');
  }

  async pending(limit: number): Promise<CrControlInputRow[]> {
    const open = await this.store().index.pendingInputs(limit);
    const reads = new Map<string, Promise<CrRead | null>>();
    const rows: CrControlInputRow[] = [];
    for (const { crId, inputId } of open) {
      let read = reads.get(crId);
      if (read === undefined) {
        read = this.store().read(crId);
        reads.set(crId, read);
      }
      const document = await read;
      const input = document?.view.inputs?.find((one) => one.id === inputId);
      if (input !== undefined) rows.push(controlInputRowOf(crId, input));
    }
    return rows;
  }
}
