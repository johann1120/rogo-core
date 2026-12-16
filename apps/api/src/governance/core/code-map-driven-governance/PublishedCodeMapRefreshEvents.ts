import { getGovernanceLog } from '../ports/GovernanceLog.port.js';
import type { PublishedCodeMapRefresh } from '../ports/PublishedCodeMapRefresh.port.js';

export class PublishedCodeMapRefreshEvents implements PublishedCodeMapRefresh {
  private readonly listeners = new Set<(repositoryId: string) => void | Promise<void>>();
  subscribe(listener: (repositoryId: string) => void | Promise<void>): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
  async published(repositoryId: string): Promise<void> {
    const results = await Promise.allSettled(
      [...this.listeners].map(async (listener) => listener(repositoryId)),
    );
    for (const result of results)
      if (result.status === 'rejected')
        getGovernanceLog().warn(
          { repositoryId, err: result.reason },
          'code_map.refresh.listener_failed',
        );
  }
}
