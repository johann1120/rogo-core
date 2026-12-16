// Code-map compiler: nested `_rogo/policy.yaml` files → one flat index.
// A policy file governs the folder it sits in and everything under it.
// Broken files become warnings, never throws.

/* eslint-disable security/detect-non-literal-fs-filename -- temp-dir fixtures */

import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { compileAreaIndex } from '../../../src/governance/core/code-map-driven-governance/area-map.js';

async function repo(): Promise<string> {
  return mkdtemp(path.join(tmpdir(), 'area-map-'));
}

async function policy(root: string, dir: string, yaml: string): Promise<void> {
  const target = path.join(root, dir, '_rogo');
  await mkdir(target, { recursive: true });
  await writeFile(path.join(target, 'policy.yaml'), yaml, 'utf8');
}

describe('compileAreaIndex', () => {
  it('no policy files → empty index, no warnings', async () => {
    const root = await repo();
    // `none` is the only permissive no-map state (format per Phase 2).
    expect(await compileAreaIndex(root)).toEqual({
      format: 'none',
      areas: [],
      definitions: [],
      hubs: [],
      warnings: [],
      errors: [],
      hierarchyErrors: [],
    });
  });

  it('compiles nested folders shallowest-first, with the governing directory', async () => {
    const root = await repo();
    await policy(root, '.', 'functionalArea: app\nname: App\npurpose: Everything.\n');
    await policy(
      root,
      'src',
      'functionalArea: core\nname: Core\npurpose: The core.\nfeatures:\n  - Adding numbers\n',
    );

    const index = await compileAreaIndex(root);
    expect(index.warnings).toEqual([]);
    expect(index.areas.map((entry) => entry.dir)).toEqual(['', 'src']);
    expect(index.areas[1]).toMatchObject({
      area: 'core',
      dir: 'src',
      sourceFile: 'src/_rogo/policy.yaml',
      features: ['Adding numbers'],
    });
  });

  // A folder's location IS its scope, so everything it does not declare comes
  // from the nearest ancestor folder that did.
  it('inherits every undeclared field from the nearest ancestor folder', async () => {
    const root = await repo();
    await policy(
      root,
      '.',
      'functionalArea: app\nname: App\npurpose: Root.\nrisk: high\nrigor: minimal\nmaturity: mature\n',
    );
    await policy(root, 'src', 'functionalArea: mid\nname: Mid\npurpose: Mid.\nrigor: full\n');
    await policy(root, 'src/deep', 'purpose: Leaf.\n');

    const index = await compileAreaIndex(root);
    const byDir = new Map(index.areas.map((entry) => [entry.dir, entry]));
    expect(byDir.get('src')).toMatchObject({ risk: 'high', rigor: 'full', maturity: 'mature' });
    // No `functionalArea` of its own — it joins the area above it.
    expect(byDir.get('src/deep')).toMatchObject({
      area: 'mid',
      risk: 'high',
      rigor: 'full',
      maturity: 'mature',
    });
  });

  // "Invoicing" spanning server/ and web/ is the normal case: a second folder
  // naming an area JOINS it and takes the definition from the folder that
  // defined it, so the picker and the read scope see one area, two folders.
  it('a folder naming an area already defined elsewhere JOINS it silently, taking its definition', async () => {
    const root = await repo();
    await policy(
      root,
      'server/clients',
      'functionalArea: clients\nname: Clients\npurpose: Who gets billed.\nfeatures:\n  - Adding a client\n',
    );
    await policy(root, 'src/clients', 'functionalArea: clients\nrisk: high\n');

    const index = await compileAreaIndex(root);
    expect(index.warnings).toEqual([]);
    expect(index.areas.map((entry) => entry.area)).toEqual(['clients', 'clients']);
    // The area's definition has one source; the folder's own labels stay its own.
    expect(index.areas[1]).toMatchObject({
      dir: 'src/clients',
      name: 'Clients',
      purpose: 'Who gets billed.',
      features: ['Adding a client'],
      risk: 'high',
    });
  });

  it('a joining folder carrying its own definition is a warning, and the first definition stands', async () => {
    const root = await repo();
    await policy(root, 'a', 'functionalArea: dup\nname: A\npurpose: First.\n');
    await policy(root, 'b', 'functionalArea: dup\nname: B\npurpose: Second.\n');

    const index = await compileAreaIndex(root);
    expect(index.areas.map((entry) => entry.area)).toEqual(['dup', 'dup']);
    expect(index.areas[1]).toMatchObject({ dir: 'b', name: 'A', purpose: 'First.' });
    expect(index.warnings.join('\n')).toContain('already defined in a/_rogo/policy.yaml');
  });

  it('reports bad yaml and schema violations as warnings, never throws', async () => {
    const root = await repo();
    await policy(root, 'c', 'functionalArea: [broken');
    await policy(root, 'd', 'functionalArea: Not Kebab\nname: D\npurpose: Bad id.\n');
    await policy(root, 'e', 'functionalArea: fine\nname: E\npurpose: Fine.\n');

    const index = await compileAreaIndex(root);
    expect(index.areas.map((entry) => entry.area)).toEqual(['fine']);
    expect(index.warnings.join('\n')).toContain('invalid YAML');
    expect(index.warnings.join('\n')).toContain('schema invalid');
  });

  it('an empty policy file is a folder with nothing to say, not a fault', async () => {
    const root = await repo();
    await policy(root, '.', '');

    const index = await compileAreaIndex(root);
    expect(index.areas).toEqual([]);
    expect(index.warnings).toEqual([]);
  });

  it('never descends into _rogo itself (change-requests do not produce areas)', async () => {
    const root = await repo();
    const nested = path.join(root, '_rogo/change-requests/CR-1-x/_rogo');
    await mkdir(nested, { recursive: true });
    await writeFile(
      path.join(nested, 'policy.yaml'),
      'functionalArea: ghost\nname: G\npurpose: No.\n',
      'utf8',
    );

    const index = await compileAreaIndex(root);
    expect(index.areas).toEqual([]);
  });
});

// ── the area tree (code-map Phase 2.2) ─────────────────────────────────────

describe('compileAreaIndex — declared parent tree', () => {
  it('computes depth from the declared parent, not the directory layout', async () => {
    const root = await repo();
    await policy(root, 'a', 'functionalArea: invoicing\nname: Invoicing\npurpose: Bills.\n');
    await policy(
      root,
      'b',
      'functionalArea: invoice-pdf\nname: PDF\npurpose: Rendering.\nparent: invoicing\n',
    );

    const index = await compileAreaIndex(root);
    const byArea = new Map(index.areas.map((entry) => [entry.area, entry]));
    expect(byArea.get('invoicing')?.depth).toBe(0);
    expect(byArea.get('invoice-pdf')?.depth).toBe(1);
    expect(index.warnings).toEqual([]);
  });

  // A bad parent must not HIDE the area — the picker would silently lose it.
  it('a parent naming an unknown area is demoted to top-level, with a warning', async () => {
    const root = await repo();
    await policy(root, 'a', 'functionalArea: orphan\nname: O\npurpose: P.\nparent: nowhere\n');

    const index = await compileAreaIndex(root);
    expect(index.areas[0]).toMatchObject({ area: 'orphan', parent: null, depth: 0 });
    expect(index.warnings[0]).toContain('parent "nowhere" is not a declared area');
  });

  it('a parent cycle is demoted to top-level rather than looping', async () => {
    const root = await repo();
    await policy(root, 'a', 'functionalArea: one\nname: One\npurpose: P.\nparent: two\n');
    await policy(root, 'b', 'functionalArea: two\nname: Two\npurpose: P.\nparent: one\n');

    const index = await compileAreaIndex(root);
    expect(index.areas.every((entry) => entry.depth === 0)).toBe(true);
    expect(index.warnings.join('\n')).toContain('parent cycle');
  });
});

// ── floors (code-map Phase 2.3) ────────────────────────────────────────────

describe('compileAreaIndex — floor inheritance', () => {
  it('a child may make an inherited floor STRICTER', async () => {
    const root = await repo();
    await policy(root, '.', 'functionalArea: app\nname: App\npurpose: Root.\nrigor: minimal\n');
    await policy(
      root,
      'src',
      'functionalArea: engine\nname: Engine\npurpose: Engine.\nrigor: full\nsensitivity: critical\n',
    );

    const index = await compileAreaIndex(root);
    const byDir = new Map(index.areas.map((entry) => [entry.dir, entry]));
    expect(byDir.get('src')).toMatchObject({ rigor: 'full', sensitivity: 'critical' });
    expect(index.errors).toEqual([]);
  });

  // R4.3: otherwise a nested folder is a silent way out of a constraint
  // somebody declared on purpose.
  it('a child LOOSENING an inherited floor is an error, and the floor stands', async () => {
    const root = await repo();
    await policy(root, '.', 'functionalArea: app\nname: App\npurpose: Root.\nrigor: full\n');
    await policy(
      root,
      'src',
      'functionalArea: engine\nname: Engine\npurpose: Engine.\nrigor: minimal\n',
    );

    const index = await compileAreaIndex(root);
    const byDir = new Map(index.areas.map((entry) => [entry.dir, entry]));
    expect(byDir.get('src')?.rigor).toBe('full');
    expect(index.errors).toHaveLength(1);
    expect(index.errors[0]).toContain('rigor "minimal" is looser than the inherited floor "full"');
    // Never a throw — the compile still produces a usable index (R3.5).
    expect(index.areas.map((entry) => entry.area)).toEqual(['app', 'engine']);
  });

  it('sensitivity is a floor too — a child cannot unlock protected code', async () => {
    const root = await repo();
    await policy(
      root,
      '.',
      'functionalArea: app\nname: App\npurpose: Root.\nsensitivity: critical\n',
    );
    await policy(root, 'src', 'sensitivity: normal\n');

    const index = await compileAreaIndex(root);
    const byDir = new Map(index.areas.map((entry) => [entry.dir, entry]));
    expect(byDir.get('src')?.sensitivity).toBe('critical');
    expect(index.errors[0]).toContain('sensitivity "normal" is looser than the inherited floor');
  });

  it('setting a floor where no ancestor declared one is fine', async () => {
    const root = await repo();
    await policy(root, '.', 'functionalArea: app\nname: App\npurpose: Root.\n');
    await policy(
      root,
      'src',
      'functionalArea: engine\nname: Engine\npurpose: Engine.\nrigor: minimal\n',
    );

    const index = await compileAreaIndex(root);
    const byDir = new Map(index.areas.map((entry) => [entry.dir, entry]));
    expect(byDir.get('')?.rigor).toBeNull();
    expect(byDir.get('src')?.rigor).toBe('minimal');
    expect(index.errors).toEqual([]);
  });

  // `maturity`, `contractSurface` and `risk` describe the code rather than
  // binding the process, so a nested folder may set any value.
  it('the overridable labels may be changed in either direction', async () => {
    const root = await repo();
    await policy(
      root,
      '.',
      'functionalArea: app\nname: App\npurpose: Root.\nrisk: high\ncontractSurface: true\n',
    );
    await policy(root, 'src', 'risk: low\ncontractSurface: false\n');

    const index = await compileAreaIndex(root);
    const byDir = new Map(index.areas.map((entry) => [entry.dir, entry]));
    expect(byDir.get('src')).toMatchObject({ risk: 'low', contractSurface: false });
    expect(index.errors).toEqual([]);
  });
});
