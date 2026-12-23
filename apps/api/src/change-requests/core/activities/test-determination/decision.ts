import type { RequirementSpecLink } from '../../structured-contract/checks/requirement-specs.js';
import { specPath } from '../requirement-spec-links.js';
import {
  type SubmitTestDeterminationInput,
  submitTestDeterminationSchema,
  type TestDecisionCase,
  type TestDecisionSpecCase,
} from './schema.js';

export function isSpecCase(entry: TestDecisionCase): entry is TestDecisionSpecCase {
  return entry.action !== 'non_test';
}

export function caseIdentity(entry: TestDecisionCase): string {
  return isSpecCase(entry)
    ? `case:${specPath(entry.spec)}#${entry.title}`
    : `non_test:${entry.method}:${[...entry.requirementIds].toSorted((a, b) => a.localeCompare(b)).join(',')}`;
}

export function readTestDecision(payload: unknown): SubmitTestDeterminationInput | null {
  const parsed = submitTestDeterminationSchema.safeParse(payload);
  return parsed.success ? parsed.data : null;
}

export function decisionCasesOf(payload: unknown): TestDecisionCase[] {
  return readTestDecision(payload)?.cases ?? [];
}

interface DecidedLink {
  specs: string[];
  cases: string[];
  edits: string[];
}

function pushOnce(list: string[], value: string): void {
  if (!list.includes(value)) list.push(value);
}

function linkedTo(link: DecidedLink, entry: TestDecisionCase): DecidedLink {
  if (!isSpecCase(entry)) return link;
  const path = specPath(entry.spec);
  pushOnce(link.specs, path);
  pushOnce(link.cases, entry.title);
  if (entry.action !== 'reuse') pushOnce(link.edits, path);
  return link;
}

export function decisionLinksOf(payload: unknown): RequirementSpecLink[] {
  const byId = new Map<string, DecidedLink>();
  for (const entry of decisionCasesOf(payload)) {
    for (const requirementId of entry.requirementIds) {
      const link = byId.get(requirementId) ?? { specs: [], cases: [], edits: [] };
      byId.set(requirementId, linkedTo(link, entry));
    }
  }
  return [...byId].map(([requirementId, link]) => ({
    requirementId,
    specs: link.specs,
    ...(link.cases.length > 0 && { cases: link.cases }),
    ...(link.edits.length > 0 && { edits: link.edits }),
  }));
}

export interface DecisionSpecEdit {
  readonly path: string;
  readonly status: 'new' | 'existing';
  readonly cases: readonly TestDecisionSpecCase[];
}

export function decisionSpecEditsOf(payload: unknown): DecisionSpecEdit[] {
  const byPath = new Map<string, TestDecisionSpecCase[]>();
  for (const entry of decisionCasesOf(payload)) {
    if (!isSpecCase(entry) || entry.action === 'reuse') continue;
    const path = specPath(entry.spec);
    byPath.set(path, [...(byPath.get(path) ?? []), entry]);
  }
  return [...byPath].map(([path, cases]) => ({
    path,
    status: cases.some((entry) => entry.action === 'strengthen') ? 'existing' : 'new',
    cases,
  }));
}
