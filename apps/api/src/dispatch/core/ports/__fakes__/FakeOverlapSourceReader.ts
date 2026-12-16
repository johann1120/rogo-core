import { canonicalJson, sha256 } from '../../../../shared/core/domain/content-digest.js';
import { FakePublicationTransaction } from '../../../../shared/core/ports/__fakes__/FakePublicationTransaction.js';
import type {
  IOverlapSourceContentReader,
  IOverlapSourceReader,
  OverlapSourceCapture,
} from '../OverlapSources.port.js';

// Explicit captures let orchestration contracts control a canonical revision without bodies.
export class FakeOverlapSourceReader implements IOverlapSourceReader, IOverlapSourceContentReader {
  private readonly values = new Map<string, OverlapSourceCapture>();
  private readonly deliveries = new Map<string, Record<string, unknown>>();
  private readonly briefs = new Map<string, string>();
  private readonly writes = new Map<string, Promise<unknown>>();
  prepare(_crId: string): Promise<void> {
    return Promise.resolve();
  }
  capture(crId: string): Promise<OverlapSourceCapture | null> {
    return Promise.resolve(structuredClone(this.values.get(crId) ?? null));
  }
  brief(crId: string): Promise<string | null> {
    return Promise.resolve(this.briefs.get(crId) ?? null);
  }
  setDelivery(crId: string, recordId: string, output: Record<string, unknown>): void {
    const selected = this.values
      .get(crId)
      ?.sources.accepted.find((one) => one.recordId === recordId);
    if (sha256(canonicalJson(output)) !== selected?.digest)
      throw new Error('Delivery bytes must match the captured accepted source');
    this.deliveries.set(`${crId}:${recordId}`, structuredClone(output));
  }
  delivery(crId: string, recordId: string): Promise<Record<string, unknown> | null> {
    const selected = this.values
      .get(crId)
      ?.sources.accepted.find((one) => one.recordId === recordId);
    const output = this.deliveries.get(`${crId}:${recordId}`);
    return Promise.resolve(
      selected !== undefined &&
        output !== undefined &&
        sha256(canonicalJson(output)) === selected.digest
        ? structuredClone(output)
        : null,
    );
  }
  set(crId: string, value: OverlapSourceCapture | null, brief?: string): Promise<void> {
    return this.locked(crId, () => {
      if (value === null) this.values.delete(crId);
      else this.values.set(crId, structuredClone(value));
      if (brief !== undefined) this.briefs.set(crId, brief);
      return Promise.resolve();
    });
  }
  publishIfCurrent(
    crId: string,
    identity: OverlapSourceCapture['identity'],
    publish: (transaction: unknown) => Promise<void>,
  ): Promise<boolean> {
    if (crId !== identity.changeRequestId) return Promise.resolve(false);
    return this.publishPairIfCurrent([identity], publish);
  }
  publishPairIfCurrent(
    identities: readonly OverlapSourceCapture['identity'][],
    publish: (transaction: unknown) => Promise<void>,
  ): Promise<boolean> {
    const ordered = [...identities].toSorted((a, b) =>
      a.changeRequestId.localeCompare(b.changeRequestId),
    );
    const ids = [...new Set(ordered.map((identity) => identity.changeRequestId))];
    const acquired = (at: number): Promise<boolean> => {
      const id = ids.at(at);
      if (id !== undefined) return this.locked(id, () => acquired(at + 1));
      for (const identity of ordered) {
        const current = this.values.get(identity.changeRequestId);
        if (current === undefined || canonicalJson(current.identity) !== canonicalJson(identity))
          return Promise.resolve(false);
      }
      return FakePublicationTransaction.run(async (transaction) => {
        await publish(transaction);
        return true;
      });
    };
    return acquired(0);
  }
  private locked<T>(crId: string, work: () => Promise<T>): Promise<T> {
    const previous = this.writes.get(crId) ?? Promise.resolve();
    const result = previous.then(work, work);
    this.writes.set(crId, result);
    void result
      .finally(() => {
        if (this.writes.get(crId) === result) this.writes.delete(crId);
      })
      .catch(() => {
        // The returned result promise carries the operation's failure.
      });
    return result;
  }
}
