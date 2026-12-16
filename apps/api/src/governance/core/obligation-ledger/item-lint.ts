// What the document lint says about a document's obligation list (design-review-convergence
// Phase 7, 7.1 / 7.11; obligation-readability 4.2) — read through the same parser the extractors
// use, so the lint refuses exactly the lists that would give unstable or ambiguous ids, and the
// items a person could not scan by their title.
//
//   ERROR    a numbered list with a repeated number (1, 2, 2) or a gap (1, 3); numbered and
//            bulleted top-level items mixed in one section; a tag after a marker that is neither
//            a level, a stage nor `[in-code]` (`[xyz]`); two level tags on one item; two stage
//            tags on one item (design-levels-adoption 3.4: an item is on one stage's list, or —
//            untagged — on every stage's); an item that does not
//            open (after its tags) with a bold title ending in `.` / `!` / `?` —
//            `**A start is claimed once.**`, the title the obligations list shows
//            (`hasSentenceLabel`, the rule `splitObligation` cuts the title by).
//            `documents:lint --fix` never invents one. A `judgement` obligation — tagged
//            `[judgement]`, or untagged under frontmatter `level: judgement` — that states no
//            `To hold:` condition (`statedToHold`, verified-review-cycle 4.5): a judgement no later
//            check can test blocks nothing, so it is `[non-blocking]` or it goes. A table item —
//            one whose text has an `Answer:` line (`Answer: table — <columns>`) — of any level
//            (design-levels-adoption 6.2: an obligation is one fact a central check decides or one
//            yes/no question; no document has a table item now, and nothing reads a table answer).
//   WARNING  a bulleted list — its ids are positions, so inserting an item renumbers every one
//            after it (`documents:lint --fix` numbers it); a numbered list out of order (rendered
//            Markdown shows positions, not the numbers written); `[in-code]` on an item of a
//            document that is not `answeredInWork: true`, where it changes nothing; an item
//            whose lead — its text before its first sub-bullet, title included — runs past
//            ITEM_LEAD_WORDS words: the specifics belong in sub-bullets, one fact each;
//            frontmatter `level` on a `reference` (it lists nothing) or on an `info` document (it
//            raises a guideline to a level that is answered);
//            implementation detail (`IMPLEMENTATION_DETAIL`: a timeout, a log line, a span, a
//            per-operation bound) in role text a design level or every reviewer reads
//            (`designer:`, `solution_architect:`, `detailed_design:`, `reviewer:`), or in an item
//            tagged `[architect]` / `[design]` — it is judged against the diff: a `[code]` item,
//            or text under `coder:` and the code review keys.

import {
  type CompiledDocument,
  hasSentenceLabel,
  OBLIGATION_LEVELS,
  OBLIGATION_STAGES,
} from '@rogo/api-schemas';
import { firstLine, quoted } from '@rogo/api-schemas/primitives';

import type { ObligationSource } from './extract.js';
import { ANSWERED_IN_CODE_TAG, OBLIGATION_EXTRACTORS, obligationsOf } from './extract.js';
import type { ListItem } from './items.js';
import { sectionItems } from './items.js';
import { isObligationLevel } from './level.js';
import { isObligationStage } from './stage.js';
import { statedToHold } from './to-hold.js';

export interface ItemLintResult {
  errors: string[];
  warnings: string[];
}

// What the item lint reads: the obligation source, and the role text where the document has it.
export type ItemLintSource = ObligationSource & Partial<Pick<CompiledDocument, 'activities'>>;

const LEVEL_TAGS = OBLIGATION_LEVELS.map((level) => `[${level}]`).join(', ');
const STAGE_TAGS = OBLIGATION_STAGES.map((stage) => `[${stage}]`).join(', ');
const IN_CODE = `[${ANSWERED_IN_CODE_TAG}]`;
// A tag close to a level, as an author is likely to misspell it → the level meant.
const NEAR_LEVELS: ReadonlyMap<string, string> = new Map([
  ['judgment', 'judgement'],
  ['judge', 'judgement'],
  ['nonblocking', 'non-blocking'],
  ['non_blocking', 'non-blocking'],
  ['nb', 'non-blocking'],
  ['advisory', 'non-blocking'],
  ['optional', 'non-blocking'],
]);
// A tag close to a stage → the stage meant.
const NEAR_STAGES: ReadonlyMap<string, string> = new Map([
  ['arch', 'architect'],
  ['architecture', 'architect'],
  ['solution', 'architect'],
  ['solution-architect', 'architect'],
  ['detailed-design', 'design'],
  ['detailed', 'design'],
  ['dd', 'design'],
  ['plan', 'design'],
  ['developer', 'code'],
  ['coder', 'code'],
  ['implementation', 'code'],
  ['code-review', 'code'],
]);

// Implementation detail (design-levels-adoption 3.3): what code review judges against the diff,
// never a design level. A small, explicit vocabulary, so it flags only what it names (principle 2).
const IMPLEMENTATION_DETAIL: readonly { name: string; pattern: RegExp }[] = [
  { name: 'a timeout', pattern: /\btime-?outs?\b/i },
  { name: 'a log line', pattern: /\blog (?:lines?|levels?|messages?)\b/i },
  { name: 'a span', pattern: /\bspan\b|\b(?:otel|trace|tracing|child|root) spans\b/i },
  {
    name: 'a per-operation bound',
    pattern: /\bper[- ]operation\b|\bretry (?:counts?|budgets?|limits?)\b|\bbackoff\b/i,
  },
];
// The role keys whose text a design level or every reviewer reads.
const DESIGN_LEVEL_KEYS: readonly string[] = [
  'designer',
  'solution_architect',
  'detailed_design',
  'reviewer',
];
// The stages that are a design level's.
const DESIGN_STAGES: ReadonlySet<string> = new Set(['architect', 'design']);
// How many words an item's lead (title + its short sentences) may run before the lint asks for
// sub-bullets.
const ITEM_LEAD_WORDS = 60;
// An item's text in a finding: quoted, on one line, at most this long inside the quotes.
const ITEM_EXCERPT_MAX = 60;
// What opens the line an item once asked for a table answer with (`Answer: table — <columns>`).
const ANSWER_PREFIX = 'Answer:';

export function lintObligationItems(doc: ItemLintSource): ItemLintResult {
  const result: ItemLintResult = { errors: [], warnings: [] };
  lintDocumentLevel(doc, result);
  lintJudgements(doc, result);
  lintTables(doc, result);
  lintRoleText(doc, result);
  const heading = OBLIGATION_EXTRACTORS[doc.kind].listSection;
  if (heading === null) return result;
  const items = sectionItems(doc.body, heading);
  if (items.length === 0) return result;
  const where = `${doc.sourceFile}: \`## ${heading}\``;

  for (const item of items) {
    lintTags(where, item, doc.answeredInWork === true, result);
    lintStageDetail(where, item, result);
    lintShape(where, item, result);
  }

  const numbered = items.filter((item) => item.marker === 'numbered');
  if (numbered.length > 0 && numbered.length < items.length) {
    const bulleted = items.length - numbered.length;
    result.errors.push(
      `${where}: numbered and bulleted items mixed (${String(numbered.length)} numbered, ${String(bulleted)} bulleted) — number every item 1..${String(items.length)}`,
    );
  } else if (numbered.length === 0) {
    result.warnings.push(
      `${where}: ${String(items.length)} bulleted item(s) — each is an obligation identified by its position, so an insertion renumbers the rest; number them (\`pnpm documents:lint --fix\`)`,
    );
  } else {
    lintNumbering(
      where,
      numbered.map((item) => item.n ?? 0),
      result,
    );
  }
  return result;
}

// Frontmatter `level` sets the level of untagged items: meaningless where a document lists
// nothing, and a raise past what an `info` document says it is.
function lintDocumentLevel(doc: ObligationSource, result: ItemLintResult): void {
  if (doc.level === undefined) return;
  if (doc.kind === 'reference') {
    result.warnings.push(
      `${doc.sourceFile}: \`level: ${doc.level}\` on a reference document — it owes no obligation, so the level changes nothing; remove it`,
    );
  } else if (doc.severity === 'info' && doc.status !== 'draft') {
    result.warnings.push(
      `${doc.sourceFile}: \`level: ${doc.level}\` on an info document — its items become owed answers instead of guidelines; raise its severity, or remove the level`,
    );
  }
}

// A `judgement` obligation states the condition it is held to (`To hold: …`): what a reviewer's
// blocking finding on it names in a form a later check can test. Without one it is no judgement.
function lintJudgements(doc: ObligationSource, result: ItemLintResult): void {
  for (const obligation of obligationsOf(doc)) {
    if (obligation.level !== 'judgement' || statedToHold(obligation.text) !== null) continue;
    const where =
      doc.kind === 'rule' ? '`## Statement`' : `item ${quoted(obligation.text, ITEM_EXCERPT_MAX)}`;
    result.errors.push(
      `${doc.sourceFile}: \`${obligation.id}\` is a judgement (${where}) but states no condition — add a line \`To hold: …\` saying what a later check tests (the spec that keeps it, a file that must exist, a claim), or make it [non-blocking]`,
    );
  }
}

// No item asks for its answer as a table (design-levels-adoption 3.3, 6.2): an obligation is one
// fact a central check decides or one yes/no question the reviewer judges. An item with an
// `Answer:` line — the table declaration `Answer: table — <columns>` — is refused, whatever its
// level: nothing reads a table answer any more.
function lintTables(doc: ObligationSource, result: ItemLintResult): void {
  for (const obligation of obligationsOf(doc)) {
    if (!declaresAnswerShape(obligation.text)) continue;
    result.errors.push(
      `${doc.sourceFile}: \`${obligation.id}\` asks for its answer as a table (an \`Answer:\` line) — an obligation is one fact a check decides or one yes/no question: ask the design one question at its level, make each check the table asked for a numbered \`[code]\` item code review judges against the diff, and drop the line`,
    );
  }
}

// Whether an item's text has an `Answer:` line: at its start, at the start of a line, or opening a
// folded sub-bullet (`- Answer: …`).
function declaresAnswerShape(text: string): boolean {
  return text.split('\n').some((raw) => {
    let line = raw.trimStart();
    if (line.startsWith('- ') || line.startsWith('* ')) line = line.slice(2).trimStart();
    return line.startsWith(ANSWER_PREFIX);
  });
}

// The implementation detail a text names, by its vocabulary name; [] when none.
function implementationDetailIn(text: string): string[] {
  return IMPLEMENTATION_DETAIL.filter((entry) => entry.pattern.test(text)).map(
    (entry) => entry.name,
  );
}

// Role text a design level or every reviewer reads names no implementation detail: that is judged
// against the diff, by code review.
function lintRoleText(doc: ItemLintSource, result: ItemLintResult): void {
  const activities = new Map(Object.entries(doc.activities ?? {}));
  for (const key of DESIGN_LEVEL_KEYS) {
    const text = activities.get(key);
    if (text === undefined) continue;
    const named = implementationDetailIn(text);
    if (named.length === 0) continue;
    const readers =
      key === 'reviewer' ? 'every reviewer, the design reviews included' : 'a design level';
    result.warnings.push(
      `${doc.sourceFile}: \`activities.${key}\` names implementation detail (${named.join(', ')}), which ${readers} reads — it is judged against the diff: say it under \`coder:\` and the code review keys (\`code_review_l1\`, \`code_review_l2\`, \`code_review_l3\`), or as a \`[code]\` item`,
    );
  }
}

// An item tagged with a design level's stage names no implementation detail.
function lintStageDetail(where: string, item: ListItem, result: ItemLintResult): void {
  const stage = item.tags.find((tag) => DESIGN_STAGES.has(tag));
  if (stage === undefined) return;
  const named = implementationDetailIn(item.text);
  if (named.length === 0) return;
  result.warnings.push(
    `${where}: item ${quoted(item.text, ITEM_EXCERPT_MAX)} is tagged [${stage}] but names implementation detail (${named.join(', ')}) — tag it [code]: code review judges it against the diff`,
  );
}

// A tag after the marker is a level, a stage, or `[in-code]` — at most one level and one stage per
// item, and `[in-code]` only where the document is answered in the work.
function lintTags(where: string, item: ListItem, inWork: boolean, result: ItemLintResult): void {
  const named = `${where}: item ${quoted(item.text, ITEM_EXCERPT_MAX)}`;
  for (const tag of item.tags) {
    if (tag !== ANSWERED_IN_CODE_TAG && !isObligationLevel(tag) && !isObligationStage(tag)) {
      result.errors.push(
        `${named} opens with unknown tag [${tag}] — a tag after the marker is a level (${LEVEL_TAGS}), a stage (${STAGE_TAGS}) or ${IN_CODE}${tagHint(tag)}`,
      );
    }
  }
  const levels = item.tags.filter((tag) => isObligationLevel(tag));
  if (levels.length > 1) {
    const written = levels.map((tag) => `[${tag}]`).join(' ');
    result.errors.push(
      `${named} carries ${String(levels.length)} level tags (${written}) — give it one`,
    );
  }
  const stages = item.tags.filter((tag) => isObligationStage(tag));
  if (stages.length > 1) {
    const written = stages.map((tag) => `[${tag}]`).join(' ');
    result.errors.push(
      `${named} carries ${String(stages.length)} stage tags (${written}) — an item is on one stage's list; tag it with the one stage it applies to, or leave it untagged for every stage`,
    );
  }
  if (!inWork && item.tags.includes(ANSWERED_IN_CODE_TAG)) {
    result.warnings.push(
      `${named} is tagged ${IN_CODE}, but the document is not \`answeredInWork: true\` — the tag changes nothing; remove it, or mark the document`,
    );
  }
}

// The tag an unknown one is likely a misspelling of, as a hint; '' when none is near.
function tagHint(tag: string): string {
  const lower = tag.toLowerCase();
  const meant =
    isObligationLevel(lower) || isObligationStage(lower)
      ? lower
      : (NEAR_LEVELS.get(lower) ?? NEAR_STAGES.get(lower));
  return meant === undefined ? '' : ` — did you mean [${meant}]?`;
}

// An item opens with its title, a bold sentence of its own; its lead stays short, the specifics
// go in sub-bullets.
function lintShape(where: string, item: ListItem, result: ItemLintResult): void {
  const named = `${where}: item ${quoted(item.text, ITEM_EXCERPT_MAX)}`;
  if (!hasSentenceLabel(item.text)) {
    result.errors.push(
      `${named} has no title — open it with a bold sentence of its own, a plain-words claim ending in . ! or ? (\`**A start is claimed once.**\`)`,
    );
  }
  const words = leadWords(item.text);
  if (words > ITEM_LEAD_WORDS) {
    result.warnings.push(
      `${named} runs ${String(words)} words before any sub-bullet — keep the title and at most two short sentences, and move the specifics (files, names, edge cases) into sub-bullets, one fact each`,
    );
  }
}

// The words of an item's lead: its text up to its first folded sub-bullet (the parser puts each
// on a line of its own), title included. A code span is as many words as it has spaces.
function leadWords(text: string): number {
  const lead = firstLine(text);
  return lead.split(/\s+/).filter((word) => word !== '').length;
}

// A numbered list must be 1..k, each number once; out of order is a warning.
function lintNumbering(where: string, numbers: readonly number[], result: ItemLintResult): void {
  const repeated = [...new Set(numbers.filter((n, index) => numbers.indexOf(n) !== index))];
  if (repeated.length > 0) {
    result.errors.push(
      `${where}: item number(s) ${repeated.join(', ')} used more than once — each item keeps one number for good`,
    );
  }
  if (numbers.includes(0)) {
    result.errors.push(`${where}: item numbered 0 — numbering starts at 1`);
  }
  const present = new Set(numbers);
  const highest = Math.max(...numbers);
  const missing: number[] = [];
  for (let n = 1; n <= highest; n += 1) if (!present.has(n)) missing.push(n);
  if (missing.length > 0) {
    result.errors.push(
      `${where}: item numbering has a gap — ${missing.join(', ')} missing (1..${String(highest)} expected)`,
    );
  }
  if (repeated.length === 0 && missing.length === 0 && !ascending(numbers)) {
    result.warnings.push(
      `${where}: items are numbered out of order (${numbers.join(', ')}) — rendered Markdown shows positions, not these numbers`,
    );
  }
}

function ascending(numbers: readonly number[]): boolean {
  return numbers.every((n, index) => index === 0 || n > (numbers.at(index - 1) ?? 0));
}
