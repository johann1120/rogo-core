import type { Viewer } from '../../../shared/core/domain/access-scope.js';
export type ChangeLifecycle =
  | 'draft'
  | 'running'
  | 'paused'
  | 'waiting'
  | 'completed'
  | 'failed'
  | 'cancelled';

export interface MemberChange {
  readonly id: string;
  readonly lifecycle: ChangeLifecycle;
  readonly built: boolean;
  readonly reviewTicketId: string | null;
  readonly reviewOpenedAt: Date | null;
  readonly preview: string | null;
}

export interface MemberChanges {
  ofWorkItem(customerId: string, workItemId: string, viewer: Viewer): Promise<MemberChange[]>;
}

export type ChangeActOutcome =
  | { readonly done: true }
  | { readonly done: false; readonly reason: string };

export interface MemberCompletion {
  complete(customerId: string, workItemId: string, viewer: Viewer): Promise<ChangeActOutcome>;
}

export interface ChangeControls {
  start(changeRequestId: string, by: string, viewer: Viewer): Promise<ChangeActOutcome>;
  pause(changeRequestId: string, by: string): Promise<ChangeActOutcome>;
  resume(changeRequestId: string, by: string): Promise<ChangeActOutcome>;
  cancel(changeRequestId: string, by: string): Promise<ChangeActOutcome>;
  cancelDraft(changeRequestId: string, by: string): Promise<ChangeActOutcome>;
  release(changeRequestId: string, ticketId: string, by: string): Promise<ChangeActOutcome>;
}
