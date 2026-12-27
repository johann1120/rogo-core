// What a design review's submit must quote, derived ONCE from the prior
// outputs (pipeline-efficiency #1a, #1f): the section ids a comment may anchor
// to, and the must-answer questions an approval answers. The gate context and
// the reviewer's prompt both read this, so the prompt lists exactly the values
// the gate checks against. Beside them, the requester questions Rogo already
// answered (#13): shown as answered, so no reviewer answers them again.
//
// Before this the reviewer was told the id SCHEME (`<doc>#<heading slug>`,
// `tq-<id>`) and never the ids. On CR-2/CR-3 it wrote `design.md#components`,
// bare headings, the triage's own `PR1` for `tq-PR1` and question ids of its
// own invention — each one a refused submit and a full regeneration.

import { SOLUTION_DESIGN_DELIVERY } from '@rogo/api-schemas';
import { collapseWhitespace } from '@rogo/api-schemas/primitives';
import { redlineDocuments } from '../../design-review/redline.js';
import { selectMustAnswer } from '../../design-review/review-state.js';
import type { ArchitectDelivery } from '../../doer-reviewer/contract.js';
import { readDoerDelivery } from '../../doer-reviewer/delivery.js';
import type { AdoptedAssumption } from '../../domain/adopted-assumptions.js';
import { adoptedAssumptionList, adoptedAssumptionsOf } from '../../domain/adopted-assumptions.js';
import type { PriorOutputs } from '../../structured-contract/index.js';

export interface DesignReviewTargets {
  // One per `## ` heading the design rendered, in document order, with the
  // file it sits in — the id is what a comment's `sectionId` must be.
  sections: { doc: string; id: string }[];
  // The questions the review surface puts in front of a person, in the same
  // order — the ids an approval's `mustAnswer` must cover.
  mustAnswer: { id: string; question: string }[];
  // The requester questions the triage marked non-blocking, answered by Rogo
  // with the assumption the triage stated. Not must-answer: `selectMustAnswer`
  // leaves them out, and the design lists them under its Assumptions.
  adopted: AdoptedAssumption[];
}

// The architect's activity type: the producer a design review reviews unless told otherwise.
export const HIGH_LEVEL_PRODUCER = 'solution_architect';

// The design renders the adopted assumptions in its Assumptions section, so a
// reviewer objecting to one anchors there.
const ASSUMPTIONS_ANCHOR = 'design#assumptions';

// `producer`: the design under review — the architect's high-level design, or the detailed design
// (_plans/mvp-rework/07-design-split.md). The detail's must-answer questions are its own open
// questions only: the triage's requester questions were answered at the high-level review, and
// the detail lists no assumptions.
export function designReviewTargets(
  priorOutputs: PriorOutputs,
  producer: string = HIGH_LEVEL_PRODUCER,
): DesignReviewTargets {
  // eslint-disable-next-line security/detect-object-injection -- producer is a contract-declared activity type, into a gatherer-built map
  const design = priorOutputs[producer];
  // Both designer contracts declare the same delivered fields (`renderedDocuments`); a prior
  // output carries no contract id, so the declaration is named.
  const delivery: Pick<ArchitectDelivery, 'read' | 'delivered'> | null =
    design === undefined
      ? null
      : readDoerDelivery(design, { extension: SOLUTION_DESIGN_DELIVERY, side: 'doer' });
  const payload = (delivery?.read.payloads.stored ?? {}) as Record<string, unknown>;
  const documents = delivery?.delivered.renderedDocuments ?? {};
  const triage = producer === HIGH_LEVEL_PRODUCER ? (priorOutputs['design_triage'] ?? null) : null;
  return {
    sections: redlineDocuments(documents, null).map((section) => ({
      doc: section.doc,
      id: section.id,
    })),
    mustAnswer: selectMustAnswer({
      designPayload: payload,
      triageOutput: triage,
      answers: [],
      answeredAt: null,
    }).map((question) => ({ id: question.id, question: question.question })),
    adopted: adoptedAssumptionsOf(triage),
  };
}

// The reviewer's prompt section. Null when there is no design to review — a
// section of two empty lists would only say so at length.
export function renderDesignReviewTargets(
  priorOutputs: PriorOutputs,
  producer: string = HIGH_LEVEL_PRODUCER,
  reviewAndDo = false,
): string | null {
  const targets = designReviewTargets(priorOutputs, producer);
  if (reviewAndDo) {
    return [
      '## Independent review',
      'Review the whole design, including failure paths and recovery. Assess every assigned obligation. Use cr_record for the full architecture and supporting records.',
      ...(targets.mustAnswer.length > 0
        ? ['Answer these in mustAnswer on approval.', ...questionLines(targets.mustAnswer)]
        : []),
      ...adoptedLines(targets),
    ].join('\n');
  }
  if (
    targets.sections.length === 0 &&
    targets.mustAnswer.length === 0 &&
    targets.adopted.length === 0
  ) {
    return null;
  }
  return [
    '## Anchors and must-answer questions',
    '',
    'Your submit is checked against these two lists. Copy the ids exactly as they are written here.',
    '',
    '**Comment anchors.** Every `comments[].sectionId` is one of these — one per `## ` heading the design renders, grouped by document:',
    ...anchorLines(targets.sections),
    '',
    '**Must-answer questions.** An approval answers every one in `mustAnswer`, with `questionId` exactly as listed; a `revise` may leave them, because they go back with the design. An id not listed here is refused:',
    ...questionLines(targets.mustAnswer),
    ...adoptedLines(targets),
  ].join('\n');
}

// Only when there are any: a paragraph saying "none" about a thing the
// reviewer was never going to look for would be noise.
function adoptedLines(targets: DesignReviewTargets): string[] {
  if (targets.adopted.length === 0) return [];
  const where = targets.sections.some((section) => section.id === ASSUMPTIONS_ANCHOR)
    ? `in a comment on \`${ASSUMPTIONS_ANCHOR}\`, where the design lists them`
    : 'in a comment on the section it affects';
  return [
    '',
    `**Requester questions Rogo answered.** The design triage asked the requester these and marked them non-blocking. Rogo adopted the assumption stated with each, and the design proceeds on it. They are not must-answer questions: leave them out of \`mustAnswer\`. If an assumption is wrong for this design, say so ${where}:`,
    adoptedAssumptionList(targets.adopted),
  ];
}

function anchorLines(sections: DesignReviewTargets['sections']): string[] {
  if (sections.length === 0) return ['- None — the design rendered no sections.'];
  const byDoc = new Map<string, string[]>();
  for (const section of sections) {
    const ids = byDoc.get(section.doc) ?? [];
    ids.push(`\`${section.id}\``);
    byDoc.set(section.doc, ids);
  }
  return [...byDoc].map(([doc, ids]) => `- \`${doc}\`: ${ids.join(', ')}`);
}

function questionLines(questions: DesignReviewTargets['mustAnswer']): string[] {
  if (questions.length === 0) {
    return ['- None — the design left no must-answer questions, so `mustAnswer` stays empty.'];
  }
  // One line each: a question a model wrote may carry its own line breaks,
  // and a list item that wraps into the next reads as two questions.
  return questions.map(
    (question) => `- \`${question.id}\` — ${collapseWhitespace(question.question)}`,
  );
}
