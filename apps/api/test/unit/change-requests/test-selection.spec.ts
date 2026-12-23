import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { beforeAll, describe, expect, it } from 'vitest';

import { detailedDesignContract } from '../../../src/change-requests/core/activities/detailed-design/index.js';
import { withoutTestList } from '../../../src/change-requests/core/activities/detailed-design/normalise.js';
import { renderDetailedDesignDocs } from '../../../src/change-requests/core/activities/detailed-design/renderers.js';
import { registerActivityContracts } from '../../../src/change-requests/core/activities/index.js';
import {
  testSelectionOwnerOf,
  testSelectionText,
} from '../../../src/change-requests/core/domain/test-selection.js';
import {
  buildDefaultDefinition,
  buildDefinitionFrom,
} from '../../../src/change-requests/core/pipeline/CodeWorkflowDefinitionService.js';
import { CR_STEPS } from '../../../src/change-requests/core/pipeline/step-tables.js';
import { contractForRun } from '../../../src/change-requests/core/structured-contract/for-run.js';
import { definitionsBeforeTestDetermination } from '../../_helpers/before-test-determination.js';
import {
  detailedDesignFindingCodes,
  detailedDesignPayload,
} from '../../_helpers/detailed-design-record.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../..');
const UNIT = 'test/unit/schedule.spec.ts';
const NEW = buildDefinitionFrom('cr', CR_STEPS).steps;
const noSettings = () => Promise.resolve(null);
const decided = { testSelection: 'test_determination' };

function linesOf(text: string, marker: string): number {
  return text.split('\n').filter((line) => line === marker).length;
}

function rendered(verification: unknown[]): string {
  return renderDetailedDesignDocs({
    crNumber: 1,
    crSlug: 'cr',
    crTitle: 'Schedule',
    payload: designWith(verification),
    highLevel: null,
  })
    .map((doc) => doc.content)
    .join('\n');
}

function designWith(verification: unknown[]) {
  return {
    ...detailedDesignPayload({ files: [{ path: 'src/schedule.ts' }] }),
    verification,
  } as ReturnType<typeof detailedDesignPayload>;
}

const BEHAVIOUR = {
  requirementId: 'R1',
  method: 'test',
  shape: 'example',
  strategy: 'The reminder is queued before the busy transition.',
  specs: [],
};

function shown(contract: { advertisedSchema?: unknown }): string {
  return JSON.stringify(
    (contract.advertisedSchema as { toJSONSchema(): unknown } | undefined)?.toJSONSchema(),
  );
}

beforeAll(() => {
  registerActivityContracts();
});

describe('which step selects the tests is frozen on the definition', () => {
  it('a definition with the test determination step names it; one frozen before names none', () => {
    expect(testSelectionOwnerOf(NEW)).toBe('test_determination');
    expect(testSelectionOwnerOf(definitionsBeforeTestDetermination().cr)).toBeNull();
    expect(testSelectionOwnerOf(buildDefaultDefinition('phase').steps)).toBeNull();
    expect(testSelectionOwnerOf(null)).toBeNull();
  });
});

describe('a prompt’s two wordings', () => {
  const text = [
    'Before.',
    '<!-- tests:design -->',
    'The design names the tests.',
    '<!-- tests:decision -->',
    'The tests are decided later.',
    '<!-- /tests -->',
    'After.',
  ].join('\n');

  it('keeps the design’s wording where no step selects the tests, the other where one does', () => {
    expect(testSelectionText(text, null)).toBe('Before.\nThe design names the tests.\nAfter.');
    expect(testSelectionText(text, 'test_determination')).toBe(
      'Before.\nThe tests are decided later.\nAfter.',
    );
  });

  it('leaves a text with no marked part as it is', () => {
    expect(testSelectionText('One.\n\nTwo.\n', 'test_determination')).toBe('One.\n\nTwo.\n');
  });

  it('every marked part of the shipped prompts is closed, and holds both wordings', () => {
    for (const name of [
      'detailed_design.md',
      'detailed_design_review_l1.md',
      'detailed_design_review_l2.md',
      'detailed_design_review_l3.md',
      'release_planner.md',
      'plan_review_l1.md',
      'plan_review_l2.md',
      'plan_review_l3.md',
      'developer.md',
      'code_review_l1.md',
      'code_review_l2.md',
      'code_review_l3.md',
    ]) {
      // eslint-disable-next-line security/detect-non-literal-fs-filename -- repo-constant prompt path
      const raw = readFileSync(path.join(REPO_ROOT, '_docs', 'prompts', name), 'utf8');
      const opened = linesOf(raw, '<!-- tests:design -->');
      expect(opened, name).toBeGreaterThan(0);
      expect(linesOf(raw, '<!-- tests:decision -->'), name).toBe(opened);
      expect(linesOf(raw, '<!-- /tests -->'), name).toBe(opened);
      for (const owner of [undefined, 'test_determination'])
        expect(testSelectionText(raw, owner), name).not.toContain('<!--');
    }
  });
});

describe('the detailed design on an old and a new definition, in one process', () => {
  it('asks the design for spec files and test titles only where the design selects the tests', async () => {
    const legacy = await contractForRun('detailed_design@1', 'cr-old', noSettings, {});
    const behaviour = await contractForRun('detailed_design@1', 'cr-new', noSettings, decided);
    expect(legacy).toBe(detailedDesignContract);
    expect(behaviour).not.toBe(legacy);
    expect(shown(legacy)).toContain('"cases"');
    expect(shown(legacy)).toContain('"specs"');
    expect(shown(behaviour)).not.toContain('"cases"');
    expect(shown(behaviour)).not.toContain('"specs"');
    expect(await contractForRun('detailed_design@1', 'cr-old', noSettings, {})).toBe(legacy);
    expect(await contractForRun('detailed_design@1', 'cr-new', noSettings, decided)).toBe(
      behaviour,
    );
  });

  it('a revise keeps the wording of its definition', async () => {
    const legacy = await contractForRun('detailed_design@1', 'cr-old', noSettings, {
      revise: true,
    });
    const behaviour = await contractForRun('detailed_design@1', 'cr-new', noSettings, {
      ...decided,
      revise: true,
    });
    expect(behaviour).not.toBe(legacy);
    const whole = (contract: typeof legacy) =>
      JSON.stringify(
        (
          contract.revise?.wholeAdvertisedSchema as { toJSONSchema(): unknown } | undefined
        )?.toJSONSchema(),
      );
    expect(whole(legacy)).toContain('"cases"');
    expect(whole(behaviour)).not.toContain('"cases"');
  });

  it('stores the record with the same schema either way, so neither rewrites an accepted one', async () => {
    const behaviour = await contractForRun('detailed_design@1', 'cr-new', noSettings, decided);
    const stored = new Map<string, unknown>(Object.entries(detailedDesignContract));
    const told = new Map<string, unknown>(Object.entries(behaviour));
    for (const part of ['schema', 'storedSchema', 'render', 'toOutput'])
      expect(told.get(part), part).toBe(stored.get(part));
  });

  it('drops a spec file or a test title a new design names anyway', async () => {
    const behaviour = await contractForRun('detailed_design@1', 'cr-new', noSettings, decided);
    const raw = { verification: [{ ...BEHAVIOUR, specs: [UNIT], cases: ['schedules it'] }] };
    expect(behaviour.normalise?.(raw, {})).toEqual({
      verification: [
        {
          requirementId: 'R1',
          method: 'test',
          shape: 'example',
          strategy: BEHAVIOUR.strategy,
        },
      ],
    });
    expect(detailedDesignContract.normalise?.(raw, {} as never)).toEqual(raw);
    expect(withoutTestList({ summary: ['x'] })).toEqual({ summary: ['x'] });
  });

  it('holds a design to its test list only where the design selects the tests', () => {
    const design = designWith([BEHAVIOUR]);
    expect(detailedDesignFindingCodes(design)).toEqual(
      expect.arrayContaining(['test_entry_without_spec', 'test_entry_without_case']),
    );
    expect(
      detailedDesignFindingCodes(design, { testsDecidedLater: true }).filter((code) =>
        code.startsWith('test_'),
      ),
    ).toEqual([]);
  });

  it('still owes every requirement a verification entry on a new definition', () => {
    const none = detailedDesignFindingCodes(
      {
        ...designWith([]),
        files: [
          {
            ...designWith([]).files[0],
            path: 'src/schedule.ts',
            status: 'new',
            components: ['P1'],
            change: ['Schedules.'],
            satisfies: ['R1'],
            citations: [],
          },
        ],
      },
      { testsDecidedLater: true },
    );
    expect(none.some((code) => code.includes('verification'))).toBe(true);
  });

  it('renders the verification without a spec column where it names none', () => {
    expect(rendered([BEHAVIOUR])).toContain('| Requirement | Method | AC shape | Strategy |');
    expect(rendered([BEHAVIOUR])).not.toContain('Specs');
    const legacy = rendered([{ ...BEHAVIOUR, specs: [UNIT], cases: ['schedules it'] }]);
    expect(legacy).toContain('| Requirement | Method | AC shape | Strategy | Specs |');
    expect(legacy).toContain('schedules it');
  });
});
