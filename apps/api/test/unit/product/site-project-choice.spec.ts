import { expect, it } from 'vitest';
import { chooseProjects } from '../../../src/product/core/site/site-project-choice.js';
import { EVERYONE } from '../../_helpers/tool-call.js';

const draft = {
  customerId: 'c',
  clientId: 'client',
  title: 'Export',
  description: 'Invoices',
  kind: 'request' as const,
  projectIds: ['a', 'b'],
  functionalAreas: [],
};
const org = {
  repositories: () =>
    Promise.resolve(
      ['a', 'b', 'foreign'].map((projectId) => ({
        projectId,
        id: projectId,
        name: projectId,
        defaultBranch: 'main',
      })),
    ),
};

it('does not guess between eligible projects without a match', async () => {
  expect(await chooseProjects(org, () => Promise.resolve([]), draft, EVERYONE)).toEqual([]);
});
it('groups matching areas by project and drops out-of-scope suggestions', async () => {
  const result = await chooseProjects(
    org,
    () =>
      Promise.resolve(
        ['a', 'a', 'foreign', 'b'].map((repositoryId, i) => ({
          repositoryId,
          functionalAreaId: 'area-' + String(i),
          reason: 'Matches',
        })),
      ),
    draft,
    EVERYONE,
  );
  expect(result.map((row) => [row.projectId, row.functionalAreas.length])).toEqual([
    ['a', 2],
    ['b', 1],
  ]);
});
