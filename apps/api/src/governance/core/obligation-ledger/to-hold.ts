// What would make a `judgement` item hold (verified-review-cycle 4.5) — the two places it is
// written, and the one test of whether it can be checked.
//
//   the document   a `judgement` obligation states the condition it is held to: a line of its own
//                  opening `To hold:` — an item's sub-bullet (`- To hold: …`), a rule statement's
//                  paragraph or line. The lint refuses a `judgement` without one
//                  (`statedToHold`); the reviewer reads it on the list.
//   the finding    a reviewer blocks on a `judgement` item only through a blocking finding whose
//                  `toHold` a later check can test (`checkableToHold`): it names, in backticks,
//                  at least one thing the citation reader resolves — a repository file (`path`,
//                  `path:line`, `path#Section`, `path — test name`: the spec that will keep it,
//                  the file that must exist) or a claim (`claim:<id>`). Its existence is not asked
//                  here: a spec the developer has not written yet is checked at code review.
//
// Pure. The locator grammar is the citation reader's (`parseLocator`), never a copy.

import { isClaimLocator, parseLocator } from '../../../shared/core/domain/citation/index.js';

// A code span on one line: what a `toHold` names a thing by.
const CODE_SPAN = /`([^`\n]+)`/g;
// The opening of the condition a `judgement` obligation states: `To hold:` and some text, at the
// start of the text, of a line, of a folded sub-bullet, or after a sentence of the same paragraph.
const STATED_TO_HOLD = /(?:^|[\s-])To hold:[ \t]*(\S[^\n]*)/;

/** The condition a `judgement` obligation's text states after `To hold:`, trimmed; null when none. */
export function statedToHold(text: string): string | null {
  const stated = STATED_TO_HOLD.exec(text)?.[1]?.trim() ?? '';
  return stated === '' ? null : stated;
}

/**
 * The things a `toHold` names that a later check can test, as written in their backticks: each a
 * repository file the citation reader reads as a path (not a bare word) or a claim. `[]` when it
 * names none — a toHold that is prose alone.
 */
export function checkableTargetsOf(toHold: string | null | undefined): string[] {
  if (toHold == null) return [];
  const targets: string[] = [];
  for (const match of toHold.matchAll(CODE_SPAN)) {
    const span = match[1]?.trim() ?? '';
    if (span === '' || targets.includes(span)) continue;
    const locator = parseLocator(span);
    if (isClaimLocator(locator)) targets.push(span);
    else if (locator.path !== null && locator.path !== '' && locator.bare !== true) {
      targets.push(span);
    }
  }
  return targets;
}

/** Whether a `toHold` names at least one thing a later check can test (`checkableTargetsOf`). */
export function checkableToHold(toHold: string | null | undefined): boolean {
  return checkableTargetsOf(toHold).length > 0;
}
