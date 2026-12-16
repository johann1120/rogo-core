// A contract's tool limits reach every harness (model-step-tools 1.4): each contract names its
// built-in tools in Rogo's vocabulary, and every ACP launch profile either translates each name
// (its own tool maps onto it, `toolNames`) or names it as one it cannot hold, with why
// (`untranslatedTools`). Claude Code speaks the vocabulary natively. The names each harness leaves
// untranslated are pinned, so a gap is seen, never silent.

import { describe, expect, it } from 'vitest';

import {
  isRogoToolName,
  ROGO_TOOL_VOCABULARY,
} from '../../../src/agent-execution/core/domain/rogo-tool-vocabulary.js';
import { isRogoToolEntry } from '../../../src/agent-execution/core/domain/shell-command-rules.js';
import { createCodexLaunchProfile } from '../../../src/agent-execution/infrastructure/agents/harnesses/codex/launch-profile.js';
import { createDshLaunchProfile } from '../../../src/agent-execution/infrastructure/agents/harnesses/dsh/launch-profile.js';
import { createGrokLaunchProfile } from '../../../src/agent-execution/infrastructure/agents/harnesses/grok/launch-profile.js';
import { registerActivityContracts } from '../../../src/change-requests/core/activities/index.js';
import { builtInTools } from '../../../src/change-requests/core/structured-contract/build-config.js';
import { listStructuredContracts } from '../../../src/change-requests/core/structured-contract/registry.js';

const PROFILES = [
  ['dsh', createDshLaunchProfile({ dataDir: '/data' })],
  ['codex', createCodexLaunchProfile({ dataDir: '/data' })],
  ['grok', createGrokLaunchProfile({ dataDir: '/data' })],
] as const;

describe('every contract names its built-in tools in Rogo’s vocabulary', () => {
  it('allowed and denied alike; a denial may also be a command rule on Bash (12.2)', () => {
    registerActivityContracts();
    for (const contract of listStructuredContracts()) {
      for (const name of builtInTools(contract.allowedTools))
        expect(isRogoToolName(name), `${contract.id}: ${name}`).toBe(true);
      for (const name of contract.disallowedTools)
        expect(isRogoToolEntry(name), `${contract.id}: ${name}`).toBe(true);
    }
  });
});

describe('every ACP harness translates the vocabulary or names what it cannot hold', () => {
  for (const [id, profile] of PROFILES) {
    it(`${id}: each name is translated or named untranslated, with why`, () => {
      const translated = new Set(profile.toolNames.values());
      for (const name of ROGO_TOOL_VOCABULARY) {
        const why = profile.untranslatedTools.get(name);
        expect(translated.has(name) || why !== undefined, `${id}: ${name}`).toBe(true);
        if (why !== undefined) expect(why.length, `${id}: ${name}`).toBeGreaterThan(20);
      }
      for (const name of profile.untranslatedTools.keys())
        expect(isRogoToolName(name), `${id}: ${name}`).toBe(true);
    });
  }

  it('pins the names each harness leaves untranslated', () => {
    expect(
      Object.fromEntries(
        PROFILES.map(([id, profile]) => [
          id,
          [...profile.untranslatedTools.keys()].toSorted((a, b) => a.localeCompare(b)),
        ]),
      ),
    ).toMatchSnapshot();
  });
});
