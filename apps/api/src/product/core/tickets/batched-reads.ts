import { stopsBoard } from '../ports/TicketBoards.port.js';

export async function batched<Ask, Answer>(
  all: () => Promise<(ask: Ask) => Answer>,
  one: (ask: Ask) => Promise<Answer>,
): Promise<(ask: Ask) => Promise<Answer>> {
  try {
    const answer = await all();
    return (ask) => Promise.resolve().then(() => answer(ask));
  } catch (error) {
    if (stopsBoard(error)) throw error;
    return one;
  }
}
