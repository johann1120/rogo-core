import type {
  CustomerReleaseAnswer,
  CustomerReleaseAnswers,
} from '../CustomerReleaseAnswers.port.js';

export class FakeCustomerReleaseAnswers implements CustomerReleaseAnswers {
  readonly answers = new Map<string, CustomerReleaseAnswer>();

  releasedOf(changeRequestIds: readonly string[]): Promise<Map<string, CustomerReleaseAnswer>> {
    const found = new Map<string, CustomerReleaseAnswer>();
    for (const id of changeRequestIds) {
      const answer = this.answers.get(id);
      if (answer) found.set(id, answer);
    }
    return Promise.resolve(found);
  }
}
