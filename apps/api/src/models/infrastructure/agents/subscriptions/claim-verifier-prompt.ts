// The reading claim verifier's questions, how its answer is read, and how that answer is compared
// to what the claim asserts (verified-review-cycle 3.2).
//
// One OPEN question per claim, built from its kind and subject WITHOUT its answer: never the
// claim's statement, its `expected` or its locators. The accepted known facts on its file's
// functional area (10.2) come before the questions, as context to check, never as an answer. An `order` claim asks "which runs first: A or
// B?" with the two named in code-unit order, so the order asked never gives the claimed one away.
// A re-run on counter-evidence (3.4) adds the author's statement and the places it points at,
// labelled as the author's word: they are where to look, never evidence. A re-run on a reviewer's
// challenge (3.5) adds the places the reviewer points at and the earlier answer — no statement, no
// argument: the question stays open.
//
// The answer is one JSON object, read from the run's final text with `readJsonReply` against
// `verifierAnswerSchema`: per question a certificate — premises, the path traced (`path:line` and
// what it shows per step), every file read — and the answer in the shape the question asks.
// `verdictOf` compares that answer to the claim's `expected`, here and not in the model.
//
// `CLAIM_VERIFIER_PROMPT_VERSION` names this question: it is recorded on every verdict, and changes
// with any change to what the verifier is asked or how its answer is read.

import type { ClaimEvidenceSpan, ClaimVerdictValue } from '@rogo/api-schemas';
import { FAILURE_OUTCOMES } from '@rogo/api-schemas';
import { collapseWhitespace, normalizeRepoPath, oneLine } from '@rogo/api-schemas/primitives';
import { z } from 'zod';

import type {
  ClaimVerification,
  ClaimVerifierItem,
  ClaimVerifierKnownFact,
} from '../../../../governance/core/ports/ClaimVerifier.port.js';
import { parseLocator } from '../../../../shared/core/domain/citation/index.js';
import { failureEvidence } from '../../../../shared/core/domain/failure-evidence.js';

// @2: a challenge's re-run (3.5) is asked with the reviewer's places.
// @3: a question is asked with the accepted known facts on its file's functional area (10.2).
// @4: the behaviour kinds (11.3) — can_throw, reachable, failure, retention — each asked as an open
// question and held to its certificate (`certificateGap`).
export const CLAIM_VERIFIER_PROMPT_VERSION = 'claim-verifier@5';

// What one known fact's quote is shown of.
const FACT_QUOTE_CHARS = 600;

// What one verification keeps of the model's words.
const ANSWER_CHARS = 300;
const STEP_CHARS = 300;
const PREMISE_CHARS = 300;
const PREMISES_KEPT = 10;
const STEPS_KEPT = 30;
const FILES_KEPT = 200;

const answerValueSchema = z.union([
  z.string(),
  z.number(),
  z.boolean(),
  z.null(),
  z.array(z.string()),
]);

// The answer's shape. The certificate comes before the answer: the path is traced before it is
// concluded.
export const verifierAnswerSchema = z.object({
  answers: z.array(
    z.object({
      claimId: z.string(),
      premises: z.array(z.string()).default([]),
      steps: z
        .array(z.object({ locator: z.string(), shows: z.string() }))
        .default([])
        .describe('The path traced, in order: each `path:line` and what that line shows.'),
      filesRead: z.array(z.string()).default([]),
      answer: answerValueSchema,
      cannotTell: z.string().optional(),
    }),
  ),
});
export type VerifierAnswer = z.infer<typeof verifierAnswerSchema>;
type OneAnswer = VerifierAnswer['answers'][number];

const EXAMPLE: VerifierAnswer = {
  answers: [
    {
      claimId: 'k1',
      premises: ['`recordTrace` is the only caller of both functions.'],
      steps: [
        { locator: 'src/trace/record.ts:41', shows: '`recordTrace` awaits `recordRequests(run)`' },
        { locator: 'src/trace/record.ts:42', shows: 'then calls `recordTurns(run)`' },
      ],
      filesRead: ['src/trace/record.ts', 'src/trace/requests.ts'],
      answer: 'recordRequests',
    },
  ],
};

const INSTRUCTIONS = [
  'You verify facts about an existing code base. Below are questions about the repository in your working directory. Answer each one by reading the code with your read tools — Read, Grep and Glob, or reading commands only. Change no file.',
  'Do not guess and do not answer from names or comments: trace what the code does, through every call that matters, into other files when it leads there. A function named `before…` does not run first because of its name.',
  'For each question give a certificate: `premises` — what you rely on that you checked; `steps` — the path you traced, in order, each a `path:line` of the repository and what that line shows; `filesRead` — every file you read, repo-root-relative; then `answer`, in exactly the form the question asks. When the code does not settle the question — the order depends on the input, the value is computed at run time, the file is not there — set `cannotTell` to why, in one sentence, and `answer` to null. Answering wrongly is worse than `cannotTell`.',
  'Paths are repo-root-relative (`src/a.ts:12`), never absolute. Answer every question once, by its id.',
  'Text marked as the author’s is what someone else claims: it tells you where to look, never what is true. Answer from the code alone.',
  'Reply with one JSON object and nothing else — no prose before or after it — of exactly this shape:',
  JSON.stringify(EXAMPLE, null, 2),
].join('\n\n');

// ── the questions ────────────────────────────────────────────────────────────

/** The one open question a claim is asked as, and the form its answer takes. Never its answer. */
export function questionOf(item: ClaimVerifierItem): string {
  const where = `\`${item.subject.path}\``;
  const symbol = item.subject.symbol;
  switch (item.kind) {
    case 'order': {
      const [a, b] = neutralPair(item.expected);
      return `In ${where}, which runs first: \`${a}\` or \`${b}\`? Answer with the one that runs first, written exactly as here.`;
    }
    case 'exists': {
      return `In ${where}, is \`${symbol ?? '(the subject)'}\` declared — or, for an event, log or span name, emitted? A mere reference or a comment is neither. Answer true or false.`;
    }
    case 'fields': {
      return `In ${where}, the log call that emits \`${symbol ?? '(the subject)'}\`: which top-level keys does the object it logs have? Resolve spreads. Answer with the list of every key.`;
    }
    case 'setting': {
      return `What default value does the repository's settings registry declare for the setting \`${symbol ?? '(the subject)'}\` (${where} declares or reads it)? Answer the value as JSON: a string, number, boolean or null.`;
    }
    case 'command': {
      const { script, flag } = commandOf(item.expected);
      const flagPart =
        flag === undefined ? '' : `, and does that script's own argument parsing take \`${flag}\``;
      return `Is \`${script}\` a script of the package.json that governs ${where}${flagPart}? Answer true or false.`;
    }
    case 'shell_flag': {
      const { flag } = shellFlagOf(item.expected);
      return `In ${where}, on the shell or compose invocation that passes \`${flag}\`: what value is passed with it? Answer the value as a string, "" when the flag takes none, null when the flag is not passed there at all.`;
    }
    case 'area': {
      return `Which functional area does the repository's code map (its \`_rogo/policy.yaml\` files and the area list) give ${where}? Answer the area id.`;
    }
    case 'doc_fact': {
      const section = symbol === undefined ? '' : `, in its section \`${symbol}\``;
      return `What does ${where} say${section}? Quote the passage word for word.`;
    }
    case 'can_throw': {
      return `In ${where}, can an error escape \`${symbol ?? '(the subject)'}\` to its caller — a throw, or a rejected promise — along any path? Count an error from a call it makes that it does not catch. Answer true or false. Certificate: for true, your last step is the line that throws (or the call whose error is not caught) and the steps show no catch around it on the way out; for false, your premises name what you checked (every throw and every call that can throw, and what catches each).`;
    }
    case 'reachable': {
      const from = textField(item.expected, 'from');
      return from === undefined
        ? `Is \`${symbol ?? '(the subject)'}\` in ${where} run from anywhere in the repository outside its own declaration and tests — called, registered as a handler, mounted, or exported to something that runs it? Answer true or false. Certificate: for true, your steps are the chain from what runs it to the subject, each a \`path:line\`; for false, your premises say how you searched (the names you grepped for, and where).`
        : `In this repository, when \`${from}\` runs, is \`${symbol ?? '(the subject)'}\` in ${where} reached — called by it, directly or through other calls? Answer true or false. Certificate: for true, your steps are the call chain from \`${from}\` to the subject, each a \`path:line\`; for false, your premises say which calls of \`${from}\` you followed and why none leads there.`;
    }
    case 'failure': {
      const within = textField(item.expected, 'within');
      const inside = within === undefined ? '' : ` inside \`${within}\``;
      return `In ${where}, when the call to \`${symbol ?? '(the subject)'}\`${inside} fails (throws or rejects), what happens to the error? Answer exactly one of: "propagates" (it leaves the calling function — rethrown, wrapped or uncaught), "caught_logged" (caught there and logged or recorded, not rethrown), "caught_silent" (caught there and dropped with no log or record), "retried" (the call is tried again). Certificate: your steps include the call's line and the line that decides what happens to the error (the catch, the retry, or the function's end).`;
    }
    case 'retention': {
      const after = textField(item.expected, 'after') ?? '(the event)';
      return `In ${where}, is what \`${symbol ?? '(the subject)'}\` holds still kept after ${after}? Answer false when the code that runs on that path removes or clears it, true when nothing does. Certificate: for false, your steps end at the line that removes or clears it; for true, your premises name every place that removes or clears it and why none runs on that path.`;
    }
  }
}

// The two steps of an `order` claim in code-unit order: the question never says which is first.
function neutralPair(expected: unknown): [string, string] {
  const pair = Array.isArray(expected) ? expected.map(String) : [];
  const [x = '', y = ''] = pair;
  return x <= y ? [x, y] : [y, x];
}

// A string field of an `expected` object; '' when it is not one.
function textField(expected: unknown, key: string): string | undefined {
  if (expected === null || typeof expected !== 'object') return undefined;
  const value: unknown = Object.entries(expected).find(([name]) => name === key)?.[1];
  return typeof value === 'string' ? value : undefined;
}

function commandOf(expected: unknown): { script: string; flag?: string } {
  const flag = textField(expected, 'flag');
  return { script: textField(expected, 'script') ?? '', ...(flag !== undefined && { flag }) };
}

function shellFlagOf(expected: unknown): { flag: string; value?: string } {
  const value = textField(expected, 'value');
  return { flag: textField(expected, 'flag') ?? '', ...(value !== undefined && { value }) };
}

function codeList(locators: readonly string[]): string {
  return locators.map((locator) => `\`${oneLine(locator, 300)}\``).join(', ');
}

function itemBlock(
  item: ClaimVerifierItem,
  index: number,
  count: number,
  knownFacts: readonly ClaimVerifierKnownFact[],
): string {
  const lines = [
    `## Question ${String(index + 1)} of ${String(count)}`,
    `id: ${item.claimId}`,
    questionOf(item),
  ];
  const facts = knownFacts.filter((fact) => fact.claimIds.includes(item.claimId));
  if (facts.length > 0) {
    lines.push(
      `Known facts on this file’s functional area (above): ${codeList(facts.map((fact) => fact.key))}.`,
    );
  }
  const counter = item.counterEvidence;
  if (counter !== undefined) {
    const before = counter.previous?.answer;
    lines.push(
      [
        'Asked again: the author of a statement about this disputes the answer given before' +
          (before === undefined ? '' : ` (${quotedLine(before)})`) +
          '. The author’s statement, between its markers — what they claim, not evidence:',
        `<<<AUTHOR\n${failureEvidence(counter.statement, 400) ?? ''}\nAUTHOR>>>`,
        `The places the author points at — read each of them, and anything they lead to: ${codeList(counter.locators)}.`,
        ...((counter.previous?.evidence.length ?? 0) > 0
          ? [
              `The places the earlier answer rested on: ${codeList((counter.previous?.evidence ?? []).map((span) => spanLocator(span)))}.`,
            ]
          : []),
        'Answer the question again from the code.',
      ].join('\n'),
    );
  }
  const challenge = item.challenge;
  if (challenge !== undefined) {
    const before = challenge.previous?.answer;
    lines.push(
      [
        'Asked again: a reviewer doubts the answer given before' +
          (before === undefined ? '' : ` (${quotedLine(before)})`) +
          ` and points at these places — read each of them, and anything they lead to: ${codeList(challenge.locators)}.`,
        ...((challenge.previous?.evidence.length ?? 0) > 0
          ? [
              `The places the earlier answer rested on: ${codeList((challenge.previous?.evidence ?? []).map((span) => spanLocator(span)))}.`,
            ]
          : []),
        'Answer the question again from the code.',
      ].join('\n'),
    );
  }
  return lines.join('\n');
}

// The accepted known facts on the questions' areas (10.2): context, labelled as a person's
// acceptance of a document's words — where to look, never the answer.
function knownFactsBlock(knownFacts: readonly ClaimVerifierKnownFact[]): string | null {
  if (knownFacts.length === 0) return null;
  return [
    '## Known facts',
    'A person accepted each of these as a document’s own words, on the functional area of the files some questions are about. They are context, never an answer: where the code depends on what a document says, read the fact’s source yourself, and answer every question from the repository.',
    ...knownFacts.map((fact) => {
      const place =
        fact.source.line === undefined
          ? fact.source.path
          : `${fact.source.path}:${String(fact.source.line)}`;
      return `- \`${fact.key}\` (${fact.functionalArea}): ${oneLine(fact.statement, 400)} Source \`${place}\`: <<<QUOTE\n${failureEvidence(fact.quote, FACT_QUOTE_CHARS) ?? ''}\nQUOTE>>>`;
    }),
  ].join('\n');
}

function quotedName(name: string): string {
  return `\`${name}\``;
}

// What the mounted citation tools are for (10.6): each step of a certificate from them.
function codeToolsLine(tools: readonly string[]): string {
  const has = new Set(tools);
  return [
    `You also have the citation reader's tools: ${tools.map((tool) => quotedName(tool)).join(', ')}.`,
    ...(has.has('quote_at')
      ? [
          "- `quote_at`: the exact, numbered lines of a file — a step's `path:line` and what it shows, read straight from it.",
        ]
      : []),
    ...(has.has('locate_symbol')
      ? ['- `locate_symbol`: where a name is declared, apart from where it is only mentioned.']
      : []),
    ...(has.has('references')
      ? [
          '- `references`: every call, registration, import and re-export of a name (barrels and aliases included), never a name in a string or comment — the premises of "is it reached".',
        ]
      : []),
  ].join('\n');
}

/**
 * The question: the instructions, the accepted known facts on the questions' areas (10.2), then
 * each claim's open question. Nothing else reaches it.
 */
export function verifierPromptOf(
  items: readonly ClaimVerifierItem[],
  budget: { turnsPerClaim: number },
  knownFacts: readonly ClaimVerifierKnownFact[] = [],
  // The citation reader's tools its host mounted (10.6), by name; none: the read tools alone.
  codeTools: readonly string[] = [],
): string {
  const pace = `You have about ${String(budget.turnsPerClaim)} tool calls per question; spend them on the questions, not on the rest of the repository.`;
  const facts = knownFactsBlock(knownFacts);
  return [
    INSTRUCTIONS,
    ...(codeTools.length === 0 ? [] : [codeToolsLine(codeTools)]),
    pace,
    ...(facts === null ? [] : [facts]),
    ...items.map((item, i) => itemBlock(item, i, items.length, knownFacts)),
  ].join('\n\n');
}

// ── the answer ───────────────────────────────────────────────────────────────

/**
 * The model's answer, one verification per item it answered, in the order asked: an item it left
 * out is not here, an id it was not asked is dropped, an id answered twice keeps its first answer.
 * `cwd`: the folder it ran in, stripped from a path it wrote absolute.
 */
export function verificationsOf(
  items: readonly ClaimVerifierItem[],
  answer: VerifierAnswer,
  cwd?: string,
): ClaimVerification[] {
  return items.flatMap((item) => {
    const found = answer.answers.find((one) => one.claimId === item.claimId);
    if (found === undefined) return [];
    return [verificationOf(item, found, cwd)];
  });
}

function verificationOf(
  item: ClaimVerifierItem,
  found: OneAnswer,
  cwd?: string,
): ClaimVerification {
  const told = found.cannotTell?.trim();
  // A behaviour answer without its certificate is no answer (11.3): undeterminable, with why.
  const gap =
    told !== undefined && told !== ''
      ? null
      : certificateGap(item.kind, found.answer, found.steps.length, found.premises.length);
  const cannotTell = gap ?? told;
  const verdict =
    cannotTell !== undefined && cannotTell !== ''
      ? 'undeterminable'
      : verdictOf(item.kind, item.expected, found.answer);
  const evidence = found.steps.slice(0, STEPS_KEPT).flatMap((step) => {
    const span = spanOf(step.locator, cwd);
    return span === null ? [] : [{ ...span, found: oneLine(step.shows, STEP_CHARS) }];
  });
  const files = [
    ...found.filesRead.map((path) => repoPathOf(path, cwd)),
    ...evidence.map((span) => span.path),
  ].filter((path): path is string => path !== null);
  return {
    claimId: item.claimId,
    verdict,
    answer: oneLine(answerText(found.answer), ANSWER_CHARS),
    ...(verdict === 'undeterminable' &&
      cannotTell !== undefined &&
      cannotTell !== '' && { cannotTell: oneLine(cannotTell, ANSWER_CHARS) }),
    premises: found.premises.slice(0, PREMISES_KEPT).map((p) => oneLine(p, PREMISE_CHARS)),
    evidence,
    filesRead: [...new Set(files)].slice(0, FILES_KEPT),
  };
}

type AnswerValue = z.infer<typeof answerValueSchema>;

/**
 * What a behaviour answer (11.3) lacks of its certificate, as the question asks it; null when it
 * has it, or the kind asks none. A positive answer rests on the traced path (at least one step: the
 * throw, the chain, the catch, the removal); a negative one on what was checked (a premise or a
 * step). Counted, not judged: the steps' content is the reviewer's and the person's to read.
 */
export function certificateGap(
  kind: string,
  answer: AnswerValue,
  steps: number,
  premises: number,
): string | null {
  const positive = BEHAVIOUR_POSITIVE.get(kind);
  if (positive === undefined) return null;
  if (positive(answer)) {
    return steps > 0 ? null : 'no certificate: the answer names no `path:line` step it rests on';
  }
  return steps + premises > 0 ? null : 'no certificate: the answer names nothing it checked';
}

// Per behaviour kind, whether an answer is the positive one — the one a traced path shows.
const BEHAVIOUR_POSITIVE: ReadonlyMap<string, (answer: AnswerValue) => boolean> = new Map<
  string,
  (answer: AnswerValue) => boolean
>([
  ['can_throw', (answer) => answer === true],
  ['reachable', (answer) => answer === true],
  // Every failure outcome is shown by a line: the catch, the retry, the call left uncaught.
  ['failure', () => true],
  ['retention', (answer) => answer === false],
]);

/**
 * The verifier's answer against what the claim asserts, by kind: `holds` when it is what the claim
 * says, `refuted` when it is something else, `undeterminable` when the answer cannot be compared
 * (not of the kind's form, or — for `order` — neither of the two steps).
 */
export function verdictOf(kind: string, expected: unknown, answer: AnswerValue): ClaimVerdictValue {
  const compare = COMPARE.get(kind);
  return compare === undefined ? 'undeterminable' : compare(expected, answer);
}

type Compare = (expected: unknown, answer: AnswerValue) => ClaimVerdictValue;

const COMPARE: ReadonlyMap<string, Compare> = new Map<string, Compare>([
  ['order', compareOrder],
  ['exists', (expected, answer) => compareBoolean(expected, answer)],
  // A `command` question asks whether the claim holds as stated: true is the claim.
  ['command', (_expected, answer) => compareBoolean(true, answer)],
  ['fields', compareFields],
  ['setting', (expected, answer) => (sameScalar(answer, expected) ? 'holds' : 'refuted')],
  ['shell_flag', compareShellFlag],
  ['area', compareText],
  ['doc_fact', compareQuote],
  ['can_throw', (expected, answer) => compareBoolean(expected, answer)],
  ['reachable', (expected, answer) => compareBoolean(booleanField(expected, 'reachable'), answer)],
  ['failure', compareFailure],
  ['retention', (expected, answer) => compareBoolean(booleanField(expected, 'retained'), answer)],
]);

function booleanField(expected: unknown, key: string): boolean | undefined {
  if (expected === null || typeof expected !== 'object') return undefined;
  const value: unknown = Object.entries(expected).find(([name]) => name === key)?.[1];
  return typeof value === 'boolean' ? value : undefined;
}

// A failure answer is one of the outcomes; anything else cannot be compared.
function compareFailure(expected: unknown, answer: AnswerValue): ClaimVerdictValue {
  const claimed = textField(expected, 'outcome');
  if (typeof answer !== 'string' || claimed === undefined) return 'undeterminable';
  const said = unquoted(answer).toLowerCase();
  if (!(FAILURE_OUTCOMES as readonly string[]).includes(said)) return 'undeterminable';
  return said === claimed ? 'holds' : 'refuted';
}

function compareOrder(expected: unknown, answer: AnswerValue): ClaimVerdictValue {
  const pair = Array.isArray(expected) ? expected.map(String) : [];
  if (typeof answer !== 'string' || pair.length !== 2) return 'undeterminable';
  const said = unquoted(answer);
  if (said === pair.at(0)) return 'holds';
  return said === pair.at(1) ? 'refuted' : 'undeterminable';
}

function compareBoolean(asserted: unknown, answer: AnswerValue): ClaimVerdictValue {
  if (typeof answer !== 'boolean' || typeof asserted !== 'boolean') return 'undeterminable';
  return answer === asserted ? 'holds' : 'refuted';
}

function compareFields(expected: unknown, answer: AnswerValue): ClaimVerdictValue {
  if (!Array.isArray(answer) || !Array.isArray(expected)) return 'undeterminable';
  const found = new Set(answer.map((key) => unquoted(key)));
  const claimed = new Set(expected.map((key) => unquoted(String(key))));
  const same = found.size === claimed.size && [...found].every((key) => claimed.has(key));
  return same ? 'holds' : 'refuted';
}

function compareShellFlag(expected: unknown, answer: AnswerValue): ClaimVerdictValue {
  const claimed = shellFlagOf(expected);
  if (answer === null) return 'refuted';
  if (typeof answer !== 'string') return 'undeterminable';
  if (claimed.value === undefined) return 'holds';
  return unquoted(answer) === claimed.value.trim() ? 'holds' : 'refuted';
}

function compareText(expected: unknown, answer: AnswerValue): ClaimVerdictValue {
  if (typeof answer !== 'string' || typeof expected !== 'string') return 'undeterminable';
  return unquoted(answer) === expected.trim() ? 'holds' : 'refuted';
}

// A quote that holds the claimed text holds it; one that does not may be another passage — never
// a refutation on a paraphrase.
function compareQuote(expected: unknown, answer: AnswerValue): ClaimVerdictValue {
  if (typeof answer !== 'string' || typeof expected !== 'string') return 'undeterminable';
  return collapseWhitespace(answer).includes(collapseWhitespace(expected))
    ? 'holds'
    : 'undeterminable';
}

function sameScalar(answer: AnswerValue, expected: unknown): boolean {
  if (answer === expected) return true;
  if (typeof answer === 'string' && typeof expected === 'string') {
    return unquoted(answer) === expected.trim();
  }
  // A number written as text, or the other way round.
  if (typeof answer === 'string' && typeof expected === 'number') {
    return Number(unquoted(answer)) === expected;
  }
  return typeof answer === 'number' && typeof expected === 'string' && String(answer) === expected;
}

const QUOTES = new Set(['`', "'", '"']);

// The text without the quotes or backticks it was wrapped in.
function unquoted(text: string): string {
  const trimmed = text.trim();
  let start = 0;
  let end = trimmed.length;
  while (start < end && QUOTES.has(trimmed.charAt(start))) start += 1;
  while (end > start && QUOTES.has(trimmed.charAt(end - 1))) end -= 1;
  return trimmed.slice(start, end).trim();
}

function answerText(answer: AnswerValue): string {
  if (answer === null) return 'null';
  if (Array.isArray(answer)) return answer.join(', ');
  return String(answer);
}

function quotedLine(text: string): string {
  return `“${oneLine(text, ANSWER_CHARS)}”`;
}

function spanLocator(span: ClaimEvidenceSpan): string {
  return span.line === undefined ? span.path : `${span.path}:${String(span.line)}`;
}

// A step's `path:line` as a span; null when it names no repo path.
function spanOf(locator: string, cwd?: string): ClaimEvidenceSpan | null {
  const parsed = parseLocator(stripRoot(locator.trim(), cwd));
  if (parsed.path === null || parsed.path === '') return null;
  const path = normalizeRepoPath(parsed.path);
  if (path === null || path === '') return null;
  return {
    path,
    ...(parsed.line !== undefined && { line: parsed.line }),
    ...(parsed.lineEnd !== undefined && { endLine: parsed.lineEnd }),
  };
}

// A file the verifier named, repo-relative: a path under the folder it ran in — the worktree, or a
// look-only copy of it (`<crKey>.look-only/<copy>/`) — taken relative to it.
function repoPathOf(path: string, cwd?: string): string | null {
  const relative = normalizeRepoPath(stripRoot(path.trim(), cwd));
  return relative === null || relative === '' ? null : relative;
}

const LOOK_ONLY_SEGMENT = '.look-only/';

function stripRoot(path: string, cwd?: string): string {
  if (!path.startsWith('/')) return path;
  const root = cwd?.endsWith('/') === true ? cwd.slice(0, -1) : cwd;
  if (root !== undefined && path.startsWith(`${root}/`)) return path.slice(root.length + 1);
  // Inside a look-only copy: `<…>.look-only/<copy id>/<repo path>`.
  const at = path.lastIndexOf(LOOK_ONLY_SEGMENT);
  if (at === -1) return path;
  const rest = path.slice(at + LOOK_ONLY_SEGMENT.length);
  const slash = rest.indexOf('/');
  return slash === -1 ? path : rest.slice(slash + 1);
}
