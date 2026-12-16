// The registry `derive.ts` iterates. Adding a checklist kind is one file:
// write a strategy module (`planned(phasePlan) → items`, `evidence(item,
// ctx) → tick`, a `build*Group` that composes them) and list its `build`
// function here.

export type {
  BuildItemGroup,
  DeveloperFileChange,
  EvidenceContext,
  ScopeVerdictFile,
} from './context';

import { buildBeyondCodeGroup } from './beyondCode';
import type { BuildItemGroup } from './context';
import { buildFilesGroup } from './files';
import { buildRequirementsGroup } from './requirements';

export const ITEM_EVIDENCE: readonly BuildItemGroup[] = [
  buildFilesGroup,
  buildRequirementsGroup,
  buildBeyondCodeGroup,
];
