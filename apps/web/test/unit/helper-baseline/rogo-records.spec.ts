// Which paths the web reads as Rogo's own records, as each copy answers today (Phase 0, step 0.1 of
// _plans/one-citation-reader-and-shared-helpers.md; how a row works and how it changes later:
// ./baseline.ts). Phase 7.4 gave the question one answer, `isRogoRecord(path)`
// (`@rogo/api-schemas/primitives`): `fileChanges.ts` `isPipelineRecord` (the api's
// `pipelineRecords.ts` mirror) now delegates to it, and the plan-progress list's narrower
// `isPipelineArtifact` is gone for it, so both rows run it. Their changed rows are intended: a
// nested `_rogo/` and the spellings `normalizeRepoPath` reads as a `_rogo/` path are records for
// both; the plan-progress row also takes the rest of `_rogo/` (the bare folder, `policy.yaml`,
// documents) and `_adf/`.
//
// The paths: the roots bare and with a trailing `/`, a record under each, the two bookkeeping trees,
// a root-level `_rogo/policy.yaml`, look-alikes (`_rogoX/`, a nested `src/_rogo/`, `_ROGO/`), and the
// path forms a normaliser would change: `./`, `/`, `\`, `..x`, `..`, `../`, `''` and whitespace.

import { isRogoRecord } from '@rogo/api-schemas/primitives';
import { describe, expect, it } from 'vitest';

import { baseline, type Cases, site } from './baseline';

const PATHS: Cases<string> = {
  empty: '',
  dot: '.',
  rogoRoot: '_rogo',
  rogoRootSlash: '_rogo/',
  rogoFile: '_rogo/policy.yaml',
  rogoChangeRequest: '_rogo/change-requests/CR-1/steps/a.md',
  rogoChangeRequestsRoot: '_rogo/change-requests',
  rogoDecision: '_rogo/decisions/d-1.md',
  rogoArchitecture: '_rogo/architecture/conversations.md',
  adfRoot: '_adf',
  adfFile: '_adf/plan.md',
  lookAlike: '_rogoX/a.md',
  nested: 'src/_rogo/a.md',
  upperCase: '_ROGO/a.md',
  dotSlash: './_rogo/a.md',
  leadingSlash: '/_rogo/a.md',
  backslash: String.raw`_rogo\a.md`,
  backslashChangeRequest: String.raw`_rogo\change-requests\CR-1\a.md`,
  doubleSlash: '_rogo//a.md',
  dotDotX: '..x/_rogo/a.md',
  dotDot: '..',
  parent: '../_rogo/a.md',
  trailingSlashCode: 'src/feature/',
  code: 'src/a.ts',
  leadingSpace: ' _rogo/a.md',
  nonAscii: '_rogo/Риски — ü 日本.md',
};

const table = baseline('rogo-records', [
  // Was `_rogo` and `_adf` at the root, the folder itself or anything under it.
  site('apps/web/src/change-requests/lib/fileChanges.ts:isPipelineRecord', PATHS, (p) =>
    isRogoRecord(p),
  ),
  // Was only the two bookkeeping trees, `_rogo/change-requests/` and `_rogo/decisions/`.
  site(
    'apps/web/src/change-requests/features/plan-progress/evidence/files.ts:isPipelineArtifact',
    PATHS,
    (p) => isRogoRecord(p),
  ),
]);

describe('rogo-records: every copy as it answers today', () => {
  it('stores exactly the sites of the table, each once', () => {
    expect(table.storedIds()).toEqual(table.ids());
  });

  for (const row of table.sites) {
    it(row.id, async () => {
      const { now, stored } = await table.outputs(row);
      expect(now).toEqual(stored);
    });
  }
});
