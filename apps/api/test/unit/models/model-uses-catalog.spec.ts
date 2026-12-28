import { askDeclaration } from '../../../src/models/core/ask/declarations.js';
// The model-uses catalog (_plans/jev/jev-pilots-implementation.md 2.10, 2.14): one use per decide
// purpose, each taking System One only, then the review follow-up summary's Ask use on the text
// wires (CR-12), ids unique; its defaults per environment, each on entries
// the seed writes for that environment, and the re-seed's rule for one use
// (_plans/jev/jev-openrouter-and-fallback.md 0.2-0.4); and the Prisma adapter's per-process
// cache — 30 s, dropped on its own write, unknown rows ignored.

import type { PrismaClient } from '@prisma/client';
import { describe, expect, it, vi } from 'vitest';

import { SEED_MODEL_ENTRIES, seedModelEntries } from '../../../prisma/seed-agents.js';
import {
  DECIDE_PURPOSE_NAMES,
  decideUseId,
} from '../../../src/change-requests/core/decide/purposes.js';
import { askPurpose, askPurposeNames } from '../../../src/models/core/ask/purposes.js';
import { modelRefOf } from '../../../src/models/core/domain/providers/provider.js';
import {
  MODEL_USES,
  modelUse,
  modelUseDefaults,
  seedUseChange,
  TEXT_WIRES,
} from '../../../src/models/core/model-uses/catalog.js';
import { PrismaModelUses } from '../../../src/models/infrastructure/data/prisma/PrismaModelUses.js';
import { ASK_DEFAULT_MODEL } from '../../../src/platform/core/domain/settings/ask.js';

const DECIDE_USES = MODEL_USES.filter((u) => u.consumer === 'decide');

describe('the model-uses catalog', () => {
  it('registers every decide purpose, once, on System One — and no obligation judge', () => {
    expect(MODEL_USES.map((u) => u.id)).toEqual([
      ...DECIDE_PURPOSE_NAMES.map((p) => decideUseId(p)),
      'ask.evidence_summary',
      'ask.change_impact',
      'ask.similar_work',
      'ask.suggest_functional_areas',
      'ask.plan_fit_judge',
      'ask.review_follow_up_summary',
      'ask.repository_answer',
      'ask.ticket_triage',
    ]);
    expect(new Set(MODEL_USES.map((u) => u.id)).size).toBe(MODEL_USES.length);
    for (const use of MODEL_USES) {
      expect(use.label).not.toBe('');
      expect(use.description).not.toBe('');
    }
    for (const use of DECIDE_USES) expect(use.accepts).toEqual(['system_one']);
    expect(modelUse('decide.park_triage')?.label).toBe('Park triage');
    // Every Ask purpose is a use (dispatcher-keeps-work-moving 1.2), on the text wires.
    for (const purpose of askPurposeNames()) {
      expect(modelUse(`ask.${purpose}`)?.accepts, purpose).toEqual(
        askDeclaration(purpose)?.selection === 'assigned' ? [] : TEXT_WIRES,
      );
    }
  });

  it('says which uses a real step needs: the Ask purposes that gate work, never a decide use', () => {
    // 1.2, 1.5: Decide records only, so none is required while no purpose acts.
    for (const use of DECIDE_USES) expect(use.required, use.id).toBe(false);
    const required = MODEL_USES.filter((u) => u.required).map((u) => u.id);
    expect(required).toEqual([
      'ask.change_impact',
      'ask.similar_work',
      'ask.suggest_functional_areas',
    ]);
  });

  it('seeds no Ask use and names no model in code', () => {
    const defaults = modelUseDefaults();
    for (const use of MODEL_USES.filter((u) => u.consumer === 'ask')) {
      expect(defaults.get(use.id), use.id).toEqual({ entry: null, fallbacks: [] });
    }
    for (const purpose of ['change_impact', 'similar_work', 'suggest_functional_areas']) {
      expect(askPurpose(purpose).model, purpose).toBeUndefined();
    }
    // The model is configuration: `ask.defaultModel` (ROGO_ASK_MODEL), Claude by default.
    // No model in code: unset, a question goes to the agent the `ask` assignment names.
    expect(ASK_DEFAULT_MODEL.default).toBeNull();
  });

  it('registers the review follow-up summary as an Ask use on the text wires, with no default', () => {
    const use = modelUse('ask.review_follow_up_summary');
    expect(use).toMatchObject({ consumer: 'ask', label: 'Review follow-up summaries' });
    expect(use?.description).toContain('the finding itself is kept beneath it');
    expect(use?.accepts).toEqual(TEXT_WIRES);
    expect(use?.accepts).not.toContain('system_one');
    expect(modelUseDefaults().get('ask.review_follow_up_summary')).toEqual({
      entry: null,
      fallbacks: [],
    });
  });

  it('has no obligation judge use: the judge runs on GPT-6 Luna on the ChatGPT plan', () => {
    // The retired provider-backed row is removed by migration; subscription execution has no model use.
    expect(modelUse('ask.obligation_judge')).toBeNull();
  });
});

// The seed's entries and defaults, the same in every environment, production included
// (jev-openrouter-and-fallback 0.2, 0.3, 2.1, 2.3).
const TODAY_ENTRY_IDS = [
  '00000000-0000-4000-8000-000000000060',
  '00000000-0000-4000-8000-000000000050',
  '00000000-0000-4000-8000-000000000051',
  '00000000-0000-4000-8000-000000000070',
];
const OPENROUTER_DECISION_IDS = [
  '00000000-0000-4000-8000-000000000074',
  '00000000-0000-4000-8000-000000000075',
  '00000000-0000-4000-8000-000000000076',
];
const CHAIN = {
  entry: 'openrouter/typesafe/jev-1.13',
  fallbacks: ['openrouter/inception/mercury-decide', 'openrouter/upstage/solar-decide-flash'],
};

describe('the seed', () => {
  it("writes today's entries and the three OpenRouter decision entries", () => {
    const entries = seedModelEntries();
    expect(entries.map((e) => e.id)).toEqual([...TODAY_ENTRY_IDS, ...OPENROUTER_DECISION_IDS]);
    expect(entries.slice(0, SEED_MODEL_ENTRIES.length)).toEqual(SEED_MODEL_ENTRIES);
    expect(
      entries
        .filter((e) => OPENROUTER_DECISION_IDS.includes(e.id))
        .map((e) => [modelRefOf(e), e.wire, e.family, e.contextWindow, e.levels, e.preset]),
    ).toEqual([
      ['openrouter/typesafe/jev-1.13', 'system_one', 'jev', 32_000, [], null],
      ['openrouter/inception/mercury-decide', 'system_one', 'mercury', 65_536, [], null],
      ['openrouter/upstage/solar-decide-flash', 'system_one', 'solar', 524_288, [], null],
    ]);
  });

  it('starts every decide use on Jev through OpenRouter, Mercury then Solar after it', () => {
    const defaults = modelUseDefaults();
    expect([...defaults.keys()]).toEqual(MODEL_USES.map((u) => u.id));
    for (const use of DECIDE_USES) expect(defaults.get(use.id)).toEqual(CHAIN);
  });

  it('names in its defaults only entries it writes', () => {
    const seeded = new Set(seedModelEntries().map((e) => modelRefOf(e)));
    for (const target of modelUseDefaults().values()) {
      // A use with no default (an Ask use) names nothing to check.
      for (const ref of [...(target.entry === null ? [] : [target.entry]), ...target.fallbacks]) {
        expect(seeded.has(ref), ref).toBe(true);
      }
    }
  });
});

// A row only the seed ever set.
const seed = (entryId: string, fallbackEntryIds: string[]) => ({
  entryId,
  fallbackEntryIds,
  updatedBy: 'seed',
});

// The re-seed's rule for one use (0.4, 2.4): the entry and its fallbacks, in order.
describe('seedUseChange', () => {
  const target = { entryId: 'jev', fallbackEntryIds: ['mercury', 'solar'] };

  it('creates a row where none exists', () => {
    expect(seedUseChange(null, target)).toBe('create');
  });

  it('keeps a seed-owned row on the default', () => {
    expect(seedUseChange(seed('jev', ['mercury', 'solar']), target)).toBe('keep');
  });

  it('moves a seed-owned row on another entry, with its fallbacks', () => {
    expect(seedUseChange(seed('jev-direct', []), target)).toBe('move');
  });

  it('moves a seed-owned row whose fallbacks alone differ', () => {
    expect(seedUseChange(seed('jev', []), target)).toBe('move');
    expect(seedUseChange(seed('jev', ['solar', 'mercury']), target)).toBe('move');
    expect(seedUseChange(seed('jev', ['mercury']), target)).toBe('move');
  });

  it("never touches an operator's row, whatever its fallbacks", () => {
    expect(seedUseChange({ ...seed('other', ['x']), updatedBy: 'auth0|ada' }, target)).toBe('keep');
    expect(seedUseChange({ ...seed('jev', []), updatedBy: 'auth0|ada' }, target)).toBe('keep');
  });
});

function over(rows: { useId: string; entryId: string | null }[]) {
  let at = 0;
  const findMany = vi.fn(() =>
    Promise.resolve(
      rows.map((r) => ({
        ...r,
        fallbackEntryIds: [],
        updatedBy: 'seed',
        updatedAt: new Date(0),
      })),
    ),
  );
  const upsert = vi.fn(() => Promise.resolve({}));
  const prisma = { modelUse: { findMany, upsert } } as unknown as PrismaClient;
  const uses = new PrismaModelUses(prisma, {
    registry: { entryById: () => Promise.resolve(null) },
    now: () => at,
  });
  return { uses, findMany, upsert, advance: (ms: number) => (at += ms) };
}

describe('PrismaModelUses, cached per process', () => {
  it('reads the table once per 30 s, and again after its own write', async () => {
    const { uses, findMany, advance } = over([{ useId: 'decide.park_triage', entryId: 'e' }]);
    await uses.read('decide.park_triage');
    advance(29_999);
    await uses.read('decide.park_triage');
    expect(findMany).toHaveBeenCalledTimes(1);
    advance(1);
    await uses.read('decide.park_triage');
    expect(findMany).toHaveBeenCalledTimes(2);
    await uses.set('decide.park_triage', { entryId: null, fallbackEntryIds: [] }, 'auth0|ada');
    await uses.read('decide.park_triage');
    expect(findMany).toHaveBeenCalledTimes(3);
  });

  it('ignores a row for a use the catalog does not know', async () => {
    const { uses } = over([
      { useId: 'decide.park_triage', entryId: 'e' },
      { useId: 'decide.retired', entryId: 'e' },
    ]);
    expect(await uses.read('decide.retired')).toBeNull();
    expect((await uses.read('decide.park_triage'))?.entryId).toBe('e');
  });
});
