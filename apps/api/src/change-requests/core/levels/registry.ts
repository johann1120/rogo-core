// The doer/reviewer framework's registry (design-levels-adoption 1.1, 1.2): the declared levels
// (`levels.ts`) and the registered checks (`checks.ts`) put together, every cross-reference
// resolved when it is built — a level naming a check, a parent or a note-down target nobody
// declared fails the import, never a run.

import { createLevelRegistry, type LevelRegistry } from '../doer-reviewer/registry.js';
import { CHECKS } from './checks.js';
import { LEVELS } from './levels.js';

export const LEVEL_REGISTRY: LevelRegistry<typeof CHECKS> = createLevelRegistry(LEVELS, CHECKS);
