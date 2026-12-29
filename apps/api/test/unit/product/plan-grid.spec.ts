import { type PlanGrid, type PlanProblem, planGridSchema } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';
import { type ParsedPlan, parsePlanGrid } from '../../../src/product/core/work/plan-grid.js';
import {
  checkPlanGrid,
  type PlanRulesContext,
} from '../../../src/product/core/work/plan-grid-rules.js';
import {
  canonicalRogoText,
  PLAN_DIGEST_VERSION,
  planDigest,
} from '../../../src/product/core/work/plan-text.js';
import { AREA, CONTEXT, fixture, OPEN, PLAN, REPO } from './plan-grid.fixture.js';

const codes = (problems: readonly PlanProblem[]) => problems.map((problem) => problem.code);
const parsed = () => parsePlanGrid(PLAN);
const item = (grid: PlanGrid, ref = 'W1') => {
  const found = grid.workItems.find((row) => row.ref === ref);
  if (found === undefined) throw new Error(`Missing ${ref}`);
  return found;
};
const area = (grid: PlanGrid, ref = 'A2') => {
  const found = grid.areas.find((row) => row.ref === ref);
  if (found === undefined) throw new Error(`Missing ${ref}`);
  return found;
};
const phase = (grid: PlanGrid) => {
  const found = grid.phases[0];
  if (found === undefined) throw new Error('Missing phase');
  return found;
};
const dependencyOn =
  (on: string, why = 'reason') =>
  (grid: PlanGrid) => {
    item(grid).dependsOn = [{ on: { ref: on }, why, phaseId: 'P1' }];
  };
function changed(change: (grid: PlanGrid) => void): ParsedPlan {
  const result = parsed();
  change(result.grid);
  return result;
}
const checked = (change: (grid: PlanGrid) => void, context: PlanRulesContext = CONTEXT) =>
  checkPlanGrid(changed(change), context);
const errors = (change: (grid: PlanGrid) => void, context: PlanRulesContext = CONTEXT) =>
  codes(checked(change, context).errors);
const problems = (text: string) => codes(parsePlanGrid(text).problems);

describe('native standalone plan sections', () => {
  it('parses a native grid and passes its wire schema and rules', () => {
    expect(parsed().problems).toEqual([]);
    expect(planGridSchema.safeParse(parsed().grid).success).toBe(true);
    expect(checkPlanGrid(parsed(), CONTEXT)).toMatchObject({ errors: [], warnings: [] });
    expect(parsed().grid.formatVersion).toBe(2);
  });
  it('reads existing identities, proposed parents and descriptions independently from work', () => {
    expect(parsed().grid.areas).toEqual([
      { ref: 'A1', title: 'Billing exports', areaId: AREA, parentRef: null, description: null },
      {
        ref: 'A2',
        title: 'Refund audit',
        areaId: null,
        parentRef: 'A1',
        description:
          'Every refund leaves an audit line an auditor can follow. Risk: the audit table grows with refunds.',
      },
    ]);
  });
  it('writes each work item once with the complete normalized product area set', () => {
    const grid = parsed().grid;
    expect(grid.workItems).toHaveLength(3);
    expect(item(grid).productAreaRefs).toEqual(['A1', 'A2']);
    expect(item(grid).functionalAreas).toEqual(['invoicing']);
    expect(grid.phases.map((phase) => [phase.id, phase.workItemRef, phase.area])).toEqual([
      ['P1', 'W1', 'invoicing'],
      ['P2', 'W1', 'invoicing'],
      ['P3', 'W2', 'refunds'],
      ['P4', 'W3', 'invoicing'],
    ]);
  });
  it('preserves all kind fields, multiline criteria, and composed phase guidance', () => {
    const grid = parsed().grid;
    expect(item(grid).fields).toEqual({
      requestType: 'feature',
      why: "Accounting asks for the month's invoices every month.",
    });
    expect(item(grid, 'W2').fields).toEqual({
      severity: 'high',
      environment: 'Production, eu-west',
      expected: 'Every refund writes one audit line.',
    });
    expect(item(grid, 'W2').acceptanceCriteria[0]?.text).toContain('it was exported in.');
    expect(item(grid, 'W3').fields).toEqual({
      category: 'code',
      cost: 'Every currency fix is made twice.',
    });
    expect(item(grid).guidance).toContain('**P2 — Export from the list** — delivers DW2');
    expect(item(grid).guidance).not.toContain('Run rules');
  });
  it('supports an explicit Uncategorized item and keeps functional areas distinct', () => {
    const result = parsePlanGrid(
      PLAN.replace('Product areas: A1, A2, A1', 'Product areas: none').replace(
        'Functional areas: invoicing',
        'Functional areas: invoicing, ★ payments',
      ),
    );
    expect(result.problems).toEqual([]);
    expect(item(result.grid).productAreaRefs).toEqual([]);
    expect(item(result.grid).newFunctionalAreas).toEqual(['payments']);
  });
  it('parses qualified existing and proposed functional alignment', () => {
    const text = PLAN.replace(
      'Parent: A1',
      `Parent: A1\nNew functional area: ${REPO} · audit-lines\nPurpose: Record every refund.`,
    );
    expect(parsePlanGrid(text).grid.areas[1]?.newFunctionalArea).toEqual({
      repositoryId: REPO,
      functionalAreaId: 'audit-lines',
      purpose: 'Record every refund.',
    });
    expect(
      parsePlanGrid(PLAN.replace('Parent: A1', `Parent: A1\nMapping: ${REPO} · invoicing`)).grid
        .areas[1]?.mapping,
    ).toEqual({ repositoryId: REPO, functionalAreaId: 'invoicing' });
  });
  it.each([
    ['Rogo format: 2', 'Rogo format: 1', 'unsupported_format'],
    ['Rogo: ledgerly · Ledgerly · ledgerly-web · local', 'Rogo: ledgerly', 'no_header'],
    ['| Functional area |', '| Feature |', 'grid_columns'],
    ['| P1 | W1 Export invoices as CSV', '| ??? | W1 Export invoices as CSV', 'grid_row'],
    ['Product areas: A1, A2, A1', 'Product areas: ???', 'item_section'],
    ['Area: new', 'Area: ???', 'area_section'],
    ['Parent: A1', 'Parent: ???', 'area_section'],
    ['### Done when', '### Mystery', 'unknown_heading'],
    ['- AC1 The export table', '- The export table', 'criterion_line'],
    ['Covers: AC1', 'Covers: nonsense', 'phase_section'],
    ['Type: Feature', 'Mystery: value', 'item_section'],
  ])('reports malformed %s', (from, to, code) => {
    expect(problems(PLAN.replace(from, to))).toContain(code);
  });
  it('refuses v1 rather than interpreting old feature ownership', () => {
    const legacy = parsePlanGrid(fixture('two-features.md'));
    expect(codes(legacy.problems)).toContain('unsupported_format');
    expect(legacy.grid.workItems).toEqual([]);
    expect(legacy.grid.areas).toEqual([]);
  });
  it('refuses ignored mapping segments rather than filing a truncated identity', () => {
    expect(
      problems(PLAN.replace('Parent: A1', `Parent: A1\nMapping: ${REPO} · invoicing · ignored`)),
    ).toContain('area_section');
  });
  it('reports duplicate area, item and phase definitions', () => {
    expect(problems(`${PLAN}\n## Product area A2 — Copy\nArea: new\nParent: none`)).toContain(
      'area_section',
    );
    expect(
      problems(`${PLAN}\n## Work item W1 — Copy\nKind: request\nProduct areas: none`),
    ).toContain('item_section');
    expect(problems(PLAN.replace('### Phase P2', '### Phase P1'))).toContain('phase_section');
  });
  it('reports missing and misplaced phase sections', () => {
    expect(problems(PLAN.replace('### Phase P1', '### Phase P9'))).toContain('missing_section');
    expect(problems(PLAN.replace('| P1 | W1', '| P1 | W2'))).toContain('misplaced');
  });
});

describe('product area hierarchy and one alignment policy', () => {
  it('never splits from multiple product links or many functional areas alone', () => {
    const result = checked((grid) => {
      item(grid).productAreaRefs = ['A1', 'A2', AREA];
      item(grid).functionalAreas = ['invoicing', 'auth', 'reports'];
    });
    expect(result.errors).toEqual([]);
    expect(result.warnings).toEqual([]);
  });
  it('rejects foreign links and unknown parents', () => {
    expect(
      errors((grid) => {
        item(grid).productAreaRefs = ['A9'];
      }),
    ).toContain('unknown_product_area');
    expect(
      errors((grid) => {
        area(grid).parentRef = 'A9';
      }),
    ).toContain('invalid_area_parent');
    expect(
      errors((grid) => {
        area(grid, 'A1').areaId = OPEN;
      }),
    ).toContain('unknown_product_area');
  });
  it('rejects parent cycles and existing-area reparenting without changing content', () => {
    expect(
      errors((grid) => {
        area(grid).parentRef = 'A2';
      }),
    ).toContain('area_parent_cycle');
    expect(
      errors((grid) => {
        area(grid, 'A1').parentRef = 'A2';
      }),
    ).toContain('invalid_area_parent');
  });
  it('permits arbitrary custom depth below N', () => {
    expect(
      errors((grid) => {
        grid.areas.push({
          ref: 'A3',
          title: 'Deep',
          areaId: null,
          parentRef: 'A2',
          description: null,
        });
        item(grid).productAreaRefs.push('A3');
      }),
    ).toEqual([]);
  });
  it('requires alignment at newly enforced depths', () => {
    const context = structuredClone(CONTEXT);
    context.synchronization.enforcedDepth = 2;
    expect(codes(checkPlanGrid(parsed(), context).errors)).toContain('area_alignment');
  });
  it('checks explicit repositories, published maps and functional parents', () => {
    const align = (grid: PlanGrid) => {
      area(grid).mapping = { repositoryId: REPO, functionalAreaId: 'refunds' };
    };
    const context = structuredClone(CONTEXT);
    context.synchronization.enforcedDepth = 2;
    expect(errors(align, context)).toContain('area_alignment');
    context.synchronization.repositoryIds = [];
    expect(errors(align, context)).toContain('area_alignment');
    context.synchronization.repositoryIds = [REPO];
    context.synchronization.repositoryMaps = [];
    expect(errors(align, context)).toContain('area_alignment');
  });
  it('validates proposed parent/child definitions in dependency order without mutating captured facts', () => {
    const context = structuredClone(CONTEXT);
    context.synchronization.enforcedDepth = 3;
    const before = structuredClone(context);
    expect(
      errors((grid) => {
        area(grid).newFunctionalArea = {
          repositoryId: REPO,
          functionalAreaId: 'audit-lines',
          purpose: 'Audit refunds.',
        };
        grid.areas.unshift({
          ref: 'A3',
          title: 'Entries',
          areaId: null,
          parentRef: 'A2',
          description: null,
          newFunctionalArea: { repositoryId: REPO, purpose: 'Read audit entries.' },
        });
      }, context),
    ).toEqual([]);
    expect(context).toEqual(before);
  });
  it('checks reuse against the existing product parent and preserves aliases for new children', () => {
    expect(
      errors((grid) => {
        area(grid).mapping = { repositoryId: REPO, functionalAreaId: 'invoicing' };
      }),
    ).toContain('area_alignment');
    const context = structuredClone(CONTEXT);
    context.synchronization.enforcedDepth = 2;
    expect(
      errors((grid) => {
        area(grid).parentRef = null;
        area(grid).mapping = { repositoryId: REPO, functionalAreaId: 'invoicing' };
        grid.areas.push({
          ref: 'A3',
          title: 'Entries',
          areaId: null,
          parentRef: 'A2',
          description: null,
          newFunctionalArea: { repositoryId: REPO, purpose: 'Read billing entries.' },
        });
      }, context),
    ).toEqual([]);
  });
  it('accepts functional areas published by the filing without assigning map creation to the work CR', () => {
    const result = checked((grid) => {
      area(grid).newFunctionalArea = {
        repositoryId: REPO,
        functionalAreaId: 'audit-lines',
        purpose: 'Audit refunds.',
      };
      item(grid).functionalAreas.push('audit-lines');
      item(grid).newFunctionalAreas.push('audit-lines');
    });
    expect(result.errors).toEqual([]);
    expect(result.warnings).toEqual([]);
  });
  it('rejects invalid mapped definitions before filing, including name and purpose bounds', () => {
    expect(
      errors((grid) => {
        area(grid).title = 'x'.repeat(121);
        area(grid).newFunctionalArea = { repositoryId: REPO, purpose: 'Audit.' };
      }),
    ).toContain('area_alignment');
    expect(
      errors((grid) => {
        area(grid).newFunctionalArea = { repositoryId: REPO, purpose: '' };
      }),
    ).toContain('area_alignment');
  });
});

describe('preserved kind, criteria, functional-area and dependency rules', () => {
  it.each(['epic', 'unknown'])('refuses kind %s', (kind) => {
    expect(
      errors((grid) => {
        item(grid).kind = kind;
      }),
    ).toContain('kind_not_filed');
  });
  it('validates kind-specific input through the work input owner', () => {
    expect(
      errors((grid) => {
        item(grid, 'W2').fields['severity'] = 'volcanic';
      }),
    ).toContain('invalid_field');
  });
  it('keeps criteria and guidance requirements', () => {
    expect(
      errors((grid) => {
        item(grid).acceptanceCriteria = [];
      }),
    ).toContain('no_done_when');
    expect(
      errors((grid) => {
        phase(grid).criteria = ['AC9'];
      }),
    ).toContain('unknown_criterion');
    expect(
      errors((grid) => {
        for (const phase of grid.phases.filter((row) => row.workItemRef === 'W1')) phase.body = '';
      }),
    ).toContain('no_guidance');
    expect(
      codes(
        checked((grid) => {
          phase(grid).criteria = [];
        }).warnings,
      ),
    ).toContain('phase_too_small');
  });
  it('keeps each phase in one item and each item consecutive', () => {
    expect(
      errors((grid) => {
        grid.phases.push({ ...phase(grid), workItemRef: 'W2' });
      }),
    ).toContain('phase_in_two_items');
    expect(
      errors((grid) => {
        item(grid).phaseIds = ['P1', 'P3'];
      }),
    ).toContain('phases_not_consecutive');
  });
  it('keeps repository functional-area validation separate', () => {
    expect(
      errors((grid) => {
        item(grid).functionalAreas = ['payments'];
      }),
    ).toContain('unknown_area');
    expect(
      errors((grid) => {
        item(grid).newFunctionalAreas = ['invoicing'];
      }),
    ).toContain('new_area_exists');
    expect(
      codes(
        checked((grid) => {
          item(grid).functionalAreas.push('payments');
          item(grid).newFunctionalAreas = ['payments'];
        }).warnings,
      ),
    ).toContain('new_area');
  });
  it('resolves grid and customer dependencies with stable ids and one edge per pair', () => {
    const result = checkPlanGrid(parsed(), CONTEXT);
    expect(result.edges).toEqual([
      {
        later: 'W3',
        earlier: { workItemId: OPEN },
        why: 'the old formatter is retired there first',
      },
      { later: 'W2', earlier: { ref: 'W1' }, why: 'the audit line names the export batch' },
    ]);
    expect(
      checked((grid) => {
        item(grid, 'W2').dependsOn.push({
          on: { ref: 'W1' },
          why: 'additional reason',
          phaseId: 'P3',
        });
      }).edges.filter((edge) => edge.later === 'W2'),
    ).toHaveLength(1);
  });
  it('refuses missing, unexplained, self, cyclic and later dependencies', () => {
    expect(errors(dependencyOn('W9'))).toContain('unknown_dependency');
    expect(errors(dependencyOn('W2', ''))).toContain('dependency_without_why');
    expect(errors(dependencyOn('W1'))).toContain('dependency_cycle');
    expect(errors(dependencyOn('W2'))).toContain('dependency_cycle');
    expect(errors(dependencyOn('W3'))).toContain('dependency_on_later_item');
  });
  it('accepts only current fit overrides with known targets and a reason', () => {
    expect(
      errors((grid) => {
        grid.overrides = [
          {
            on: { kind: 'area', ref: 'A2' },
            finding: 'fit_duplicate_of',
            reason: 'Separate audience.',
          },
        ];
      }),
    ).toEqual([]);
    expect(
      errors((grid) => {
        grid.overrides = [
          { on: { kind: 'work_item', ref: 'W9' }, finding: 'too_many_areas', reason: '' },
        ];
      }),
    ).toContain('override_unknown');
  });
});

describe('format-bound plan identity', () => {
  it('pins version2 digests shared with the installed validator', () => {
    const pinned = JSON.parse(fixture('digests-v2.json')) as Record<string, string>;
    for (const [name, digest] of Object.entries(pinned))
      expect(planDigest(fixture(name))).toBe(digest);
    const canonical = canonicalRogoText(fixture('edge-cases-v2.md'));
    expect(canonical).toContain('## Product area A9 — inside a tilde fence');
    expect(canonical).not.toContain('SOLID requirements');
    expect(canonical).not.toContain('Run rules');
    expect(canonical).not.toContain('A level-one heading ends the sections');
  });
  it('bumps the digest domain and includes every independent area and item section', () => {
    expect(PLAN_DIGEST_VERSION).toBe('rogo-plan/2');
    const canonical = canonicalRogoText(PLAN);
    expect(canonical).toContain('Rogo format: 2');
    expect(canonical).toContain('## Product area A2');
    expect(canonical).toContain('## Work item W2');
    expect(canonical).not.toContain('Grid check:');
  });
  it.each([
    ['Parent: A1', 'Parent: none'],
    ['Product areas: A1, A2, A1', 'Product areas: A1'],
    ['Area: new', `Area: ${OPEN}`],
    ['2. Stream the CSV.', '2. Stream all CSV.'],
    ['| P1 | W1', '| P1 | W2'],
  ])('changes with %s', (from, to) => {
    expect(PLAN).toContain(from);
    expect(planDigest(PLAN.replace(from, to))).not.toBe(planDigest(PLAN));
  });
  it('ignores notes/stamps and table padding while preserving text inside fenced blocks', () => {
    const equivalent = PLAN.replace(
      'Grid check: chk_0001 · sha256:0000 · 2026-11-20 · clean',
      'Grid check: changed',
    )
      .replace('| P1 | W1', '|  P1   |  W1')
      .replace('Not a Rogo section: free text the digest leaves out.', 'Different notes.');
    expect(planDigest(equivalent)).toBe(planDigest(PLAN));
    expect(
      canonicalRogoText(
        `${PLAN}\n## Work item W9 — Code\n\n~~~\n## Product area A99 — fenced\n~~~`,
      ),
    ).toContain('## Product area A99 — fenced');
  });
});

const updating = (named: string) => (grid: PlanGrid) => {
  item(grid).existing = named;
};
const twice = (grid: PlanGrid) => {
  item(grid).existing = 'RQ-17';
  const other = item(grid, 'W3');
  other.existing = '17';
  other.kind = 'request';
  other.fields = {};
};

describe('a work item that already exists', () => {
  const RQ17 = '17171717-1717-4717-8717-171717171717';
  const existingWork = [
    {
      id: RQ17,
      displayNumber: 'RQ-17',
      title: 'Export',
      kind: 'request',
      projectIds: [CONTEXT.projectId],
      underDelivery: [] as string[],
    },
  ];
  const context = { ...CONTEXT, existingWork };

  it.each(['RQ-17', '#17', '17', RQ17])('reads `Existing: %s` and resolves it', (named) => {
    const result = parsePlanGrid(
      PLAN.replace('Kind: request', `Kind: request\nExisting: ${named}`),
    );
    expect(result.problems).toEqual([]);
    expect(item(result.grid).existing).toBe(named);
    const rules = checkPlanGrid(result, context);
    expect(rules.errors).toEqual([]);
    expect([...rules.updates]).toEqual([['W1', RQ17]]);
    expect(codes(rules.warnings)).toEqual(['updates_existing']);
  });
  it('refuses a line that names no work item, and leaves the others as new', () => {
    expect(
      problems(PLAN.replace('Kind: request', 'Kind: request\nExisting: the export one')),
    ).toEqual(['item_section']);
    expect(item(parsed().grid).existing).toBeNull();
  });
  it.each([
    ['not open', []],
    ['another kind', [{ ...existingWork[0], kind: 'bug' }]],
    ['another project', [{ ...existingWork[0], projectIds: [REPO] }]],
    ['under delivery', [{ ...existingWork[0], underDelivery: ['CR-4'] }]],
  ])('refuses one that is %s', (_why, rows) => {
    const given = { ...CONTEXT, existingWork: rows as typeof existingWork };
    expect(errors(updating('RQ-17'), given)).toEqual(['existing_item']);
  });
  it('refuses two sections updating one work item', () => {
    expect(errors(twice, context)).toEqual(['existing_item']);
  });
  it('reads a dependency on the updated work item as one on its section', () => {
    const open = [...CONTEXT.openWorkItems, { id: RQ17, displayNumber: 'RQ-17' }];
    const result = checked(
      (grid) => {
        item(grid).existing = 'RQ-17';
        item(grid, 'W2').dependsOn = [
          { on: { workItem: 'RQ-17' }, why: 'needs the table', phaseId: 'P3' },
        ];
      },
      { ...context, openWorkItems: open },
    );
    expect(result.errors).toEqual([]);
    expect(result.edges).toContainEqual({
      later: 'W2',
      earlier: { ref: 'W1' },
      why: 'needs the table',
    });
  });
});
