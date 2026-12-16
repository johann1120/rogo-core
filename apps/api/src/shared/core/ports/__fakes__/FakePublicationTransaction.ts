// A fake publication's lifetime: retained writes commit together and read fences release on
// either outcome. It holds no domain data; each fake still owns its records and transitions.
export class FakePublicationTransaction {
  private readonly releases = new Map<string, () => void>();
  private readonly commits: (() => void)[] = [];
  hold(key: string, release: () => void): boolean {
    if (this.releases.has(key)) return false;
    this.releases.set(key, release);
    return true;
  }
  holds(key: string): boolean {
    return this.releases.has(key);
  }
  onCommit(write: () => void): () => boolean {
    this.commits.push(write);
    return () => this.commits.includes(write);
  }
  checkpoint(): number {
    return this.commits.length;
  }
  rollbackTo(checkpoint: number): void {
    if (!Number.isSafeInteger(checkpoint) || checkpoint < 0 || checkpoint > this.commits.length)
      throw new RangeError('Invalid fake publication checkpoint');
    this.commits.length = checkpoint;
  }
  static readonly run = async <T>(
    work: (transaction: FakePublicationTransaction) => Promise<T>,
  ): Promise<T> => {
    const transaction = new FakePublicationTransaction();
    try {
      const result = await work(transaction);
      for (const commit of transaction.commits) commit();
      return result;
    } finally {
      transaction.commits.length = 0;
      for (const release of transaction.releases.values()) release();
    }
  };
}
