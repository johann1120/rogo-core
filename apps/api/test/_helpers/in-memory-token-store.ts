// The editor bridge's token store in memory (_plans/mvp-rework/14-skills-for-my-sessions.md, 3.1),
// so no spec touches the runner's own credential file. Values are copied in and out, as a real store
// serializes them: a caller holding a read never sees a later write change it under them.

import type {
  StoredCredential,
  TokenStore,
} from '../../src/platform/features/mcp/editor/token-store.js';

export class InMemoryTokenStore implements TokenStore {
  private readonly credentials = new Map<string, StoredCredential>();
  // Every write, in order: what a spec reads to count refreshes that reached the store.
  readonly writes: { key: string; credential: StoredCredential }[] = [];

  read(key: string): Promise<StoredCredential | null> {
    const held = this.credentials.get(key);
    return Promise.resolve(held === undefined ? null : { ...held });
  }

  write(key: string, credential: StoredCredential): Promise<void> {
    this.credentials.set(key, { ...credential });
    this.writes.push({ key, credential: { ...credential } });
    return Promise.resolve();
  }

  remove(key: string): Promise<boolean> {
    return Promise.resolve(this.credentials.delete(key));
  }
}
