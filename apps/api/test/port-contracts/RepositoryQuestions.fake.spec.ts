import { FakeRepositoryQuestions } from '../../src/models/core/ports/__fakes__/FakeRepositoryQuestions.js';
import { describeRepositoryQuestions } from './RepositoryQuestions.contract.js';

describeRepositoryQuestions('fake', (deps) => new FakeRepositoryQuestions(deps));
