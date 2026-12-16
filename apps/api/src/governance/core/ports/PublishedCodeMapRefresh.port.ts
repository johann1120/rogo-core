// Publication notification only. Listeners enqueue work and return; they must not synchronously
// re-enter the store whose refresh is completing. Startup reconciliation repairs missed events.
export interface PublishedCodeMapRefresh {
  subscribe(listener: (repositoryId: string) => void | Promise<void>): () => void;
  published(repositoryId: string): Promise<void>;
}
