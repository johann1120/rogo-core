// Assessment quality lint (intake detailed design Phase 3): deterministic,
// no LLM judge (consistent with the deferred-judge decision). Pure module —
// findings are data; the gate renders them into corrective denials with
// rewrite guidance.

import type { SubmitAssessmentInput } from '@rogo/api-schemas';

export type LintFinding =
  | { code: 'vague_term'; requirementId: string; terms: string[] }
  // `entry` is 1-based: the statement entry that carries two obligations.
  | { code: 'compound'; requirementId: string; entry: number }
  | { code: 'unverifiable_performance'; requirementId: string }
  | { code: 'title_not_label'; requirementId: string };

// Curated vague-term list. Matched as whole words, case-insensitive, with
// code spans (`…`) excluded — `fast-forward` in a code span is not a claim.
const VAGUE_TERMS = [
  'fast',
  'quick',
  'quickly',
  'easy',
  'easily',
  'simple',
  'robust',
  'efficient',
  'efficiently',
  'flexible',
  'seamless',
  'seamlessly',
  'intuitive',
  'user-friendly',
  'appropriate',
  'appropriately',
  'adequate',
  'reasonable',
  'significant',
  'significantly',
  'minimal',
  'optimal',
  'better',
  'improved',
  'nice',
  'clean',
  'modern',
  'performant',
];

const DEONTIC = /\b(?:must|shall|should)\b/gi;
const PERFORMANCE_CLAIM =
  /\b(?:fast|quick|quickly|slow|performant|responsive|latency|throughput|performance)\b/i;

// Lint every requirement; first-finding-wins ordering is the gate's job —
// this returns everything it sees. `statement` is a list of obligations, so
// vague terms and compoundness are judged per entry (singular applies per
// entry); the performance check reads the whole requirement.
export function lintRequirements(
  requirements: SubmitAssessmentInput['requirements'],
): LintFinding[] {
  const findings: LintFinding[] = [];
  for (const requirement of requirements) {
    if (!isLabel(requirement.title)) {
      findings.push({ code: 'title_not_label', requirementId: requirement.id });
    }
    const entries = requirement.statement.map((entry) => stripCodeSpans(entry));
    const terms = [...new Set(entries.flatMap((prose) => vagueTermsIn(prose)))];
    if (terms.length > 0) {
      findings.push({ code: 'vague_term', requirementId: requirement.id, terms });
    }
    for (const [index, prose] of entries.entries()) {
      if (isCompound(prose)) {
        findings.push({ code: 'compound', requirementId: requirement.id, entry: index + 1 });
      }
    }
    if (isUnverifiablePerformance(requirement, entries.join(' '))) {
      findings.push({ code: 'unverifiable_performance', requirementId: requirement.id });
    }
  }
  return findings;
}

// A title is a label: no sentence-ending period, no semicolon smuggling a
// second clause in.
function isLabel(title: string): boolean {
  return !title.trimEnd().endsWith('.') && !title.includes(';');
}

function stripCodeSpans(text: string): string {
  return text.replaceAll(/`[^`]*`/g, ' ');
}

function vagueTermsIn(prose: string): string[] {
  const found: string[] = [];
  for (const term of VAGUE_TERMS) {
    // eslint-disable-next-line security/detect-non-literal-regexp -- curated literal list above
    const wordPattern = new RegExp(String.raw`\b${term}\b`, 'i');
    if (wordPattern.test(prose)) found.push(term);
  }
  return found;
}

// Two deontic verbs joined by a conjunction, or a semicolon — two obligations
// in one entry (ISO 29148: singular). The semicolon is the tell the old
// deontic count missed: "records X; rejects Y; exposes Z" has no "must".
function isCompound(prose: string): boolean {
  if (prose.includes(';')) return true;
  const deonticCount = prose.match(DEONTIC)?.length ?? 0;
  return deonticCount >= 2 && /\b(?:and|or)\b/i.test(prose);
}

// A performance-flavoured claim with no number ANYWHERE in the statement or
// its acceptance criteria is unverifiable.
function isUnverifiablePerformance(
  requirement: SubmitAssessmentInput['requirements'][number],
  prose: string,
): boolean {
  if (!PERFORMANCE_CLAIM.test(prose)) return false;
  const everywhere = [
    ...requirement.statement,
    ...requirement.acceptanceCriteria.map((c) => c.criterion),
  ].join(' ');
  return !/\d/.test(everywhere);
}
