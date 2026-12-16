// The fit judge through Ask (_plans/plans-in-rogo-work-units.md, 3.2): the `plan_fit_judge` purpose
// — no tools, the configured model and its fallbacks, shape repair and bounded tries are `ask()`'s.
// The instructions are `plan_fit_judge.md` under PROMPT_ROOT, read on every question as the other
// prompts are, so an edited prompt reaches the next check; the facts follow them, bounded.

import { readFile } from 'node:fs/promises';
import path from 'node:path';

import { type PlanFitAnswer, planFitAnswerSchema } from '@rogo/api-schemas';
import { truncate } from '@rogo/api-schemas/primitives';

import { ask } from '../../../models/core/ask/ask.js';
import type {
  PlanFitJudge,
  PlanFitQuestion,
  PlanFitReply,
} from '../../core/ports/PlanFitJudge.port.js';

export const PLAN_FIT_PURPOSE = 'plan_fit_judge';
const PROMPT_FILE = 'plan_fit_judge.md';
const TEXT_MAX = 600;
const GUIDANCE_MAX = 1500;
const OPEN_MAX = 15;

const EXAMPLE: PlanFitAnswer = {
  newAreas: [
    { area: 'A2', verdict: 'justified', reason: 'A distinct refund-audit branch under Billing.' },
  ],
  workItems: [
    {
      workItem: 'W1',
      verdict: 'right_size',
      reason: 'One table and one button: one pull request.',
    },
  ],
};

const shown = (text: string | null, max = TEXT_MAX): string =>
  text === null || text.trim() === '' ? '(none)' : truncate(text.trim(), max, { noting: true });

// The facts, as the instructions name them.
export function factsOf(question: PlanFitQuestion): string {
  const areas = question.areas.map(
    (area) =>
      `- ${area.ref} "${area.title}" — ${area.areaId ?? 'NEW'}, parent ${area.parentRef ?? '(root)'}. Description: ${shown(area.description)}`,
  );
  const items = question.workItems.flatMap((i) => [
    `- ${i.ref} (${i.kind}) "${i.title}", product areas [${i.productAreaRefs.join(', ')}], phases ${i.phaseIds.join(', ')}`,
    `  What's needed: ${shown(i.description)}`,
    `  Proposed approach: ${shown(i.guidance, GUIDANCE_MAX).replaceAll('\n', '\n  ')}`,
  ]);
  const phases = question.phases.map(
    (p) => `- ${p.id} "${p.title}" (${p.workItemRef}): ${shown(p.summary)}`,
  );
  const existing =
    question.existing.length === 0
      ? ['(the product has no areas yet)']
      : question.existing.flatMap((f) => [
          `- ${f.id} "${f.title}" — path ${f.path.join(' / ')}, parent ${f.parentId ?? '(root)'}: ${shown(f.description)}`,
          `  Open work items: ${
            f.openWorkItems.length === 0
              ? '(none)'
              : f.openWorkItems
                  .slice(0, OPEN_MAX)
                  .map((w) => `${w.displayNumber} ${w.title}`)
                  .join('; ')
          }`,
        ]);
  const refused =
    question.refused === undefined
      ? []
      : [
          '',
          '## Your last answer was refused',
          '',
          `${question.refused}. Answer again: one verdict for every new area and every work item, naming only these refs and area ids.`,
        ];
  return [
    `## The plan: ${question.planTitle}`,
    '',
    '### Its product areas',
    '',
    ...areas,
    '',
    '### Its work items',
    '',
    ...items,
    '',
    '### Its phases',
    '',
    ...phases,
    '',
    "## The product's area hierarchy",
    '',
    ...existing,
    ...refused,
  ].join('\n');
}

export class AskPlanFitJudge implements PlanFitJudge {
  constructor(private readonly promptRoot: string) {}

  private async instructions(): Promise<string> {
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- one fixed name under the configured root
    return await readFile(path.join(this.promptRoot, PROMPT_FILE), 'utf8');
  }

  async judge(
    question: PlanFitQuestion,
    accept: (answer: PlanFitAnswer) => string | null,
    signal?: AbortSignal,
  ): Promise<PlanFitReply> {
    const instructions = await this.instructions();
    const answer = await ask({
      purpose: PLAN_FIT_PURPOSE,
      prompt: `${instructions.trimEnd()}\n\n${factsOf(question)}\n`,
      output: {
        description:
          'One verdict for every new product area (`newAreas`) and every work item (`workItems`) of the plan, each with a one-sentence reason.',
        schema: planFitAnswerSchema,
        example: EXAMPLE,
      },
      scope: question.scope,
      // No time limit: a plan's verdicts are a long answer (a 6-item, 13-phase plan ran past the
      // 20 s ASK_TIMEOUT_MS every time on prod). The caller's signal still stops it.
      timeoutMs: null,
      accept,
      ...(signal !== undefined && { signal }),
    });
    return answer.ok ? { ok: true, answer: answer.value } : { ok: false, cause: answer.reason };
  }
}
