// The instructions a repository writes for an Ask purpose, bound to
// functional areas (_plans/initiatives-and-epics/detailed-design-stage1.md,
// chunk 3b, operator item 17): ancestors expand, repository-wide ones always
// apply, and history does not.

import { describe, expect, it } from 'vitest';

import { compileAreaIndexFromFiles } from '../../../src/governance/core/code-map-driven-governance/area-map.js';
import {
  instructionsFor,
  type RepositoryAreaMap,
} from '../../../src/governance/core/code-map-driven-governance/functional-area-store.js';
import { compileDocumentIndexFromFiles } from '../../../src/governance/core/document-driven-governance/compile.js';

function doc(id: string, extra: string): string {
  return `---\nid: ${id}\ntitle: ${id}\ndescription: A document.\nkind: reference\nstatus: active\nconcerns: [correctness]\n${extra}\n---\nBody.\n`;
}

const FILES = new Map([
  ['_rogo/policy.yaml', 'functionalArea: app\nname: App\npurpose: All.\n'],
  ['auth/_rogo/policy.yaml', 'functionalArea: auth\nname: Auth\npurpose: Login.\nparent: app\n'],
  ['auth/sso/_rogo/policy.yaml', 'functionalArea: sso\nname: SSO\npurpose: SAML.\nparent: auth\n'],
  ['billing/_rogo/policy.yaml', 'functionalArea: billing\nname: Billing\npurpose: Money.\n'],
  ['_rogo/everywhere.md', doc('everywhere', 'activities:\n  similar_work: Repository-wide.')],
  [
    '_rogo/on-auth.md',
    doc('on-auth', 'activities:\n  similar_work: On auth.\nfunctionalAreas: [auth]'),
  ],
  [
    '_rogo/on-billing.md',
    doc('on-billing', 'activities:\n  similar_work: On billing.\nfunctionalAreas: [billing]'),
  ],
  ['_rogo/other-purpose.md', doc('other-purpose', 'activities:\n  developer: Not for Ask.')],
  [
    '_rogo/excluded.md',
    doc('excluded', 'activities:\n  reviewer: Reviewers.\nexcludeActivities: [similar_work]'),
  ],
  [
    '_rogo/old.md',
    doc('old', 'activities:\n  similar_work: Old.').replace('status: active', 'status: deprecated'),
  ],
  ['_rogo/decisions/adr-1.md', doc('adr-one', 'activities:\n  similar_work: An ADR.')],
]);

async function map(): Promise<RepositoryAreaMap> {
  const paths = [...FILES.keys()];
  const read = (p: string) => Promise.resolve(FILES.get(p) ?? null);
  return {
    repositoryId: 'r1',
    index: await compileAreaIndexFromFiles(paths, read),
    documents: await compileDocumentIndexFromFiles(paths, read),
    headSha: null,
    refreshedAt: new Date(),
  };
}

describe('instructionsFor', () => {
  it('reaches a child through a document on its parent, and takes repository-wide ones', async () => {
    expect(instructionsFor(await map(), 'similar_work', ['sso'])).toEqual([
      'Repository-wide.',
      'On auth.',
    ]);
  });

  it('keeps an area’s instructions to that area', async () => {
    expect(instructionsFor(await map(), 'similar_work', ['billing'])).toEqual([
      'Repository-wide.',
      'On billing.',
    ]);
    expect(instructionsFor(await map(), 'similar_work', [])).toEqual(['Repository-wide.']);
  });

  it('leaves out other purposes, exclusions, deprecated documents and the decisions store', async () => {
    const m = await map();
    expect(m.documents.documents.map((d) => d.id)).not.toContain('adr-one');
    expect(instructionsFor(m, 'suggest_functional_areas', ['auth'])).toEqual([]);
  });
});
