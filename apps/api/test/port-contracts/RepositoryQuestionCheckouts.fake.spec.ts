import { FakeRepositoryQuestionCheckouts } from '../../src/models/core/ports/__fakes__/FakeRepositoryQuestionCheckouts.js';
import { describeQuestionCheckouts } from './RepositoryQuestionCheckouts.contract.js';

describeQuestionCheckouts('fake', () => {
  const port = new FakeRepositoryQuestionCheckouts();
  return {
    port,
    revision: 'a'.repeat(40),
    head: (dir) => Promise.resolve(port.roots.get(dir)?.revision ?? null),
  };
});
