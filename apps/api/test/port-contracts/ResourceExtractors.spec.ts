import { FakeResourceExtractor } from '../../src/dispatch/core/overlap-score/resources/__fakes__/FakeResourceExtractor.js';
import { prismaResourceExtractor } from '../../src/dispatch/core/overlap-score/resources/prisma.js';
import { sqlResourceExtractor } from '../../src/dispatch/core/overlap-score/resources/sql.js';
import { workflowResourceExtractor } from '../../src/dispatch/core/overlap-score/resources/workflow.js';
import {
  PRISMA_RESOURCE_CASES,
  resourceExtractorContract,
  SQL_RESOURCE_CASES,
  WORKFLOW_RESOURCE_CASES,
} from './ResourceExtractors.contract.js';

for (const [reader, cases] of [
  [prismaResourceExtractor, PRISMA_RESOURCE_CASES],
  [sqlResourceExtractor, SQL_RESOURCE_CASES],
  [workflowResourceExtractor, WORKFLOW_RESOURCE_CASES],
] as const) {
  resourceExtractorContract(reader.id, reader, cases);
  const fake = new FakeResourceExtractor(reader.id, reader.version, reader.description);
  for (const fixture of cases) fake.seed(fixture.input, fixture.expected);
  resourceExtractorContract(`fake ${reader.id}`, fake, cases);
}
