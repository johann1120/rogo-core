// `isRogoRecord`'s contract (_plans/one-citation-reader-and-shared-helpers.md, 7.4) over every
// path any former copy knew: the api's and the web's `isPipelineRecord` (`_rogo` and `_adf` at the
// root), the code map's `isUninteresting` (a `_rogo` folder at any depth), the revise scope rule's
// `rogoOwned` (`_rogo/change-requests`) and the plan-progress list's `isPipelineArtifact`
// (`_rogo/change-requests/`, `_rogo/decisions/`), with the path forms a normaliser changes.

import { describe, expect, it } from 'vitest';
import { isRogoRecord } from './rogo-records.js';

describe('isRogoRecord', () => {
  it.each([
    // The root `_rogo` folder, bare and with a trailing `/`, and what lives under it.
    '_rogo',
    '_rogo/',
    '_rogo/change-requests',
    '_rogo/change-requests/',
    '_rogo/change-requests/CR-1-x/steps/p1-developer/cycle-1/result.json',
    '_rogo/change-requests/CR-1-x/plan.yaml',
    '_rogo/decisions/dm-1-x.md',
    '_rogo/functional-area-list.yaml',
    '_rogo/policy.yaml',
    '_rogo/architecture/conversations.md',
    '_rogo/rules/log-through-getlogger.md',
    '_rogo/rogo.yaml',
    '_rogo/deploy.yaml',
    '_rogo/current-ticket.json',
    '_rogo/Риски — ü 日本.md',
    // A folder's own `_rogo/`: its policy file, and the folder itself.
    'src/rounding/_rogo/policy.yaml',
    'apps/api/src/core/domain/_rogo/policy.yaml',
    'src/_rogo/a.md',
    'src/_rogo',
    '..x/_rogo/a.md',
    // `_adf`, the name before the rename, at the root.
    '_adf',
    '_adf/',
    '_adf/plan.md',
    '_adf/legacy/run/record.json',
    // Spellings `normalizeRepoPath` reads as one of the above.
    './_rogo/a.md',
    '././_rogo/a.md',
    String.raw`_rogo\a.md`,
    String.raw`_rogo\change-requests\CR-1\a.md`,
    '_rogo//a.md',
    '_rogo/./a.md',
    ' _rogo/a.md',
    './_adf/plan.md',
  ])('%s is a record', (path) => {
    expect(isRogoRecord(path)).toBe(true);
  });

  it.each([
    // The root, and code.
    '',
    '.',
    './',
    'src/a.ts',
    'src/feature/',
    'README.md',
    // Look-alikes: a segment matches whole, and by case.
    '_rogoX/a.md',
    '_rogo.md',
    'docs/_rogo.md',
    'src/my_rogo/a.ts',
    '_ROGO/a.md',
    '_Rogo/policy.yaml',
    '_adfX/plan.md',
    '_ADF/plan.md',
    // `_adf` counts at the root only.
    'src/_adf/plan.md',
    // Not a repo path: absolute, a drive, or `..`.
    '/_rogo/a.md',
    String.raw`\\host\_rogo\a.md`,
    String.raw`C:\repo\_rogo\a.md`,
    '..',
    '../_rogo/a.md',
    '_rogo/../src/a.ts',
    // What the code map's unclaimed report also drops is not Rogo's: lockfiles and build output.
    'pnpm-lock.yaml',
    'node_modules/left-pad/index.js',
    'apps/web/dist/bundle.js',
    'coverage/lcov.info',
    '.git/config',
  ])('%s is not a record', (path) => {
    expect(isRogoRecord(path)).toBe(false);
  });
});
