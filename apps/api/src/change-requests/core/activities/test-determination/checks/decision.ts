import { normalizeRepoPath } from '@rogo/api-schemas/primitives';

import {
  declares,
  type TestDeclarations,
} from '../../../../../shared/core/domain/citation/test-titles.js';
import type { Check, CheckResult } from '../../../doer-reviewer/check.js';
import { flag, itemsOf } from '../../../doer-reviewer/check.js';
import { specPath } from '../../requirement-spec-links.js';
import { caseIdentity, isSpecCase } from '../decision.js';
import type { SubmitTestDeterminationInput, TestDecisionSpecCase } from '../schema.js';

export type SpecDeclarations =
  | { readonly state: 'read'; readonly declared: TestDeclarations }
  | { readonly state: 'no_reader' }
  | { readonly state: 'unread' };

export interface TestDecisionContext {
  readonly requirementIds: readonly string[] | null;
  readonly knownRequirementIds?: readonly string[];
  readonly pathExists: ((relPath: string) => boolean) | null;
  readonly declarationsOf: (relPath: string) => SpecDeclarations;
}

export type TestDecisionFinding =
  | { rule: 'requirements_unread' }
  | { rule: 'tree_unread'; ids: string[] }
  | { rule: 'requirement_unaccounted'; ids: string[] }
  | { rule: 'requirement_unknown'; ids: string[]; entries: string[] }
  | { rule: 'case_id_duplicate'; ids: string[] }
  | { rule: 'case_duplicate'; ids: string[]; entries: string[] }
  | { rule: 'spec_path_invalid'; ids: string[]; entries: string[] }
  | { rule: 'evidence_spec_missing'; ids: string[]; entries: string[] }
  | { rule: 'evidence_unread'; ids: string[]; entries: string[] }
  | { rule: 'evidence_title_missing'; ids: string[]; entries: string[] }
  | { rule: 'added_title_exists'; ids: string[]; entries: string[] };

type EvidenceRule =
  | 'spec_path_invalid'
  | 'evidence_spec_missing'
  | 'evidence_unread'
  | 'evidence_title_missing'
  | 'added_title_exists';

export const TEST_DECISION_CHECK_ID = 'test-determination.decision';

export const testDecisionCheck: Check<
  SubmitTestDeterminationInput,
  TestDecisionContext,
  TestDecisionFinding
> = {
  id: TEST_DECISION_CHECK_ID,
  describe:
    'every required behaviour is accounted for once, each case is one identity, and reused or strengthened evidence is a test that exists',
  mode: 'blocking',
  completion: { source: 'requirement', proof: 'analysis' },
  run: (delivery, ctx) => resultOf(delivery, ctx),
};

const at = (entry: TestDecisionSpecCase): string =>
  `${entry.id} → ${specPath(entry.spec)} "${entry.title}"`;

function named<TRule extends EvidenceRule>(rule: TRule, entries: TestDecisionSpecCase[]) {
  return {
    rule,
    ids: entries.map((entry) => entry.id),
    entries: entries.map((entry) => at(entry)),
  };
}

function repeated<T>(values: readonly T[], keyOf: (value: T) => string): T[] {
  const seen = new Map<string, number>();
  for (const value of values) seen.set(keyOf(value), (seen.get(keyOf(value)) ?? 0) + 1);
  return values.filter((value) => (seen.get(keyOf(value)) ?? 0) > 1);
}

function evidenceFindings(
  delivery: SubmitTestDeterminationInput,
  ctx: TestDecisionContext,
): TestDecisionFinding[] {
  const specCases = delivery.cases.filter((entry) => isSpecCase(entry));
  const invalid = specCases.filter((entry) => normalizeRepoPath(entry.spec) === null);
  const valid = specCases.filter((entry) => !invalid.includes(entry));
  const existing = valid.filter((entry) => entry.action !== 'add');
  const added = valid.filter((entry) => entry.action === 'add');
  const pathExists = ctx.pathExists;
  if (pathExists === null) {
    return [
      named('spec_path_invalid', invalid),
      { rule: 'tree_unread', ids: existing.map((entry) => entry.id) },
    ];
  }
  const present = (entry: TestDecisionSpecCase): boolean => pathExists(specPath(entry.spec));
  const missing = existing.filter((entry) => !present(entry));
  const readable = existing.filter((entry) => present(entry));
  const unread = readable.filter(
    (entry) => ctx.declarationsOf(specPath(entry.spec)).state === 'unread',
  );
  const untitled = readable.filter((entry) => {
    const read = ctx.declarationsOf(specPath(entry.spec));
    return read.state === 'read' && !declares(read.declared, entry.title);
  });
  const alreadyThere = added.filter((entry) => {
    if (!present(entry)) return false;
    const read = ctx.declarationsOf(specPath(entry.spec));
    return read.state === 'read' && declares(read.declared, entry.title);
  });
  return [
    named('spec_path_invalid', invalid),
    named('evidence_spec_missing', missing),
    named('evidence_unread', unread),
    named('evidence_title_missing', untitled),
    named('added_title_exists', alreadyThere),
  ];
}

function resultOf(
  delivery: SubmitTestDeterminationInput,
  ctx: TestDecisionContext,
): CheckResult<TestDecisionFinding> {
  const caseIds = delivery.cases.map((entry) => entry.id);
  if (ctx.requirementIds === null) {
    return {
      checkId: TEST_DECISION_CHECK_ID,
      findings: [{ rule: 'requirements_unread' }],
      items: itemsOf('part', caseIds, new Map(), new Set(caseIds)),
    };
  }
  const known = new Set([...ctx.requirementIds, ...(ctx.knownRequirementIds ?? [])]);
  const accounted = new Set(delivery.cases.flatMap((entry) => entry.requirementIds));
  const unknown = delivery.cases.flatMap((entry) =>
    entry.requirementIds
      .filter((id) => !known.has(id))
      .map((id) => ({ caseId: entry.id, requirementId: id })),
  );
  const sameIdentity = repeated(delivery.cases, (entry) => caseIdentity(entry));
  const candidates: (TestDecisionFinding & { ids?: string[] })[] = [
    {
      rule: 'requirement_unaccounted',
      ids: ctx.requirementIds.filter((id) => !accounted.has(id)),
    },
    {
      rule: 'requirement_unknown',
      ids: [...new Set(unknown.map((entry) => entry.caseId))],
      entries: unknown.map((entry) => `${entry.caseId} → ${entry.requirementId}`),
    },
    {
      rule: 'case_id_duplicate',
      ids: [...new Set(repeated(caseIds, (id) => id))],
    },
    {
      rule: 'case_duplicate',
      ids: sameIdentity.map((entry) => entry.id),
      entries: [...new Set(sameIdentity.map((entry) => caseIdentity(entry)))],
    },
    ...evidenceFindings(delivery, ctx),
  ];
  const findings = candidates.filter((finding) => (finding.ids ?? []).length > 0);
  const flagged = new Map<string, string[]>();
  for (const finding of findings) flag(flagged, finding.ids ?? [], finding.rule);
  const noReader = new Set(
    delivery.cases
      .filter(
        (entry) =>
          isSpecCase(entry) &&
          entry.action !== 'add' &&
          ctx.declarationsOf(specPath(entry.spec)).state === 'no_reader',
      )
      .map((entry) => entry.id),
  );
  return {
    checkId: TEST_DECISION_CHECK_ID,
    findings,
    items: itemsOf('part', [...ctx.requirementIds, ...caseIds], flagged, noReader),
  };
}
