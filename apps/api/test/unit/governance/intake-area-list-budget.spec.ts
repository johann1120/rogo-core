// The cr-intake analyst's list of functional areas stays inside the prompt-section budget
// (_plans/functional-areas/functional-area-hierarchy.md, step 4.4). The list names every
// functional area of each repository the work item reaches, and with the hierarchy a map holds
// hundreds of them. Nothing bounds it while it runs: the cr-intake prompt never passes through
// the section measure (`PROMPT_SECTION_BUDGET_BYTES`, model-agent.ts, which only logs), so this
// spec measures the repositories section the analyst is handed, for a 290-entry central list —
// synthetic, shaped like Rogo's list as Phase 3 stages it (shared at the root, 7 groupings, 49
// functional areas with folders, 233 leaves without) and heavier in every part than that list's
// averages. Rogo's live map against the same budget is code-map-rogo-real.spec.ts.
//
// Rogo's staged list renders to about 46 KB with this renderer; the synthetic one to about 55 KB.

import { describe, expect, it } from 'vitest';

import { intakeKind } from '../../../src/change-requests/core/cr-intake/kinds/registry.js';
import { buildIntakePrompt } from '../../../src/change-requests/core/cr-intake/prompt.js';
import { PROMPT_SECTION_BUDGET_BYTES } from '../../../src/change-requests/infrastructure/agents/execution/output-parsers.js';
import { compileAreaIndexFromFiles } from '../../../src/governance/core/code-map-driven-governance/area-map.js';
import { areaListLines } from '../../../src/governance/core/code-map-driven-governance/brief.js';
import { LEDGERLY, workItemOf } from '../../_helpers/cr-intake.js';

// ── a synthetic central list ───────────────────────────────────────────────

const WORDS = ['change', 'request', 'review', 'design', 'plan', 'agent', 'session', 'gate'];

// The words from `seed` on, joined by `separator` after `head`, until `length` characters.
function wordsFrom(head: string, separator: string, length: number, seed: number): string {
  let out = head;
  let i = seed;
  while (out.length < length) {
    out += `${out === '' ? '' : separator}${WORDS[i % WORDS.length] ?? 'x'}`;
    i += 1;
  }
  return out.slice(0, length);
}

// Exactly `length` characters of words, never ending on a space.
function phrase(length: number, seed: number): string {
  const cut = wordsFrom('', ' ', length, seed);
  return cut.endsWith(' ') ? `${cut.slice(0, -1)}s` : cut;
}

// A kebab-case id of exactly `length` characters, unique by its `n<k>` head.
function idOf(length: number, k: number): string {
  const id = wordsFrom(`n${String(k)}`, '-', length, k);
  return id.endsWith('-') ? `${id.slice(0, -1)}x` : id;
}

interface Entry {
  id: string;
  name: string;
  purpose: string;
  parent?: string;
  crossCutting?: boolean;
}

// Staged averages (depth 0 / 1 / 2): ids 18 / 17 / 22 characters, names 20 / 18 / 66,
// purposes 160 / 220, 7 folders per functional area at depth 1 (139 characters of the five
// shown). Here: ids 24 / 22 / 26, names 24 / 22 / 80, purposes 200 / 260, 7 folders of 32.
function syntheticMap(): { files: string[]; texts: Map<string, string>; entries: Entry[] } {
  const entries: Entry[] = [
    { id: 'shared', name: 'Shared code', purpose: phrase(300, 0), crossCutting: true },
  ];
  const texts = new Map<string, string>([['_rogo/policy.yaml', 'functionalAreas: [shared]\n']]);
  let k = 0;
  let leaves = 233;
  for (let g = 0; g < 7; g++) {
    const grouping = idOf(24, k++);
    entries.push({ id: grouping, name: phrase(24, g), purpose: phrase(200, g) });
    for (let a = 0; a < 7; a++) {
      const area = idOf(22, k++);
      // One subtree is cross-cutting, the way observability's is.
      const crossCutting = g === 6 && a === 6;
      entries.push({
        id: area,
        name: phrase(22, a),
        purpose: phrase(260, a),
        parent: grouping,
        ...(crossCutting && { crossCutting }),
      });
      for (let f = 0; f < 7; f++) {
        const dir = `src/${idOf(13, k)}/part-${String(f)}`.padEnd(32, 'x');
        texts.set(`${dir}/_rogo/policy.yaml`, `functionalAreas: [${area}]\n`);
      }
      const own = Math.min(leaves, g * 7 + a < 37 ? 5 : 4);
      leaves -= own;
      for (let l = 0; l < own; l++) {
        entries.push({
          id: idOf(26, k++),
          name: phrase(80, l),
          purpose: phrase(80, l),
          parent: area,
          ...(crossCutting && { crossCutting }),
        });
      }
    }
  }
  // JSON is YAML: the compiler reads it as the central list it is.
  texts.set('_rogo/functional-area-list.yaml', JSON.stringify({ functionalAreas: entries }));
  return { files: [...texts.keys()], texts, entries };
}

// ── what the analyst is handed ─────────────────────────────────────────────

// The `## Its repositories` section of the first message, for one repository carrying `lines`.
function repositoriesSection(lines: string[]): string {
  const workItem = workItemOf('request');
  const { first } = buildIntakePrompt({
    base: 'You are the intake analyst.\n',
    kindSection: intakeKind('request').promptSection(workItem),
    workItem,
    doneWhen: workItem.doneWhen,
    checkouts: [
      {
        repositoryId: LEDGERLY,
        name: 'ledgerly',
        path: '/data/worktrees/cr-intake/i-1/ledgerly',
        sha: 'a'.repeat(40),
        areaLines: lines,
        instructions: [],
      },
    ],
    carried: [],
    existing: [],
    similarWorkItems: [],
    similarChangeRequests: [],
    epicPlan: null,
  });
  const start = first.indexOf('## Its repositories');
  const end = first.indexOf('\n## ', start + 1);
  return end === -1 ? first.slice(start) : first.slice(start, end);
}

function bytes(text: string): number {
  return Buffer.byteLength(text, 'utf8');
}

describe("the cr-intake analyst's list of functional areas, against the section budget", () => {
  it('a 290-entry central list renders under it, every entry once, the third level by name', async () => {
    const { files, texts, entries } = syntheticMap();
    expect(entries).toHaveLength(290);
    const index = await compileAreaIndexFromFiles(files, (path) =>
      Promise.resolve(texts.get(path) ?? null),
    );
    expect(index.format).toBe('central');
    expect(index.errors).toEqual([]);

    const lines = areaListLines(index);
    expect(lines).toHaveLength(290);
    const leaf = entries.at(-1);
    expect(lines).toContain(`    - \`${leaf?.id ?? ''}\` — ${leaf?.name ?? ''} [cross-cutting]`);

    const section = repositoriesSection(lines);
    expect(section).toContain(lines.join('\n'));
    expect(bytes(section)).toBeGreaterThan(50 * 1024);
    expect(bytes(section)).toBeLessThan(PROMPT_SECTION_BUDGET_BYTES);
  });
});
