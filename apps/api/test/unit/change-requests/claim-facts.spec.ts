/* eslint-disable security/detect-non-literal-fs-filename -- temp-dir fixtures */
// The claims' fact resolver (verified-review-cycle 2.2, `structured-contract/claim-facts.ts`) on a
// worktree on disk: each kind's reads through the submit's reader under the claims' own cap — the
// subject, a setting's declaration (subject, then the settings registry under its own cap), a
// command's package.json chain and script entry, an area from the code map — and the cap kept
// apart from the evidence reads' budget both ways.

import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ClaimForFacts } from '../../../src/change-requests/core/structured-contract/claim-facts.js';
import {
  claimFactsOf,
  claimOutcomeOf,
  resolveClaimFacts,
  SETTINGS_REGISTRY_DIRS,
  withClaimFacts,
} from '../../../src/change-requests/core/structured-contract/claim-facts.js';
import {
  createSubmitReader,
  MAX_CITED_FILES,
  MAX_CLAIM_FILES,
} from '../../../src/change-requests/core/structured-contract/worktree-read.js';
import { compileAreaIndex } from '../../../src/governance/core/code-map-driven-governance/area-map.js';

let root: string;

async function write(relPath: string, content: string): Promise<void> {
  await mkdir(path.dirname(path.join(root, relPath)), { recursive: true });
  await writeFile(path.join(root, relPath), content);
}

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'claim-facts-'));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const REGISTRY = SETTINGS_REGISTRY_DIRS[0] ?? '';

function claim(
  partial: Partial<ClaimForFacts> & Pick<ClaimForFacts, 'kind' | 'expected'>,
): ClaimForFacts {
  return { id: 'k1', subject: { path: 'src/a.ts' }, locators: [], ...partial };
}

function reader() {
  return createSubmitReader(root).budget(MAX_CLAIM_FILES);
}

describe('resolveClaimFacts', () => {
  it("reads a claim's subject, absent or not", async () => {
    await write('src/a.ts', 'export const a = 1;\n');
    const facts = await resolveClaimFacts(
      [
        claim({ kind: 'exists', expected: true, subject: { path: 'src/a.ts', symbol: 'a' } }),
        claim({ id: 'k2', kind: 'exists', expected: true, subject: { path: 'src/gone.ts' } }),
      ],
      { reader: reader() },
    );
    expect(facts.inputs.files?.get('src/a.ts')).toEqual({
      read: 'ok',
      content: 'export const a = 1;\n',
    });
    expect(facts.inputs.files?.get('src/gone.ts')).toEqual({ read: 'absent' });
    expect(facts.needs.get('k2')).toEqual(['src/gone.ts']);
  });

  it("takes a setting's default from its subject when the subject declares it", async () => {
    await write(
      `${REGISTRY}/workflow.ts`,
      "export const A = defineSetting({\n  key: 'workflow.x',\n  default: 7_200_000,\n});\n",
    );
    const facts = await resolveClaimFacts(
      [
        claim({
          kind: 'setting',
          expected: 7_200_000,
          subject: { path: `${REGISTRY}/workflow.ts`, symbol: 'workflow.x' },
        }),
      ],
      { reader: reader() },
    );
    expect(facts.inputs.settings?.get('workflow.x')).toEqual({
      key: 'workflow.x',
      default: 7_200_000,
      at: { path: `${REGISTRY}/workflow.ts`, line: 3, text: 'default: 7_200_000,' },
    });
  });

  it('finds a setting in the registry when the subject only uses it, and says when the registry has no such key', async () => {
    await write('src/uses.ts', "read('review-and-ship.maxCycles');\n");
    await write(
      `${REGISTRY}/review-and-ship.ts`,
      "defineSetting({ key: 'review-and-ship.other', default: 1 });\n",
    );
    await write(
      `${REGISTRY}/review-limits.ts`,
      "defineSetting({ key: 'review-and-ship.maxCycles', default: 3 });\n",
    );
    const facts = await resolveClaimFacts(
      [
        claim({
          kind: 'setting',
          expected: 3,
          subject: { path: 'src/uses.ts', symbol: 'review-and-ship.maxCycles' },
        }),
        claim({
          id: 'k2',
          kind: 'setting',
          expected: 1,
          subject: { path: 'src/uses.ts', symbol: 'workflow.nope' },
        }),
      ],
      { reader: reader() },
    );
    expect(facts.inputs.settings?.get('review-and-ship.maxCycles')).toMatchObject({
      default: 3,
      at: { path: `${REGISTRY}/review-limits.ts`, line: 1 },
    });
    expect(facts.inputs.settings?.get('workflow.nope')).toEqual({
      key: 'workflow.nope',
      declared: false,
      searched: REGISTRY,
    });
  });

  it('leaves a setting unknown where the worktree has no registry', async () => {
    await write('src/uses.ts', "read('workflow.x');\n");
    const facts = await resolveClaimFacts(
      [
        claim({
          kind: 'setting',
          expected: 1,
          subject: { path: 'src/uses.ts', symbol: 'workflow.x' },
        }),
      ],
      { reader: reader() },
    );
    expect(facts.inputs.settings?.get('workflow.x')).toBe('unknown');
  });

  it("reads a command's package.json chain and the entry its script runs", async () => {
    await write('package.json', JSON.stringify({ scripts: { lint: 'eslint .' } }));
    await write(
      'apps/api/package.json',
      JSON.stringify({ scripts: { smoke: 'tsx scripts/smoke.ts' } }),
    );
    await write(
      'apps/api/scripts/smoke.ts',
      "const { values } = parseArgs({ options: { model: { type: 'string' } } });\n",
    );
    const command = claim({
      kind: 'command',
      expected: { script: 'smoke', flag: '--model' },
      subject: { path: 'apps/api/scripts/smoke.ts', symbol: 'smoke' },
    });
    const facts = await resolveClaimFacts([command], { reader: reader() });
    expect(facts.inputs.packageScripts?.get('apps/api/package.json')).toEqual({
      smoke: 'tsx scripts/smoke.ts',
    });
    expect(facts.inputs.packageScripts?.get('package.json')).toEqual({ lint: 'eslint .' });
    expect(facts.needs.get('k1')).toEqual([
      'apps/api/scripts/smoke.ts',
      'apps/api/scripts/package.json',
      'apps/api/package.json',
      'apps/package.json',
      'package.json',
    ]);
    expect(claimOutcomeOf(command, facts).outcome).toBe('holds');
    const wrong = { ...command, expected: { script: 'smoke', flag: '--harness' } };
    expect(
      claimOutcomeOf(wrong, await resolveClaimFacts([wrong], { reader: reader() })),
    ).toMatchObject({
      outcome: 'refuted',
      evidence: {
        path: 'apps/api/scripts/smoke.ts',
        found: '--harness is not among the flags it parses: --model',
      },
    });
  });

  it("gives an area claim the code map's areas, spec files included, and unknown with no map", async () => {
    await write('_rogo/policy.yaml', 'functionalArea: shared\n');
    await write('test/_rogo/policy.yaml', 'functionalArea: tests\n');
    await write('test/a.spec.ts', 'it("a", () => {});\n');
    const area = claim({ kind: 'area', expected: 'tests', subject: { path: 'test/new.spec.ts' } });
    const facts = await resolveClaimFacts([area], {
      reader: reader(),
      areaIndex: () => compileAreaIndex(root),
    });
    expect(facts.inputs.areas?.get('test/new.spec.ts')).toEqual({
      areas: ['tests'],
      policy: 'test/_rogo/policy.yaml',
    });
    // An area claim reads no file.
    expect(facts.needs.get('k1')).toBeUndefined();
    expect(claimOutcomeOf(area, facts).outcome).toBe('holds');
    const none = await resolveClaimFacts([area], {
      reader: reader(),
      areaIndex: () => Promise.resolve(null),
    });
    expect(none.inputs.areas?.get('test/new.spec.ts')).toBe('unknown');
  });

  it('reports a check the cap starved as the cap, not as a fact unknown', async () => {
    await write(
      'apps/api/package.json',
      JSON.stringify({ scripts: { smoke: 'tsx scripts/smoke.ts' } }),
    );
    await write(
      'apps/api/scripts/smoke.ts',
      "parseArgs({ options: { model: { type: 'string' } } });\n",
    );
    const command = claim({
      kind: 'command',
      expected: { script: 'smoke' },
      subject: { path: 'apps/api/scripts/smoke.ts' },
    });
    // A cap of one: the subject is read, its package.json chain is not.
    const facts = await resolveClaimFacts([command], {
      reader: createSubmitReader(root).budget(1),
    });
    expect(claimOutcomeOf(command, facts)).toEqual({
      outcome: 'unreadable',
      path: 'apps/api/scripts/package.json',
      why: 'over_file_cap',
    });
  });
});

describe("the claims' cap beside the evidence reads'", () => {
  it('neither crowds out nor is starved by the evidence reads, and shares what both read', async () => {
    const files = Array.from(
      { length: MAX_CITED_FILES + MAX_CLAIM_FILES + 1 },
      (_, i) => `src/f${String(i)}.ts`,
    );
    for (const file of files) await write(file, 'export {};\n');
    const evidence = createSubmitReader(root);
    // The evidence spends its whole budget first.
    const cited = await evidence.read(files.slice(0, MAX_CITED_FILES + 1));
    expect(cited.at(-1)?.notChecked).toBe('over_file_cap');
    // The claims still open their own MAX_CLAIM_FILES; one the evidence read is free.
    const claims = evidence.budget(MAX_CLAIM_FILES);
    const claimed = await claims.read([files[0] ?? '', ...files.slice(MAX_CITED_FILES)]);
    expect(claimed.filter((read) => read.content !== null)).toHaveLength(MAX_CLAIM_FILES + 1);
    expect(claimed.at(-1)?.notChecked).toBe('over_file_cap');
    // What the claims read is free to the evidence; the evidence's own refusals stay its own.
    expect(evidence.reads().size).toBe(MAX_CITED_FILES + 1);
    const [again] = await evidence.read([files[MAX_CITED_FILES + 1] ?? '']);
    expect(again?.content).toBe('export {};\n');
  });
});

describe('the gate context', () => {
  it('carries the facts on an object context, and nothing on anything else', async () => {
    const facts = await resolveClaimFacts([], { reader: reader() });
    expect(claimFactsOf(withClaimFacts({ a: 1 }, facts))).toBe(facts);
    expect(withClaimFacts(null, facts)).toBeNull();
    expect(claimFactsOf({ claimFacts: { inputs: {} } })).toBeUndefined();
  });
});
