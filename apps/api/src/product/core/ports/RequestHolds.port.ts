export interface RequestHold {
  readonly customerId: string;
  readonly requestId: string;
  readonly heldBy: string;
  readonly heldAt: Date;
  readonly note: string | null;
  readonly paused: readonly string[];
}

export interface NewRequestHold {
  readonly customerId: string;
  readonly requestId: string;
  readonly opId: string;
  readonly heldBy: string;
  readonly heldAt: Date;
  readonly note: string | null;
}

export type HoldWrite =
  | { readonly outcome: 'held'; readonly hold: RequestHold }
  | { readonly outcome: 'replayed'; readonly hold: RequestHold }
  | { readonly outcome: 'already_held'; readonly hold: RequestHold };

export type ReleaseWrite =
  | { readonly outcome: 'released'; readonly hold: RequestHold }
  | { readonly outcome: 'replayed'; readonly hold: RequestHold }
  | { readonly outcome: 'not_held' };

export interface RequestHolds {
  of(customerId: string, requestId: string): Promise<RequestHold | null>;
  ofRequests(customerId: string, requestIds: readonly string[]): Promise<RequestHold[]>;
  hold(input: NewRequestHold): Promise<HoldWrite>;
  notePaused(
    customerId: string,
    requestId: string,
    changeRequestIds: readonly string[],
  ): Promise<void>;
  release(
    customerId: string,
    requestId: string,
    release: { readonly opId: string; readonly by: string; readonly at: Date },
  ): Promise<ReleaseWrite>;
}
