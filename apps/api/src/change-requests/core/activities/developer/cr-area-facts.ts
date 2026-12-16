// Developer callers share the same tree and range owner as pre-review scope collection.
import type { ChangeTreeFacts } from '../../scope/change-tree-facts.js';

export { readChangeTreeFacts as readCrAreaFacts } from '../../scope/change-tree-facts.js';
export type CrAreaFacts = Pick<ChangeTreeFacts, 'changed' | 'index' | 'baseIndex'>;
