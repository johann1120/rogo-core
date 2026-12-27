import type { DoerFlow, FlowGate, LevelSeats, SeatAgent } from '../shared/flow.js';

export function secondReviewer(seats: LevelSeats): SeatAgent | null {
  return (
    seats.designers.find(
      (agent) =>
        agent?.headless === true &&
        (agent.canned === true || agent.agentId !== seats.reviewer?.agentId),
    ) ?? null
  );
}

function fixedByReviewer(turn: number, reviewer: string, author: string | undefined): boolean {
  return author === undefined ? turn % 2 === 0 : author === reviewer;
}

function gateRefusal(gate: FlowGate): string | null {
  return gate.retryProducer === false ||
    gate.onExhausted !== 'block' ||
    gate.reviewerGroups.some((group) => group.length !== 1 || group[0] === gate.producer)
    ? 'Review and fix requires one independent reviewer per turn'
    : null;
}

function seatsRefusal(seats: LevelSeats): string | null {
  const at =
    seats.level === null
      ? 'the level this change request runs at'
      : `assurance level ${String(seats.level)}`;
  if (seats.reviewer === null) return `Review and fix has no reviewer assigned at ${at}`;
  if (!seats.reviewer.headless)
    return `Review and fix needs an agent as its reviewer at ${at}; a person reviews afterwards`;
  if (secondReviewer(seats) === null)
    return `Review and fix needs a second agent, other than its reviewer, on the designer's assignment at ${at}`;
  return null;
}

export const doerReviewAndDo: DoerFlow = {
  name: 'doer-review-and-do',
  reviewer({ producer, reviewers, turn, author }) {
    const [reviewer] = reviewers;
    if (!reviewer || reviewers.length !== 1 || reviewer === producer)
      throw new Error('Expected one independent reviewer');
    return {
      flow: 'doer-review-and-do',
      turn,
      producer,
      reviewer,
      assignment: fixedByReviewer(turn, reviewer, author) ? producer : reviewer,
    };
  },
  actor(turn, seats) {
    return turn.assignment === turn.reviewer ? seats.reviewer : secondReviewer(seats);
  },
  refusal(gate, seats = []) {
    return (
      gateRefusal(gate) ?? seats.map((level) => seatsRefusal(level)).find((r) => r !== null) ?? null
    );
  },
};
