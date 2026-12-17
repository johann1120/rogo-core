export interface WorkItemWait {
  workItemId: string;
  state: 'waiting' | 'merged' | 'ended';
}
export interface WorkItemWaits {
  of(customerId: string, workItemIds: readonly string[]): Promise<Map<string, WorkItemWait[]>>;
}
