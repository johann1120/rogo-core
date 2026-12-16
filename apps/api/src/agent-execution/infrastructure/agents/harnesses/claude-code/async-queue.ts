// A minimal single-producer / single-consumer async queue — the inbound
// user-message stream handed to `query()` in streaming-input mode, and the
// interactive session's outbound event stream. While it is open the SDK waits
// for the next user turn; ending it ends the conversation. Shared by the
// interactive session and the headless runner's follow-up turns.

export class AsyncQueue<T> implements AsyncIterable<T> {
  private readonly values: T[] = [];
  private readonly waiters: ((r: IteratorResult<T>) => void)[] = [];
  private done = false;

  push(...items: T[]): void {
    if (this.done) return;
    for (const value of items) {
      const waiter = this.waiters.shift();
      if (waiter) {
        waiter({ value, done: false });
      } else {
        this.values.push(value);
      }
    }
  }

  end(): void {
    if (this.done) return;
    this.done = true;
    let waiter = this.waiters.shift();
    while (waiter) {
      waiter({ value: undefined, done: true });
      waiter = this.waiters.shift();
    }
  }

  [Symbol.asyncIterator](): AsyncIterator<T> {
    return {
      next: (): Promise<IteratorResult<T>> => {
        const value = this.values.shift();
        if (value !== undefined) {
          return Promise.resolve({ value, done: false });
        }
        if (this.done) {
          return Promise.resolve({ value: undefined as unknown as T, done: true });
        }
        return new Promise<IteratorResult<T>>((resolve) => {
          this.waiters.push(resolve);
        });
      },
    };
  }
}
