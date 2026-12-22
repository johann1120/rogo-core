// The developer's `deferredSpecs` (developer-loop-speed-and-judge-convergence 5.4): spec files it
// added or changed that its sandbox cannot run, left to the required verification script. What
// this spec holds:
//   • the gate keeps an entry that is in the delivered diff AND matches the repo's spec patterns,
//     and refuses one that is not a spec or not in the diff — one denial naming each;
//   • with no diff read, the report's own created / modified files stand in for it;
//   • `prepareGate` reads the repo's `settings.verification.specPatterns` and the work tree's
//     diff against the CR base only when the payload defers specs;
//   • the accepted list is hoisted onto the step output (`outputData.deferredSpecs`) and named in
//     `changes.md`;
//   • a payload stored before the field parses, and a revise envelope may replace the list.

import type { SubmitFileChangesInput, SubmittedFileChange } from '@rogo/api-schemas';
import {
  reviseFileChangesSchema,
  storedFileChangesSchema,
  submitFileChangesSchema,
} from '@rogo/api-schemas';
import { afterEach, describe, expect, it } from 'vitest';
import type { DeveloperGateContext } from '../../../src/change-requests/core/activities/developer/gate.js';
import {
  developerGateFindings,
  developerGateReason,
} from '../../../src/change-requests/core/activities/developer/gate.js';
import { developerContract } from '../../../src/change-requests/core/activities/developer/index.js';
import { applyDeveloperEdits } from '../../../src/change-requests/core/activities/developer/parts.js';
import { renderFileChangesDocs } from '../../../src/change-requests/core/activities/developer/renderers.js';
import {
  type IChangeRequestService,
  registerChangeRequestService,
  resetChangeRequestService,
} from '../../../src/change-requests/core/ports/ChangeRequestService.port.js';
import {
  type IRepositoryService,
  registerRepositoryService,
  resetRepositoryService,
} from '../../../src/organization/core/ports/RepositoryService.port.js';
import {
  DEFAULT_SPEC_PATTERNS,
  isSpecPath,
  readSpecPatterns,
} from '../../../src/shared/core/domain/spec-patterns.js';
import {
  type IGitService,
  registerGitService,
  resetGitService,
  type TreeChange,
} from '../../../src/shared/core/ports/GitService.port.js';

const SPEC = 'apps/web/test/e2e/billing-export.spec.ts';
const API_E2E = 'apps/api/test/e2e/billing.e2e.spec.ts';

function ctx(overrides: Partial<DeveloperGateContext> = {}): DeveloperGateContext {
  return {
    listing: null,
    pathExists: () => true,
    areaIndex: {
      format: 'none',
      areas: [],
      definitions: [],
      hubs: [],
      warnings: [],
      errors: [],
      hierarchyErrors: [],
    },
    plannedStepIds: [],
    draft: null,
    ...overrides,
  };
}

function change(filePath: string, over: Partial<SubmittedFileChange> = {}): SubmittedFileChange {
  return { filePath, operation: 'create', isTest: true, summary: ['A spec.'], ...over };
}

function payload(
  deferredSpecs?: string[],
  changes: SubmittedFileChange[] = [
    change('apps/web/src/billing/Export.tsx', { isTest: false }),
    change(SPEC),
    change(API_E2E),
  ],
): SubmitFileChangesInput {
  return submitFileChangesSchema.parse({
    summary: ['The export button and its specs.'],
    fileChanges: changes,
    ...(deferredSpecs !== undefined && { deferredSpecs }),
  });
}

function changesDoc(p: SubmitFileChangesInput): string {
  return (
    renderFileChangesDocs({ crNumber: 1, crSlug: 's', crTitle: 'T', payload: p })[0]?.content ?? ''
  );
}

const DELIVERED = new Set(['apps/web/src/billing/Export.tsx', SPEC, API_E2E]);

describe('developer gate — deferredSpecs', () => {
  it('keeps specs that are in the delivered diff and match the spec patterns', () => {
    expect(
      developerGateReason(payload([SPEC, `./${API_E2E}`]), ctx({ deliveredPaths: DELIVERED })),
    ).toBeNull();
  });

  it('refuses an entry that is not a spec by the repo patterns', () => {
    const p = payload(['apps/web/src/billing/Export.tsx']);
    const findings = developerGateFindings(p, ctx({ deliveredPaths: DELIVERED }));
    expect(findings.map((f) => f.code)).toEqual(['deferred_spec_not_a_spec']);
    expect(findings[0]?.reason).toContain('apps/web/src/billing/Export.tsx');
    expect(findings[0]?.reason).toContain('spec patterns');
  });

  it('refuses a spec that is not in the delivered diff', () => {
    const untouched = 'apps/web/test/e2e/other.spec.ts';
    const findings = developerGateFindings(
      payload([SPEC, untouched]),
      ctx({ deliveredPaths: DELIVERED }),
    );
    expect(findings.map((f) => f.code)).toEqual(['deferred_spec_not_in_diff']);
    expect(findings[0]?.reason).toContain(untouched);
    expect(findings[0]?.reason).not.toContain(SPEC);
  });

  it('refuses a path outside the repository as not a spec', () => {
    const findings = developerGateFindings(
      payload(['../elsewhere/x.spec.ts']),
      ctx({ deliveredPaths: DELIVERED }),
    );
    expect(findings.map((f) => f.code)).toEqual(['deferred_spec_not_a_spec']);
  });

  it('names both refusals in one denial', () => {
    const reason = developerGateReason(
      payload(['README.md', 'apps/web/test/e2e/other.spec.ts']),
      ctx({ deliveredPaths: DELIVERED }),
    );
    expect(reason).toContain('README.md');
    expect(reason).toContain('apps/web/test/e2e/other.spec.ts');
  });

  it('holds the entries to the repo spec patterns when it declares its own', () => {
    const p = payload([SPEC]);
    expect(
      developerGateFindings(
        p,
        ctx({ deliveredPaths: DELIVERED, specPatterns: ['apps/api/test/e2e/**/*.ts'] }),
      ).map((f) => f.code),
    ).toEqual(['deferred_spec_not_a_spec']);
  });

  it("falls back to the report's created and modified files when no diff was read", () => {
    const changes = [
      change(SPEC),
      change('apps/web/test/e2e/gone.spec.ts', { operation: 'delete' }),
    ];
    expect(developerGateReason(payload([SPEC], changes), ctx())).toBeNull();
    expect(
      developerGateFindings(
        payload(['apps/web/test/e2e/gone.spec.ts'], changes),
        ctx({ deliveredPaths: null }),
      ).map((f) => f.code),
    ).toEqual(['deferred_spec_not_in_diff']);
  });

  it('asks nothing of a payload that defers no spec', () => {
    expect(developerGateReason(payload(), ctx({ deliveredPaths: new Set() }))).toBeNull();
    expect(developerGateReason(payload([]), ctx({ deliveredPaths: new Set() }))).toBeNull();
  });

  it('refuses a deferred spec where the repository has no required verification script', () => {
    const findings = developerGateFindings(
      payload([SPEC]),
      ctx({ deliveredPaths: DELIVERED, specsRunAfterDelivery: false }),
    );
    expect(findings.map((f) => f.code)).toEqual(['deferred_spec_without_verification']);
    expect(findings[0]?.reason).toContain(SPEC);
    expect(findings[0]?.reason).toContain('no required verification script');
  });

  it('keeps a deferred spec where a required script runs it, or where the settings were not read', () => {
    expect(
      developerGateReason(
        payload([SPEC]),
        ctx({ deliveredPaths: DELIVERED, specsRunAfterDelivery: true }),
      ),
    ).toBeNull();
    expect(developerGateReason(payload([SPEC]), ctx({ deliveredPaths: DELIVERED }))).toBeNull();
    expect(
      developerGateReason(
        payload(),
        ctx({ deliveredPaths: DELIVERED, specsRunAfterDelivery: false }),
      ),
    ).toBeNull();
  });
});

describe('spec patterns', () => {
  it('defaults to the JS/TS spec, test and e2e conventions', () => {
    for (const path of [SPEC, API_E2E, 'src/a.test.tsx', 'a.spec.ts', 'e2e/flow.e2e.ts']) {
      expect(isSpecPath(path, DEFAULT_SPEC_PATTERNS)).toBe(true);
    }
    for (const path of ['src/a.ts', 'README.md', 'spec/helpers.ts']) {
      expect(isSpecPath(path, DEFAULT_SPEC_PATTERNS)).toBe(false);
    }
  });

  it("reads the repo's settings.verification.specPatterns, the defaults when absent or malformed", () => {
    expect(readSpecPatterns({ verification: { specPatterns: ['e2e/**/*.ts'] } })).toEqual([
      'e2e/**/*.ts',
    ]);
    expect(readSpecPatterns({})).toBe(DEFAULT_SPEC_PATTERNS);
    expect(readSpecPatterns({ verification: { specPatterns: [] } })).toBe(DEFAULT_SPEC_PATTERNS);
    expect(readSpecPatterns({ verification: { specPatterns: ['ok/*.ts', 3] } })).toBe(
      DEFAULT_SPEC_PATTERNS,
    );
    expect(readSpecPatterns(null)).toBe(DEFAULT_SPEC_PATTERNS);
  });
});

function wire(diff: TreeChange[], settings: Record<string, unknown>): string[] {
  const calls: string[] = [];
  registerGitService({
    snapshotWorkingTree: (worktreePath: string) => {
      calls.push(`snapshot ${worktreePath}`);
      return Promise.resolve('tree-now');
    },
    diffTrees: (_worktreePath: string, from: string, to: string) => {
      calls.push(`diff ${from} ${to}`);
      return Promise.resolve(diff);
    },
  } as unknown as IGitService);
  registerChangeRequestService({
    findById: () => Promise.resolve({ id: 'cr-1', repositoryId: 'repo-1', baseSha: 'cr-base' }),
  } as unknown as IChangeRequestService);
  registerRepositoryService({
    findById: () => Promise.resolve({ id: 'repo-1', settings }),
  } as unknown as IRepositoryService);
  return calls;
}

describe('developer prepareGate — deferredSpecs facts', () => {
  afterEach(() => {
    resetGitService();
    resetChangeRequestService();
    resetRepositoryService();
  });

  it('keeps a carried spec from an already committed phase, diffing the CR base and the repo patterns when the payload defers specs', async () => {
    const calls = wire(
      [
        { path: SPEC, status: 'added' },
        { path: 'apps/web/test/e2e/old.spec.ts', status: 'deleted' },
      ],
      {
        verification: {
          specPatterns: ['apps/web/test/e2e/**/*.spec.ts'],
          scripts: { 'browser-smoke': { command: 'bash scripts/verification-smoke.sh' } },
          requiredScripts: ['browser-smoke'],
        },
      },
    );
    const prepared = await developerContract.prepareGate?.(
      payload([SPEC]),
      ctx({ worktreePath: '/wt', changeRequestId: 'cr-1', functionalAreaList: null }),
    );
    expect(calls).toEqual(['snapshot /wt', 'diff cr-base tree-now']);
    expect(prepared?.specPatterns).toEqual(['apps/web/test/e2e/**/*.spec.ts']);
    expect(prepared?.specsRunAfterDelivery).toBe(true);
    expect([...(prepared?.deliveredPaths ?? [])]).toEqual([SPEC]);
    expect(developerGateReason(payload([SPEC]), prepared ?? ctx())).toBeNull();
    expect(developerGateFindings(payload([API_E2E]), prepared ?? ctx()).map((f) => f.code)).toEqual(
      ['deferred_spec_not_a_spec'],
    );
  });

  it('refuses a deferred spec on a repository with no required script, and leaves a malformed requirement unread', async () => {
    wire([{ path: SPEC, status: 'added' }], {});
    const none = await developerContract.prepareGate?.(
      payload([SPEC]),
      ctx({ worktreePath: '/wt', changeRequestId: 'cr-1', functionalAreaList: null }),
    );
    expect(none?.specsRunAfterDelivery).toBe(false);
    expect(developerGateFindings(payload([SPEC]), none ?? ctx()).map((f) => f.code)).toEqual([
      'deferred_spec_without_verification',
    ]);

    wire([{ path: SPEC, status: 'added' }], { verification: { requiredScripts: ['missing'] } });
    const malformed = await developerContract.prepareGate?.(
      payload([SPEC]),
      ctx({ worktreePath: '/wt', changeRequestId: 'cr-1', functionalAreaList: null }),
    );
    expect(malformed?.specsRunAfterDelivery).toBeUndefined();
  });

  it('reads nothing for a payload that defers no spec', async () => {
    const calls = wire([], {});
    const prepared = await developerContract.prepareGate?.(payload(), ctx({ worktreePath: '/wt' }));
    expect(calls).toEqual([]);
    expect(prepared?.deliveredPaths).toBeUndefined();
  });

  it('leaves the diff unread, never a denial, when git cannot answer', async () => {
    registerGitService({
      snapshotWorkingTree: () => Promise.reject(new Error('git is down')),
    } as unknown as IGitService);
    const prepared = await developerContract.prepareGate?.(
      payload([SPEC]),
      ctx({ worktreePath: '/wt' }),
    );
    expect(prepared?.deliveredPaths).toBeNull();
    expect(prepared?.specPatterns).toBeUndefined();
    expect(developerGateReason(payload([SPEC]), prepared ?? ctx())).toBeNull();
  });
});

describe('deferredSpecs on the delivery', () => {
  it('hoists the accepted list onto the step output, normalized and once each', () => {
    const out = developerContract.toOutput(payload([`./${SPEC}`, SPEC, API_E2E]), ctx());
    expect(out['deferredSpecs']).toEqual([SPEC, API_E2E]);
    expect((out.payload as SubmitFileChangesInput).deferredSpecs).toEqual([
      `./${SPEC}`,
      SPEC,
      API_E2E,
    ]);
  });

  it('adds no key when the phase deferred nothing', () => {
    expect('deferredSpecs' in developerContract.toOutput(payload(), ctx())).toBe(false);
    expect('deferredSpecs' in developerContract.toOutput(payload([]), ctx())).toBe(false);
  });

  it('names the deferred specs in changes.md, and adds no section without them', () => {
    expect(changesDoc(payload([SPEC]))).toContain('## Specs left to verification');
    expect(changesDoc(payload([SPEC]))).toContain(`- \`${SPEC}\``);
    expect(changesDoc(payload())).not.toContain('Specs left to verification');
  });
});

describe('deferredSpecs in stored and revised payloads', () => {
  it('parses a payload stored before the field, string summaries and all', () => {
    const stored = storedFileChangesSchema.parse({
      summary: 'Old summary.',
      fileChanges: [{ filePath: 'src/a.ts', operation: 'modify', isTest: false, summary: 'why' }],
    });
    expect(stored.deferredSpecs).toBeUndefined();
    expect(stored.fileChanges).toHaveLength(1);
  });

  it('keeps the field through the stored schema', () => {
    const stored = storedFileChangesSchema.parse(payload([SPEC]));
    expect(stored.deferredSpecs).toEqual([SPEC]);
  });

  it('lets a revise envelope send a new list, and carries the base list when it does not', () => {
    const envelope = reviseFileChangesSchema.parse({
      base: { recordId: 'rec-1', digest: 'd' },
      edits: [],
      fixes: [],
      deferredSpecs: [API_E2E],
    });
    expect(envelope.deferredSpecs).toEqual([API_E2E]);
    const applied = applyDeveloperEdits(payload([SPEC]), []);
    expect('error' in applied ? null : applied.payload['deferredSpecs']).toEqual([SPEC]);
  });

  it('refuses deferredSpecs as an edit part, pointing at the envelope field', () => {
    const applied = applyDeveloperEdits(payload([SPEC]), [
      { op: 'replace', part: 'deferredSpecs', value: [API_E2E] },
    ] as never);
    expect('error' in applied ? applied.error : '').toContain('envelope');
  });
});
