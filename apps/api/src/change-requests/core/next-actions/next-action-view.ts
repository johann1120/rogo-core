// A change request's next action as the facts give it (`CrNextAction`, _plans/next-actions.md 4.5,
// 8.1): a view of what its cause's subject offers, never a list of its own. The facts
// (`agent-interface/facts.ts`) name each cause's own words — the interface tool that fits it, the
// others, a link, a sentence — and this turns them and the subject's offers into the next action:
// for a cause a subject decides (a park, a ticket, an ask), its primary offer; for any other, the
// cause's own tool with the subject's offers beside it.

import type { ActionOffer, CrNextAction, RedoPreview } from '@rogo/api-schemas';

import { whatARetryDrops } from '../agent-interface/retry-drops.js';

// What a cause says to do, in the interface's tools: `tool` null when there is nothing to call.
export interface CauseWords {
  tool: string | null;
  also: string[];
  link: string | null;
  says: string;
}

export function causeWords(
  tool: string | null,
  says: string,
  also: string[] = [],
  link: string | null = null,
): CauseWords {
  return { tool, also, link, says };
}

// The next action of a cause: `decided` — the subject's primary offer decides it (a park's,
// a ticket's, an ask's); otherwise the cause's words lead and the offers ride along.
export function crNextActionOf(
  words: CauseWords,
  offers: readonly ActionOffer[],
  decided: boolean,
): CrNextAction {
  const own: CrNextAction = { ...words, also: [...words.also], offers: [...offers] };
  if (!decided) return own;
  const first = offers.find((offer) => offer.primary) ?? offers[0];
  if (first === undefined) return own;
  const drops = first.consequence.drops === null ? '' : ` ${first.consequence.drops}`;
  const others = offers.filter((offer) => offer !== first).map((offer) => offer.label);
  const rest = others.length === 0 ? '' : ` Or: ${others.join(', ')}.`;
  // A page to open is handed over, never sent — the cause's own link first (an editor ticket's is
  // the viewer's editor link, which no offer carries).
  if (first.mode === 'navigate')
    return {
      tool: null,
      also: ['next_actions'],
      link: words.link ?? first.href,
      says: `${first.label}: ${first.meaning}${rest}`,
      offers: [...offers],
    };
  return {
    tool: 'act',
    also: ['next_actions'],
    link: words.link,
    says: `${first.label}: ${first.meaning}${drops} Send it with act (kind ${first.kind}).${rest}`,
    offers: [...offers],
  };
}

// `explain_cr`'s next action once the redo's preview is read: a retry that drops finished work is
// never suggested on its own word (push-failure-and-redo-recovery 4.2).
export function nextActionWithPreview(
  next: CrNextAction,
  preview: Pick<RedoPreview, 'target' | 'branch' | 'verdicts'> | null,
): CrNextAction {
  if (next.tool !== 'retry_step' || preview === null) return next;
  const drops = whatARetryDrops(preview);
  if (drops === null) return next;
  return {
    tool: 'redo_preview',
    also: ['retry_step', 'explain_cr', 'cr_logs'],
    link: next.link,
    says: `A retry is not just this step: ${drops} Read the preview first; retry only if losing that is meant.`,
    offers: next.offers,
  };
}
