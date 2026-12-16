import { describe, expect, it } from 'vitest';
import { FakePublicationTransaction } from '../../../src/shared/core/ports/__fakes__/FakePublicationTransaction.js';

describe('FakePublicationTransaction savepoints', () => {
  it('rolls back only later writes while retaining earlier writes and every held fence until completion', async () => {
    const writes: string[] = [];
    let released = false;
    await FakePublicationTransaction.run((tx) => {
      tx.hold('source', () => {
        released = true;
      });
      const first = tx.onCommit(() => {
        writes.push('before');
      });
      const checkpoint = tx.checkpoint();
      const removed = tx.onCommit(() => {
        writes.push('discarded');
      });
      tx.rollbackTo(checkpoint);
      expect(first()).toBe(true);
      expect(removed()).toBe(false);
      expect(released).toBe(false);
      expect(tx.holds('source')).toBe(true);
      tx.onCommit(() => {
        writes.push('after');
      });
      return Promise.resolve();
    });
    expect(writes).toEqual(['before', 'after']);
    expect(released).toBe(true);
  });
  it('rejects invalid checkpoints without dropping staged writes', async () => {
    const writes: string[] = [];
    await FakePublicationTransaction.run((tx) => {
      tx.onCommit(() => {
        writes.push('retained');
      });
      for (const checkpoint of [-1, 2, 0.5, Number.NaN])
        expect(() => {
          tx.rollbackTo(checkpoint);
        }).toThrow(RangeError);
      return Promise.resolve();
    });
    expect(writes).toEqual(['retained']);
  });
});
