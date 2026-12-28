import { RepositoryQuestionService } from '../../src/models/core/repository-questions/service.js';
import { describeRepositoryQuestions } from './RepositoryQuestions.contract.js';

describeRepositoryQuestions('service', (deps) => new RepositoryQuestionService(deps));
