// The design triage's run tools (model-step-tools 9.5): `triage_floors` answers with the gate's own
// functions on the gate's own context (`computeRigorFloor`, `deriveRouting`,
// `deriveAssuranceLevel`), so the floor shown is the floor refused by; `area_files` lists an
// area's files with each folder's policy file, paged, in place of the inline read scope.

import type { CompiledArea, CompiledAreaIndex } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';

import { responseLimitOf } from '../../../../src/agent-execution/core/ports/session-tool-pager.js';
import {
  type SessionToolContext,
  ToolCallRefusedError,
} from '../../../../src/agent-execution/core/ports/session-tools.js';
import { bindEntry } from '../../../../src/agent-execution/core/run-tools/RunTools.port.js';
import { designTriageContract } from '../../../../src/change-requests/core/activities/design-triage/contract.js';
import { triageFloorsOf } from '../../../../src/change-requests/core/activities/design-triage/floors.js';
import type { DesignTriageGateContext } from '../../../../src/change-requests/core/activities/design-triage/gate.js';
import { computeRigorFloor } from '../../../../src/change-requests/core/activities/design-triage/gate.js';
import {
  areaFilesTool,
  triageFloorsTool,
} from '../../../../src/change-requests/features/agent-tools/triage.js';
import { areaFilesOf } from '../../../../src/governance/core/code-map-driven-governance/read-scope.js';

const CTX = {} as SessionToolContext;

function area(dir: string, id: string, rigor: 'minimal' | 'full' | null): CompiledArea {
  return {
    dir,
    areas: [id],
    area: id,
    coversSubfolders: true,
    name: id,
    purpose: 'fixture',
    features: [],
    sensitivity: 'normal',
    rigor,
    maturity: null,
    contractSurface: false,
    risk: null,
    parent: null,
    crossCutting: false,
    depth: dir === '' ? 0 : dir.split('/').length,
    sourceFile: dir === '' ? '_rogo/policy.yaml' : `${dir}/_rogo/policy.yaml`,
  };
}

function index(...areas: CompiledArea[]): CompiledAreaIndex {
  return {
    format: 'folders',
    areas,
    definitions: [],
    hubs: [],
    warnings: [],
    errors: [],
    hierarchyErrors: [],
  };
}

const INDEX = index(area('docs', 'project-docs', 'full'), area('src', 'arithmetic', null));

function ctx(over: Partial<DesignTriageGateContext> = {}): DesignTriageGateContext {
  return {
    areaIndex: INDEX,
    assessmentAreas: [
      { area: 'project-docs', role: 'primary' },
      { area: 'arithmetic', role: 'touched' },
    ],
    requirementIds: ['R1'],
    acceptedDecisionIds: [],
    knownAnalysisKinds: ['threat_model'],
    assuranceLevelPin: null,
    documentProfile: { schemaVersion: 1, profileDigest: 'x', warnings: [], entries: [] },
    ...over,
  };
}

describe('triage_floors', () => {
  it('shows the compiled readings and the area floor the gate enforces (CR-23: project-docs is full)', () => {
    const floors = triageFloorsOf(ctx(), { depth: 'minimal' });
    expect(floors.readings.readings).toEqual([
      { area: 'project-docs', rigor: 'full' },
      { area: 'arithmetic', rigor: null },
    ]);
    // The same value G3 refuses by.
    expect(computeRigorFloor(ctx())).toEqual({ rigor: 'full', areas: ['project-docs'] });
    expect(floors.floors).toMatchObject([{ rigor: 'full', rule: 'rigor_floor' }]);
    expect(floors.depthFloor).toBe('full');
    expect(floors.depth).toEqual({ asked: 'minimal', passes: false });
  });

  it('raises the floor from the draft’s own facts and hoists the level they lead to', () => {
    const plain = ctx({
      areaIndex: index(area('src', 'arithmetic', null)),
      assessmentAreas: [{ area: 'arithmetic', role: 'primary' }],
    });
    expect(triageFloorsOf(plain).depthFloor).toBeNull();
    const floors = triageFloorsOf(plain, {
      depth: 'minimal',
      risks: [{ kind: 'migration', location: 'prisma/schema.prisma' }],
      decisions: [{ title: 'Drop the column', reversibility: 'one_way' }],
    });
    expect(floors.floors.map((floor) => floor.rule)).toEqual([
      'migration_below_full',
      'one_way_below_full',
    ]);
    expect(floors.depth).toEqual({ asked: 'minimal', passes: false });
    expect(floors.assuranceLevel).toEqual({ level: 3, pinned: false });
    expect(floors.routing.rigorFloor).toBe('full');
    expect(triageFloorsOf(plain, {}).assuranceLevel).toEqual({ level: 2, pinned: false });
    expect(triageFloorsOf(ctx({ assuranceLevelPin: 1 })).assuranceLevel).toEqual({
      level: 1,
      pinned: true,
    });
  });

  it('is bound from the contract’s own step facts on its gate context', async () => {
    const facts = designTriageContract.stepFacts?.(ctx());
    if (facts?.triageFloors === undefined) throw new Error('design_triage hands no triageFloors');
    const answer = await bindEntry(triageFloorsTool, { triageFloors: facts.triageFloors }).handler(
      { depth: 'full' },
      CTX,
    );
    expect(answer).toMatchObject({ depthFloor: 'full', depth: { asked: 'full', passes: true } });
  });
});

const PATHS = [
  '_rogo/functional-area-list.yaml',
  'docs/_rogo/policy.yaml',
  'docs/guide.md',
  'docs/api/reference.md',
  'src/_rogo/policy.yaml',
  'src/index.ts',
  'src/index.js.map',
  'README.md',
];

describe('area_files', () => {
  it('lists an area’s files and the folders it covers with their policy files', () => {
    expect(areaFilesOf(INDEX, null, PATHS, { area: 'project-docs' })).toMatchObject({
      areas: ['project-docs'],
      unscoped: false,
      folders: [{ dir: 'docs', policy: 'docs/_rogo/policy.yaml', areas: ['project-docs'] }],
      files: ['docs/_rogo/policy.yaml', 'docs/api/reference.md', 'docs/guide.md'],
    });
  });

  it('defaults to the change request’s areas, narrows by prefix, and leaves build output out', () => {
    const listed = areaFilesOf(INDEX, { primary: 'arithmetic', touched: ['project-docs'] }, PATHS, {
      prefix: 'src',
    });
    expect(listed.areas).toEqual(['arithmetic', 'project-docs']);
    expect(listed.files).toEqual(['src/_rogo/policy.yaml', 'src/index.ts']);
    expect(listed.excluded.generated).toBe(1);
    expect(areaFilesOf(INDEX, null, PATHS, {}).unscoped).toBe(true);
  });

  it('pages the files under the run’s result ceiling, folders on every page', async () => {
    const many = Array.from({ length: 400 }, (_, i) => `docs/page-${String(i)}.md`);
    const handler = bindEntry(areaFilesTool, {
      areaFiles: (query) => Promise.resolve(areaFilesOf(INDEX, null, many, query)),
      responseLimit: responseLimitOf(2000),
    }).handler;
    const first = (await handler({ area: 'project-docs' }, CTX)) as {
      files: string[];
      next: string | null;
      totalFiles: number;
      folders: unknown[];
    };
    expect(first.totalFiles).toBe(400);
    expect(first.files.length).toBeLessThan(400);
    expect(first.folders).toHaveLength(1);
    expect(first.next).not.toBeNull();
    const second = (await handler({ area: 'project-docs', page: first.next }, CTX)) as {
      files: string[];
    };
    expect(second.files[0]).not.toBe(first.files[0]);
    await expect(handler({ area: 'project-docs', page: '999' }, CTX)).rejects.toBeInstanceOf(
      ToolCallRefusedError,
    );
  });
});
