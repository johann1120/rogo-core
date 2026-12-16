import type { Claim, DeveloperDeviation } from '@rogo/api-schemas';

import { behaviourExpectedText } from '../domain/behaviour-claim-text.js';

// Markdown for list-of-facts fields (`facts()` in `@rogo/api-schemas`) — one
// renderer so every activity's documents draw a list the same way, and so a
// field that becomes a list never prints as `a,b,c` through a template
// literal.

export function facts(items: readonly string[]): string {
  return items.map((item) => `- ${item}`).join('\n');
}

// One fact reads as a line; two or more read as bullets.
export function factsInline(items: readonly string[]): string {
  const [only] = items;
  return items.length === 1 && only !== undefined ? only : facts(items);
}

// A facts list that ends a bullet of its own (a review comment's row): one
// fact stays on the row's line, two or more nest as sub-bullets under it.
export function factsUnder(items: readonly string[]): string {
  const [only] = items;
  if (items.length === 1 && only !== undefined) return only;
  const nested = items.map((item) => `  - ${item}`).join('\n');
  return `\n${nested}`;
}

// A row's trailing facts (`- **id** — …`): one fact stays on the row after a
// dash, two or more nest as sub-bullets under it.
export function factsAfterDash(items: readonly string[]): string {
  const under = factsUnder(items);
  return items.length === 1 ? ` — ${under}` : under;
}

// A facts list that may legitimately be empty (non-goals, must-read docs):
// the empty text says what "nothing" means here, never a blank section.
export function factsOr(items: readonly string[], empty: string): string {
  return items.length === 0 ? empty : facts(items);
}

// One cell of a markdown table: a pipe in it would silently split the row it is in, and a line
// break would end the row. Escape each entry on its own and join entries after (`<br>`), so the
// join is the one piece of markup a cell carries unescaped.
export function escapeCell(text: string): string {
  return text.replaceAll('|', String.raw`\|`).replaceAll('\n', ' ').trim();
}

// A design's "Current behaviour" (verified-review-cycle 1.3, 11.1): one row per claim — what it
// says, where, what it asserts and the places that show it. One renderer for every doer that
// states claims (the detailed design, the high-level design), so a claim reads the same in both.
export function renderClaimsTable(claims: readonly Claim[]): string {
  if (claims.length === 0) return 'None stated.';
  const headers = ['Claim', 'Kind', 'Statement', 'Subject', 'Expected', 'Locators'];
  const rows = claims.map((claim) => [
    claim.id,
    claim.kind,
    escapeCell(claim.statement),
    subjectCell(claim.subject),
    escapeCell(expectedText(claim)),
    claim.locators.length === 0
      ? '—'
      : claim.locators.map((locator) => escapeCell(code(locator))).join(', '),
  ]);
  return [headers, headers.map(() => '---'), ...rows]
    .map((cells) => `| ${cells.join(' | ')} |`)
    .join('\n');
}

function subjectCell(subject: Claim['subject']): string {
  const symbol = subject.symbol === undefined ? '' : ` · ${code(subject.symbol)}`;
  return escapeCell(`${code(subject.path)}${symbol}`);
}

// What a claim asserts, in its kind's own words.
function expectedText(claim: Claim): string {
  switch (claim.kind) {
    case 'exists': {
      return claim.expected ? 'present' : 'absent';
    }
    case 'fields': {
      return claim.expected.map((field) => code(field)).join(', ');
    }
    case 'order': {
      return claim.expected.map((step) => code(step)).join(' before ');
    }
    case 'setting': {
      return code(JSON.stringify(claim.expected));
    }
    case 'command': {
      const { script, flag } = claim.expected;
      return flag === undefined ? code(script) : `${code(script)} ${code(flag)}`;
    }
    case 'shell_flag': {
      const { flag, value } = claim.expected;
      return value === undefined ? code(flag) : code(`${flag}=${value}`);
    }
    case 'area': {
      return code(claim.expected);
    }
    case 'doc_fact': {
      return `"${claim.expected}"`;
    }
    // The behaviour kinds (verified-review-cycle 11.3).
    case 'can_throw':
    case 'reachable':
    case 'failure':
    case 'retention': {
      return behaviourExpectedText(claim, code);
    }
    default: {
      return claim satisfies never;
    }
  }
}

function code(text: string): string {
  return `\`${text}\``;
}

// The design or plan guidance a developer's code departs from, each with what it does instead and
// why (design-levels-adoption 7.3) — one list for the changes document and the code review's brief.
export function renderDeviationList(deviations: readonly DeveloperDeviation[]): string {
  return deviations
    .map(
      (deviation) =>
        `- **${deviation.guidance}** — instead: ${deviation.instead} Why: ${deviation.why}`,
    )
    .join('\n');
}
