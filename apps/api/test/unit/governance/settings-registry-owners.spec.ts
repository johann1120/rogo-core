// Every declared setting is owned by a level-2 functional area on Rogo's central list
// (_plans/settings-registry/settings-registry.md, 2.8; decisions 3 and 8, 1.1d): the owner is a
// current id of `_rogo/functional-area-list.yaml` — never a former one — and its parent is a
// level-1 functional area, one with no parent of its own. Reuses the compile of Rogo's real
// `_rogo/` tree that `code-map-rogo-real.spec.ts` asserts on.

import path from 'node:path';
import { fileURLToPath } from 'node:url';

import type { AreaDefinition, CompiledAreaIndex } from '@rogo/api-schemas';
import { beforeAll, describe, expect, it } from 'vitest';
import { compileAreaIndex } from '../../../src/governance/core/code-map-driven-governance/area-map.js';
import {
  ancestorsOf,
  definitionsOf,
} from '../../../src/governance/core/code-map-driven-governance/hierarchy.js';
import { SETTINGS } from '../../../src/platform/core/domain/settings/index.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../..');

let index: CompiledAreaIndex;
let byId: Map<string, AreaDefinition>;

beforeAll(async () => {
  index = await compileAreaIndex(REPO_ROOT);
  byId = new Map(definitionsOf(index).map((definition) => [definition.id, definition]));
});

describe("every setting's owner on Rogo's central list", () => {
  it('reads the central list, compiled clean', () => {
    expect(index.format).toBe('central');
    expect(index.errors).toEqual([]);
  });

  it('is a current functional area id', () => {
    const missing = SETTINGS.filter((setting) => !byId.has(setting.owner)).map(
      (setting) => `${setting.key}: ${setting.owner}`,
    );
    expect(missing).toEqual([]);
  });

  it('is a level-2 functional area: its parent is level 1', () => {
    const notLevelTwo = SETTINGS.filter(
      (setting) => ancestorsOf(index, setting.owner).length !== 1,
    ).map(
      (setting) =>
        `${setting.key}: ${setting.owner} is under [${ancestorsOf(index, setting.owner).join(' → ')}]`,
    );
    expect(notLevelTwo).toEqual([]);
    for (const setting of SETTINGS) {
      const parent = byId.get(setting.owner)?.parent ?? null;
      expect(parent, setting.key).not.toBeNull();
      if (parent !== null) expect(byId.get(parent)?.parent ?? null, setting.key).toBeNull();
    }
  });
});
