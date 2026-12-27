export const doerFlowNames = ['doer-reviewer', 'doer-review-and-do'] as const;
export type DoerFlowName = (typeof doerFlowNames)[number];
export interface FlowSelection {
  name: DoerFlowName;
  evidence?: boolean;
}

export interface FlowGate {
  producer: string;
  reviewerGroups: readonly (readonly string[])[];
  retryProducer?: boolean | undefined;
  onExhausted?: string | undefined;
}

export interface SeatAgent {
  agentId: string;
  headless: boolean;
  canned?: boolean;
}

export interface LevelSeats {
  level: 1 | 2 | 3 | null;
  reviewer: SeatAgent | null;
  designers: readonly (SeatAgent | null)[];
}

export interface DoerFlow {
  readonly name: DoerFlowName;
  reviewer(request: ReviewRequest): ReviewSeat | null;
  refusal(gate: FlowGate, seats?: readonly LevelSeats[]): string | null;
  actor(turn: Pick<ReviewSeat, 'assignment' | 'reviewer'>, seats: LevelSeats): SeatAgent | null;
}

export interface ReviewSeat {
  flow: DoerFlowName;
  turn: number;
  reviewer: string;
  producer: string;
  assignment: string;
}

export type FlowTurn = ReviewSeat &
  ({ role: 'review'; evidence?: boolean } | { role: 'publish'; revisionId: string });

export interface ReviewRequest {
  producer: string;
  reviewers: readonly string[];
  turn: number;
  author?: string | undefined;
}
