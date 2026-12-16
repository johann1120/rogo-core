// The deterministic claim checks (_plans/design-review-rework/verified-review-cycle.md, 2.1): one
// pure check per claim kind, each answering whether what the claim states about EXISTING code holds
// — `holds`, `refuted` with the evidence a refusal quotes (the file, the line read, the value
// found), or `undeterminable` with why. They give the same answer on every run, so a refutation may
// block; anything they cannot settle is undeterminable, never refuted.
//
// Pure, like the rest of the citation reader: no I/O, no logger, no import of governance or
// change-requests. What a check reads comes in as data (`ClaimInputs`):
//
//   on file text the caller read (`files`, by repo path)
//     exists      the symbol, event or span is DECLARED or EMITTED at the subject — a declaration
//                 (`findSymbol`'s, or any named binding: a local `const`, a class property, an
//                 interface member, a Prisma model or field, a test's title), or a string literal
//                 that is an argument of a log / span / event call. A mere reference or a word in
//                 text is neither: it leaves `exists: true` undeterminable, never holding. Found
//                 nowhere outside comments: refuted. `exists: false` holds unless one is found.
//     fields      the keys of the object literal of the log call that emits `subject.symbol` —
//                 or, when no log call emits it, of the object literal `subject.symbol` names (a
//                 same-file `const`, or what a same-file function or method returns) —, a
//                 spread resolved one level (a same-file `const` object literal, or the object
//                 literal a same-file function or `this.` method returns); `cond && {…}` and
//                 `c ? {…} : {…}` spreads are part of the literal, their keys conditional. A key
//                 found that the claim leaves out refutes it (unless conditional); a stated key not
//                 found refutes it only when every spread was resolved.
//     doc_fact    the quoted text, whitespace collapsed, at the document locator: a `locators`
//                 line of the subject, else the section `subject.symbol` names, else the file. A
//                 subject that is a known facts' document (`knownFacts`, by its path) is checked
//                 against those facts instead — the one `subject.symbol` names by key, else any —
//                 so a claim on an accepted fact checks before its file lands (10.2).
//     shell_flag  `--flag value` / `--flag=value` on a shell or compose invocation of the subject:
//                 the locator's lines, else every non-comment line passing the flag.
//   on a fact the gate's prepare step resolves and passes in, the way `CitationSources` is data
//     setting     `settings`, by key: the default the TARGET worktree's settings registry declares.
//                 The caller reads the worktree's declaration (`settingDefaultIn` reads one
//                 `defineSetting({ key, default })` from file text) — never the running api's own
//                 `settingByKey`, which is Rogo's registry, not the target's.
//     command     `packageScripts`, by `package.json` path (`parsePackageScripts`): the script is in
//                 the subject's package or the root's; a stated flag is in the script's own
//                 argument parsing (its entry file, from `files`: `parseArgs` options, a `--flag`
//                 literal, a yargs / commander option).
//     area        `areas`, by repo path: the code map's areas for the subject's path, spec files
//                 included (`resolveLabels(index, path).areas`).
//   order         not deterministic in general: always undeterminable (`needs_reading`, Phase 3).
//   can_throw, reachable, failure, retention
//                 behaviour (11.3): what the code DOES. Checked here only for what is mechanical —
//                 the `expected` fits the kind, the subject is there (absent: refuted), and the
//                 subject's symbol occurs in it (else the claim names the wrong file: restate) —
//                 then undeterminable (`needs_reading`): the one verifier reads it, with a
//                 certificate, once the bench admits the kind.
//
// A subject read that failed (`unreadable`, `oversized`, `over_file_cap`, …) is passed through as
// its own outcome, `unreadable`: not the doer's to fix by restating (2.3). `absent` is not a failed
// read — nothing is at the path, which the claim's author answers for (`worktree-read.ts`
// `NotCheckedReason`) — so a claim about a file that is not there is refuted (`exists: false`
// holds). A claim whose `expected` does not fit its kind, or a read or fact the caller did not
// pass, is undeterminable with the precise reason.

import { CLAIM_KINDS, type ClaimKind, FAILURE_OUTCOMES } from '@rogo/api-schemas';
import {
  andMore,
  collapseWhitespace,
  dirOf,
  listOf,
  normalizeRepoPath,
  splitLines,
  truncate,
} from '@rogo/api-schemas/primitives';
import ts from 'typescript';

import { parseLocator } from './locator.js';
import { SCRIPT_ENTRY_RE, scriptEntryOf } from './script-entry.js';
import { matchSection, sectionsOf } from './sections.js';
import { findSymbol } from './symbols.js';
import { declaredTest, testTitlesOf } from './test-titles.js';
import { SCRIPT_KINDS, scriptOf, skipWrappers } from './ts-declarations.js';

// ── shapes ───────────────────────────────────────────────────────────────────

/**
 * A claim as the checks read it: structurally the wire `Claim` (`review-protocol.ts`), so a parsed
 * `Claim` is accepted unchanged — and so is anything shaped like one (the bench's labelled claims),
 * whose `expected` is checked against its kind here.
 */
export interface ClaimToCheck {
  readonly kind: string;
  readonly subject: { readonly path: string; readonly symbol?: string | undefined };
  readonly locators?: readonly string[];
  readonly expected: unknown;
}

/** Why a read failed — `worktree-read.ts` `NotCheckedReason` less `absent`. */
export type ClaimReadFailure =
  | 'outside_worktree'
  | 'unreadable'
  | 'not_a_file'
  | 'oversized'
  | 'over_file_cap';

/** One file the caller read for a claim: its text, nothing at the path, or why it was not read. */
export type ClaimFileRead =
  | { readonly read: 'ok'; readonly content: string }
  | { readonly read: 'absent' }
  | { readonly read: ClaimReadFailure };

/** Where a resolved fact is declared, for the evidence. */
export interface FactPlace {
  readonly path: string;
  readonly line?: number;
  /** The line as written. */
  readonly text?: string;
}

/** A setting default as the registry declares it. */
export type SettingDefault = string | number | boolean | null;

/**
 * A setting's default in the TARGET worktree's registry: declared (with its default), not declared
 * there, or `'unknown'` — the caller could not tell (no registry, a default that is not a literal).
 */
export type SettingFact =
  | { readonly key: string; readonly default: SettingDefault; readonly at?: FactPlace }
  | { readonly key: string; readonly declared: false; readonly searched?: string }
  | 'unknown';

/** A `package.json`'s string-valued `scripts`, or `'unknown'` when it could not be read. */
export type PackageScriptsFact = Readonly<Record<string, string>> | 'unknown';

/** The code map's areas for one path, and the policy that gave them; `'unknown'`: no code map. */
export type AreaFact = { readonly areas: readonly string[]; readonly policy?: string } | 'unknown';

/**
 * A known fact a person accepted (verified-review-cycle 10.2), as a `doc_fact` claim checks against
 * it: its key, its words — its statement and its source's quote — and where the quote is.
 */
export interface KnownFactText {
  readonly key: string;
  readonly statement: string;
  readonly quote: string;
  readonly source: FactPlace;
}

/** Everything the checks read, already in memory. */
export interface ClaimInputs {
  /** The files read for the claims — subjects, and a script's entry — by repo path. */
  readonly files?: ReadonlyMap<string, ClaimFileRead>;
  /** `setting`: each key's fact. */
  readonly settings?: ReadonlyMap<string, SettingFact>;
  /** `command`: each `package.json`'s scripts, by its repo path (`package.json` for the root). */
  readonly packageScripts?: ReadonlyMap<string, PackageScriptsFact>;
  /** `area`: each path's areas, by repo path. */
  readonly areas?: ReadonlyMap<string, AreaFact>;
  /**
   * `doc_fact`: the accepted known facts, by the path of the document they are written to
   * (`_rogo/facts/<area>.md`) — what a claim on that document is checked against, before the file
   * lands and after: the store's facts are the document's text.
   */
  readonly knownFacts?: ReadonlyMap<string, readonly KnownFactText[]>;
}

/** What a refusal quotes: the file, the line read, the value found. */
export interface ClaimEvidence {
  readonly path: string;
  readonly line?: number;
  /** The line(s) read, as written, bounded. */
  readonly read?: string;
  /** What is there, in the claim's own terms. */
  readonly found: string;
}

/** Why a check could not settle a claim. */
export type UndeterminableWhy =
  /** Only reading the code can settle it (`order`, a script that runs no file of its own). */
  | 'needs_reading'
  /** The claim's `expected` or `subject` does not fit its kind, or the kind is not one. */
  | 'malformed'
  /** The caller passed no read or fact for what the check needs. */
  | 'missing_input'
  /** The caller passed the fact as `'unknown'`. */
  | 'fact_unknown'
  /** `exists`: the name is there, but only referenced or as text — neither declared nor emitted. */
  | 'not_declared_here'
  /** `fields`: no log call in the subject emits the event, and no object literal there has its name. */
  | 'no_log_call'
  /** `fields`: the log call's fields are not an object literal (a call, a variable). */
  | 'not_an_object_literal'
  /** `fields`: a spread not resolvable one level may add the keys in question. */
  | 'unresolved_spread'
  /** `fields`: the event's log calls disagree with each other on the claim. */
  | 'sites_disagree'
  /** `doc_fact`: the section `subject.symbol` names is not one section. */
  | 'ambiguous'
  /** `command`, `shell_flag`: the flag is there, but its value cannot be compared. */
  | 'value_not_checked'
  /** The subject could not be parsed as its language. */
  | 'unparsed';

/** A check's answer. */
export type ClaimCheck =
  | { readonly outcome: 'holds'; readonly evidence?: ClaimEvidence }
  | { readonly outcome: 'refuted'; readonly evidence: ClaimEvidence }
  | {
      readonly outcome: 'undeterminable';
      readonly why: UndeterminableWhy;
      readonly reason: string;
      readonly evidence?: ClaimEvidence;
    }
  | { readonly outcome: 'unreadable'; readonly path: string; readonly why: ClaimReadFailure };

type Check = (claim: ClaimToCheck, inputs: ClaimInputs) => ClaimCheck;

// ── the entry point ──────────────────────────────────────────────────────────

const CHECKS: Readonly<Record<ClaimKind, Check>> = {
  exists: checkExists,
  fields: checkFields,
  order: checkOrder,
  setting: checkSetting,
  command: checkCommand,
  shell_flag: checkShellFlag,
  area: checkArea,
  doc_fact: checkDocFact,
  can_throw: checkBehaviour,
  reachable: checkBehaviour,
  failure: checkBehaviour,
  retention: checkBehaviour,
};

const KINDS: ReadonlySet<string> = new Set(CLAIM_KINDS);

function isClaimKind(kind: string): kind is ClaimKind {
  return KINDS.has(kind);
}

/** The claim checked by its kind's check; an unknown kind is `malformed`. */
export function checkClaim(claim: ClaimToCheck, inputs: ClaimInputs): ClaimCheck {
  if (!isClaimKind(claim.kind)) return malformed(`"${claim.kind}" is not a claim kind`);
  return CHECKS[claim.kind](claim, inputs);
}

// ── exists ───────────────────────────────────────────────────────────────────

/** `exists`: the symbol, event or span is declared or emitted at the subject (file header). */
export function checkExists(claim: ClaimToCheck, inputs: ClaimInputs): ClaimCheck {
  const expected = claim.expected;
  if (typeof expected !== 'boolean') return malformed('an exists claim expects true or false');
  const path = subjectPath(claim);
  if (path === null) return malformed(`"${claim.subject.path}" is not a repo path`);
  const file = fileOf(inputs, path);
  if (file === undefined) return missingRead(path);
  if (file.read === 'absent') {
    return expected ? refuted({ path, found: NO_FILE }) : holds({ path, found: NO_FILE });
  }
  if (file.read !== 'ok') return unreadable(path, file.read);
  const symbol = claim.subject.symbol?.trim() ?? '';
  if (symbol === '') {
    const there = { path, found: 'the file is there' };
    return expected ? holds(there) : refuted(there);
  }
  const found = presenceOf(path, file.content, symbol);
  if (found.how === 'declared' || found.how === 'emitted') {
    const evidence = lineEvidence(path, file.content, found.line, `\`${symbol}\` is ${found.how}`);
    return expected ? holds(evidence) : refuted(evidence);
  }
  if (!expected) return holds({ path, found: `\`${symbol}\` is neither declared nor emitted` });
  if (found.how === 'mentioned') {
    return undeterminable(
      'not_declared_here',
      `\`${symbol}\` is in ${path} only as a reference or text, neither declared nor emitted`,
      lineEvidence(path, file.content, found.line, `\`${symbol}\` is mentioned, not declared`),
    );
  }
  return refuted({ path, found: `no \`${symbol}\` in ${path} outside comments` });
}

/** How a symbol is in one file (`symbolPresence`). */
export type Presence =
  | { how: 'declared' | 'emitted'; line: number }
  | { how: 'mentioned'; line: number }
  | { how: 'nowhere' };

/**
 * How `symbol` is at `path`: declared (a declaration, a binding, a test, a shell function, a Prisma
 * model or field), emitted (a log event's literal), only mentioned (a reference, a literal that is
 * no emission, a word in text), or nowhere outside comments. What an `exists` claim is decided on,
 * and what a run's `locate_symbol` answers (model-step-tools 5.6).
 */
export function symbolPresence(path: string, content: string, symbol: string): Presence {
  return presenceOf(path, content, symbol);
}

function presenceOf(path: string, content: string, symbol: string): Presence {
  const own = ownDeclaration(path, content, symbol);
  if (own !== null) return { how: 'declared', line: own };
  const hit = findSymbol(path, content, symbol);
  if (hit?.match === 'declaration') return { how: 'declared', line: hit.line };
  const source = isScriptPath(path) ? scriptOf(path, content) : null;
  if (source !== null) {
    const test = declaredTest(testTitlesOf(content), symbol);
    if (test !== null) return { how: 'declared', line: test.line };
    const bound = bindingDeclaration(source, symbol);
    if (bound !== null) return { how: 'declared', line: bound };
    const emitted = emissionsOf(source, symbol)[0];
    if (emitted !== undefined) return { how: 'emitted', line: lineAt(source, emitted.literal) };
  }
  if (hit !== null) return { how: 'mentioned', line: hit.line };
  // `findSymbol` spells a reference exactly (`entry.recorder.finish`); code may spell it otherwise
  // (`entry.recorder?.finish`). Any occurrence in code is a mention, never "nowhere".
  const inCode = source === null ? null : codeOccurrence(source, symbol);
  return inCode === null ? { how: 'nowhere' } : { how: 'mentioned', line: inCode };
}

// A declaration a language's own form makes, outside any parser: a Prisma model or field, a shell
// function (model-step-tools 3.3).
function ownDeclaration(path: string, content: string, symbol: string): number | null {
  if (extensionOf(path) === 'prisma') return prismaDeclaration(content, symbol);
  if (SHELL_EXTENSIONS.has(extensionOf(path)) || isShellScript(content))
    return shellFunctionDeclaration(content, symbol);
  return null;
}

// A shell script (model-step-tools 3.3): by its extension, or a `#!` line naming a shell.
const SHELL_EXTENSIONS: ReadonlySet<string> = new Set(['sh', 'bash', 'zsh']);
const SHELLS: ReadonlySet<string> = new Set(['sh', 'bash', 'zsh', 'ksh', 'dash']);

function isShellScript(content: string): boolean {
  if (!content.startsWith('#!')) return false;
  const words = (splitLines(content)[0] ?? '').slice(2).trim().split(/\s+/u);
  const program = words[0]?.split('/').at(-1) === 'env' ? words[1] : words[0]?.split('/').at(-1);
  return program !== undefined && SHELLS.has(program);
}

// The 1-based line declaring shell function `symbol` — `name() {`, `name () {`, `function name {`,
// `function name() {` — outside a comment; null when none does. A shell function is declared so,
// not by any binding the script parser knows, and was read as only "mentioned".
function shellFunctionDeclaration(content: string, symbol: string): number | null {
  const name = symbol.trim().replace(/\(\)$/u, '');
  if (!/^[\w.:-]+$/u.test(name)) return null;
  const lines = splitLines(content);
  const at = lines.findIndex((line) => {
    const trimmed = line.trimStart();
    if (trimmed.startsWith('#')) return false;
    const rest = trimmed.startsWith('function ')
      ? trimmed.slice('function '.length).trimStart()
      : trimmed;
    if (!rest.startsWith(name)) return false;
    const after = rest.slice(name.length).trimStart();
    return after.startsWith('()') || (trimmed.startsWith('function ') && /^(?:\{|$)/u.test(after));
  });
  return at === -1 ? null : at + 1;
}

// A named binding declared in the file: a variable or destructured name, a function, class,
// interface, type, enum or namespace, a class member, an interface or type-literal member, an enum
// member. `Owner.member` names a member of the class, interface, type, enum or object-literal
// `const` called `Owner`. Parameters and object-literal keys are not declarations of a name here.
function bindingDeclaration(source: ts.SourceFile, symbol: string): number | null {
  const parts = symbol.split('.');
  if (parts.length > 2 || !parts.every((part) => /^[\w$]+$/u.test(part))) return null;
  const [first = '', second] = parts;
  const declaredAt = (node: ts.Node): ts.Node | null => {
    if (second === undefined) return declaresName(node, first) ? node : null;
    return ownedMembers(node, first)?.find((member) => memberName(member.name) === second) ?? null;
  };
  let found = null as ts.Node | null;
  const visit = (node: ts.Node): void => {
    if (found !== null) return;
    found = declaredAt(node);
    if (found === null) ts.forEachChild(node, visit);
  };
  ts.forEachChild(source, visit);
  return found === null ? null : lineAt(source, found);
}

function declaresName(node: ts.Node, name: string): boolean {
  if (ts.isVariableDeclaration(node) || ts.isBindingElement(node)) {
    return ts.isIdentifier(node.name) && node.name.text === name;
  }
  if (
    ts.isFunctionDeclaration(node) ||
    ts.isClassDeclaration(node) ||
    ts.isInterfaceDeclaration(node) ||
    ts.isTypeAliasDeclaration(node) ||
    ts.isEnumDeclaration(node) ||
    ts.isModuleDeclaration(node) ||
    ts.isMethodDeclaration(node) ||
    ts.isPropertyDeclaration(node) ||
    ts.isGetAccessorDeclaration(node) ||
    ts.isSetAccessorDeclaration(node) ||
    ts.isPropertySignature(node) ||
    ts.isMethodSignature(node) ||
    ts.isEnumMember(node)
  ) {
    return memberName(node.name) === name;
  }
  return false;
}

// The members of a declaration called `owner`, or null when `node` is no such declaration.
function ownedMembers(
  node: ts.Node,
  owner: string,
): readonly (ts.Node & { name?: ts.Node })[] | null {
  if (
    (ts.isClassDeclaration(node) ||
      ts.isInterfaceDeclaration(node) ||
      ts.isEnumDeclaration(node)) &&
    node.name?.text === owner
  ) {
    return node.members;
  }
  if (ts.isTypeAliasDeclaration(node) && node.name.text === owner) {
    return ts.isTypeLiteralNode(node.type) ? node.type.members : null;
  }
  if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === owner) {
    const init = node.initializer === undefined ? undefined : skipWrappers(node.initializer);
    return init !== undefined && ts.isObjectLiteralExpression(init) ? init.properties : null;
  }
  return null;
}

function memberName(name: ts.Node | undefined): string | null {
  if (name === undefined) return null;
  if (
    ts.isIdentifier(name) ||
    ts.isPrivateIdentifier(name) ||
    ts.isStringLiteral(name) ||
    ts.isNoSubstitutionTemplateLiteral(name) ||
    ts.isNumericLiteral(name)
  ) {
    return name.text;
  }
  return null;
}

// A call's final name that reads as a log, span or event call: `logger.info`, `log.error`,
// `tracer.startActiveSpan`, `span.addEvent`, `emitAudit`, `logRunError`, `recordEvent`.
const EMITTER_RE = /log|span|emit|event|audit|trace|debug|info|warn|error|fatal|signal|metric/iu;

interface Emission {
  readonly call: ts.CallExpression;
  readonly literal: ts.StringLiteralLike;
}

// Every call that emits `name`: a string literal holding exactly it, as a direct argument of a
// call whose name reads as a log, span or event call.
function emissionsOf(source: ts.SourceFile, name: string): Emission[] {
  const found: Emission[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && EMITTER_RE.test(calleeName(node.expression))) {
      for (const arg of node.arguments) {
        const literal = skipWrappers(arg);
        if (ts.isStringLiteralLike(literal) && literal.text === name) {
          found.push({ call: node, literal });
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  ts.forEachChild(source, visit);
  return found;
}

function calleeName(callee: ts.Expression): string {
  const inner = skipWrappers(callee);
  if (ts.isIdentifier(inner)) return inner.text;
  if (ts.isPropertyAccessExpression(inner)) return inner.name.text;
  return '';
}

// The first line where `symbol` occurs in code — comments blanked — as a whole word, its `?.`
// read as `.` too; null when it does not.
function codeOccurrence(source: ts.SourceFile, symbol: string): number | null {
  const code = withoutComments(source);
  const spellings = new Set([symbol, symbol.replaceAll('?.', '.')]);
  for (const spelling of spellings) {
    const at = wordAt(code, spelling);
    if (at !== -1) return source.getLineAndCharacterOfPosition(at).line + 1;
  }
  return null;
}

// The file's text with every comment replaced by spaces, so positions keep their lines.
function withoutComments(source: ts.SourceFile): string {
  const text = source.text;
  const scanner = ts.createScanner(ts.ScriptTarget.Latest, false, source.languageVariant, text);
  let out = '';
  let last = 0;
  for (let token = scanner.scan(); token !== ts.SyntaxKind.EndOfFileToken; token = scanner.scan()) {
    if (
      token !== ts.SyntaxKind.SingleLineCommentTrivia &&
      token !== ts.SyntaxKind.MultiLineCommentTrivia
    ) {
      continue;
    }
    const start = scanner.getTokenStart();
    const end = scanner.getTokenEnd();
    out += text.slice(last, start) + text.slice(start, end).replaceAll(/[^\n]/gu, ' ');
    last = end;
  }
  return out + text.slice(last);
}

// ── Prisma schema ────────────────────────────────────────────────────────────

const PRISMA_BLOCK_RE = /^\s*(model|enum|type|view)\s+(\w+)\s*\{/u;
const PRISMA_MEMBER_RE = /^\s*(\w+)(?:\s|$)/u;

// The line a Prisma schema declares `symbol` on: `Model` a model, enum, type or view; `field` a
// field (or enum value) of any of them; `Model.field` a field of that one. Null when it does not.
function prismaDeclaration(content: string, symbol: string): number | null {
  const [owner, member] = symbol.includes('.') ? symbol.split('.', 2) : [null, symbol];
  const hit = prismaDeclarations(content).find(
    (declared) => declared.name === member && (owner === null ? true : declared.block === owner),
  );
  return hit?.line ?? null;
}

interface PrismaDeclaration {
  readonly name: string;
  /** The model, enum, type or view a field is in; null for the block itself. */
  readonly block: string | null;
  readonly line: number;
}

// Every block and field a Prisma schema declares, comment lines and `@@` attributes skipped.
function prismaDeclarations(content: string): PrismaDeclaration[] {
  const declared: PrismaDeclaration[] = [];
  let block: string | null = null;
  for (const [index, line] of splitLines(content).entries()) {
    const trimmed = line.trim();
    const opened = trimmed.startsWith('//') ? null : PRISMA_BLOCK_RE.exec(line);
    if (opened?.[2] !== undefined) {
      block = opened[2];
      declared.push({ name: block, block: null, line: index + 1 });
    } else if (trimmed.startsWith('}')) {
      block = null;
    } else if (block !== null && !trimmed.startsWith('//') && !trimmed.startsWith('@@')) {
      const name = PRISMA_MEMBER_RE.exec(line)?.[1];
      if (name !== undefined) declared.push({ name, block, line: index + 1 });
    }
  }
  return declared;
}

// ── fields ───────────────────────────────────────────────────────────────────

/** `fields`: the keys of the log call that emits `subject.symbol`, as a set (file header). */
export function checkFields(claim: ClaimToCheck, inputs: ClaimInputs): ClaimCheck {
  const expected = stringList(claim.expected);
  if (expected === null || expected.length === 0) {
    return malformed('a fields claim expects a non-empty list of key names');
  }
  const symbol = claim.subject.symbol?.trim() ?? '';
  if (symbol === '') return malformed('a fields claim names its event in subject.symbol');
  const read = subjectRead(claim, inputs);
  if ('outcome' in read) return read;
  const { path, content } = read;
  const source = isScriptPath(path) ? scriptOf(path, content) : null;
  if (source === null) {
    return undeterminable('no_log_call', `${path} is not TypeScript or JavaScript`);
  }
  const sites = emissionsOf(source, symbol);
  if (sites.length === 0) {
    const object = namedObjectLiteral(source, symbol);
    if (object !== null) {
      const line = lineAt(source, object.declaration);
      return compareNamedKeys(source, symbol, object.literal, new Set(expected), {
        path,
        line,
        read: lineText(content, line),
      });
    }
    return undeterminable(
      'no_log_call',
      `no log call in ${path} emits \`${symbol}\`, and no object literal there is named \`${symbol}\``,
    );
  }
  const checks = sites.map((site) => checkFieldsAt(source, path, site, new Set(expected)));
  const [first] = checks;
  if (first !== undefined && checks.every((check) => check.outcome === first.outcome)) {
    return first;
  }
  const refutedOne = checks.find((check) => check.outcome === 'refuted');
  return undeterminable(
    'sites_disagree',
    `${String(sites.length)} log calls in ${path} emit \`${symbol}\`, and they do not agree on the claim`,
    refutedOne?.outcome === 'refuted' ? refutedOne.evidence : undefined,
  );
}

function checkFieldsAt(
  source: ts.SourceFile,
  path: string,
  site: Emission,
  expected: ReadonlySet<string>,
): ClaimCheck {
  const line = lineAt(source, site.call);
  const read = bounded(collapseWhitespace(site.call.getText(source)));
  // The fields: the call's object-literal argument, else its first argument besides the event.
  const others = site.call.arguments.filter((arg) => skipWrappers(arg) !== site.literal);
  const fieldsArg =
    others.find((arg) => ts.isObjectLiteralExpression(skipWrappers(arg))) ?? others[0];
  const literal = fieldsArg === undefined ? undefined : skipWrappers(fieldsArg);
  if (literal === undefined || !ts.isObjectLiteralExpression(literal)) {
    const built = fieldsArg === undefined ? 'nothing' : `\`${oneLineText(source, fieldsArg)}\``;
    return undeterminable(
      'not_an_object_literal',
      `the log call at ${path}:${String(line)} takes its fields from ${built}, not an object literal`,
      { path, line, read, found: `fields from ${built}` },
    );
  }
  return compareKeys(source, literal, expected, { path, line, read });
}

// The object literal `symbol` names in the file, one level: a same-file `const` initialised with
// one, or the one object literal a same-file function or method returns (`resolvedLiteral`'s
// reach). Null when the name is declared more than once, or is anything else.
function namedObjectLiteral(
  source: ts.SourceFile,
  symbol: string,
): { declaration: NamedDeclaration; literal: ts.ObjectLiteralExpression } | null {
  const declarations = declarationsNamed(source, symbol);
  const [only] = declarations;
  if (only === undefined || declarations.length > 1) return null;
  if (ts.isVariableDeclaration(only)) {
    const isConst = (ts.getCombinedNodeFlags(only) & ts.NodeFlags.Const) !== 0;
    const init = only.initializer === undefined ? undefined : skipWrappers(only.initializer);
    if (isConst && init !== undefined && ts.isObjectLiteralExpression(init)) {
      return { declaration: only, literal: init };
    }
  }
  const returned = returnedLiteral(only);
  return returned === null ? null : { declaration: only, literal: returned };
}

// A literal's keys against the stated ones: a key there and not stated refutes (unless only
// sometimes there); a stated key not there refutes only when every spread was resolved.
function compareKeys(
  source: ts.SourceFile,
  literal: ts.ObjectLiteralExpression,
  expected: ReadonlySet<string>,
  place: { path: string; line: number; read: string },
): ClaimCheck {
  const keys = keysOf(source, literal);
  const present = new Set([...keys.always, ...keys.conditional]);
  const missing = [...expected].filter((key) => !present.has(key));
  const extra = [...keys.always].filter((key) => !expected.has(key));
  const conditional = [...keys.conditional].map((key) => `${key} (when set)`);
  const foundText =
    `keys ${listOf([...keys.always, ...conditional])}` +
    (keys.unresolved.length > 0 ? `, and what ${listOf(keys.unresolved)} adds` : '');
  const differences = [
    extra.length > 0 ? `not stated: ${listOf(extra)}` : '',
    missing.length > 0 ? `stated but not there: ${listOf(missing)}` : '',
  ].filter((part) => part !== '');
  const evidence = { ...place, found: [foundText, ...differences].join('; ') };
  if (extra.length > 0 || (missing.length > 0 && keys.unresolved.length === 0)) {
    return refuted(evidence);
  }
  if (keys.unresolved.length > 0) {
    return undeterminable(
      'unresolved_spread',
      missing.length > 0
        ? `${listOf(missing)} may come from ${listOf(keys.unresolved)}, not resolvable one level`
        : `${listOf(keys.unresolved)} may add keys the claim leaves out`,
      evidence,
    );
  }
  return holds(evidence);
}

// A named object's keys against the stated ones. What the claim states is read as "these keys are
// there" — a key there and not stated does not refute (the claim may name the ones the design relies
// on). A stated key not there refutes, unless the object is spread into object literals in the file
// that carry it beside the spread (the claim is then about what spreads it: `{ err, ...logFields() }`
// stated as `logFields`' keys) — every such literal carrying it holds, only some of them is
// `sites_disagree`. A spread inside the object not resolvable one level leaves a missing key
// undeterminable.
function compareNamedKeys(
  source: ts.SourceFile,
  name: string,
  literal: ts.ObjectLiteralExpression,
  expected: ReadonlySet<string>,
  place: { path: string; line: number; read: string },
): ClaimCheck {
  const keys = keysOf(source, literal);
  const present = new Set([...keys.always, ...keys.conditional]);
  const absent = [...expected].filter((key) => !present.has(key));
  const conditional = [...keys.conditional].map((key) => `${key} (when set)`);
  const foundText =
    `\`${name}\` has keys ${listOf([...keys.always, ...conditional])}` +
    (keys.unresolved.length > 0 ? `, and what ${listOf(keys.unresolved)} adds` : '');
  if (absent.length === 0) return holds({ ...place, found: foundText });
  const sites = spreadingLiterals(source, name);
  const covering = sites.filter((site) => {
    const beside = literalKeys(source, site);
    return absent.every((key) => beside.always.has(key) || beside.conditional.has(key));
  });
  if (sites.length > 0 && covering.length === sites.length) {
    const line = lineAt(source, sites[0] ?? literal);
    return holds({
      ...place,
      found: `${foundText}; ${listOf(absent)} beside it where it is spread (line ${String(line)})`,
    });
  }
  const evidence = { ...place, found: `${foundText}; stated but not there: ${listOf(absent)}` };
  if (covering.length > 0) {
    return undeterminable(
      'sites_disagree',
      `\`${name}\` is spread in ${String(sites.length)} places, and only some carry ${listOf(absent)} beside it`,
      evidence,
    );
  }
  if (keys.unresolved.length > 0) {
    return undeterminable(
      'unresolved_spread',
      `${listOf(absent)} may come from ${listOf(keys.unresolved)}, not resolvable one level`,
      evidence,
    );
  }
  return refuted(evidence);
}

// The object literals in the file that spread `name`: `...name`, `...name()`, `...this.name()`.
function spreadingLiterals(source: ts.SourceFile, name: string): ts.ObjectLiteralExpression[] {
  const found: ts.ObjectLiteralExpression[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isObjectLiteralExpression(node) && node.properties.some((p) => spreads(p, name))) {
      found.push(node);
    }
    ts.forEachChild(node, visit);
  };
  ts.forEachChild(source, visit);
  return found;
}

function spreads(property: ts.ObjectLiteralElementLike, name: string): boolean {
  if (!ts.isSpreadAssignment(property)) return false;
  const inner = skipWrappers(property.expression);
  if (ts.isIdentifier(inner)) return inner.text === name;
  return ts.isCallExpression(inner) && localCalleeName(skipWrappers(inner.expression)) === name;
}

interface Keys {
  readonly always: Set<string>;
  readonly conditional: Set<string>;
  readonly unresolved: string[];
}

type SpreadResolver = (expression: ts.Expression) => ts.ObjectLiteralExpression | null;

// An object literal's top-level keys, a spread of a same-file `const` object literal, or of what a
// same-file function or `this.` method returns, read too — one level: inside that, only literal
// spreads are.
function keysOf(source: ts.SourceFile, literal: ts.ObjectLiteralExpression): Keys {
  return collectKeys(source, literal, (expression) => resolvedLiteral(source, expression));
}

// An object literal's own keys, its literal spreads included and no other.
function literalKeys(source: ts.SourceFile, literal: ts.ObjectLiteralExpression): Keys {
  return collectKeys(source, literal, () => null);
}

function noKeys(): Keys {
  return { always: new Set(), conditional: new Set(), unresolved: [] };
}

function addAlways(keys: Keys, key: string): void {
  keys.always.add(key);
  keys.conditional.delete(key);
}

function addSometimes(keys: Keys, key: string): void {
  if (!keys.always.has(key)) keys.conditional.add(key);
}

function mergeAlways(into: Keys, from: Keys): void {
  for (const key of from.always) addAlways(into, key);
  for (const key of from.conditional) addSometimes(into, key);
  into.unresolved.push(...from.unresolved);
}

function mergeSometimes(into: Keys, from: Keys): void {
  for (const key of [...from.always, ...from.conditional]) addSometimes(into, key);
  into.unresolved.push(...from.unresolved);
}

function collectKeys(
  source: ts.SourceFile,
  literal: ts.ObjectLiteralExpression,
  resolve: SpreadResolver,
): Keys {
  const keys = noKeys();
  for (const property of literal.properties) {
    if (!ts.isSpreadAssignment(property)) {
      const name = memberName(property.name);
      if (name === null) keys.unresolved.push(oneLineText(source, property));
      else addAlways(keys, name);
      continue;
    }
    const spread = spreadKeys(source, property.expression, resolve);
    if (spread === null) keys.unresolved.push(`...${oneLineText(source, property.expression)}`);
    else if (spread.sometimes) mergeSometimes(keys, spread.keys);
    else mergeAlways(keys, spread.keys);
  }
  return keys;
}

// What a spread adds, when it can be read: an object literal (behind `cond &&`, or each arm of a
// `?:`), or what `resolve` stands it for — read with its literal spreads only. Null when it cannot.
function spreadKeys(
  source: ts.SourceFile,
  expression: ts.Expression,
  resolve: SpreadResolver,
): { keys: Keys; sometimes: boolean } | null {
  const inner = skipWrappers(expression);
  if (ts.isObjectLiteralExpression(inner)) {
    return { keys: literalKeys(source, inner), sometimes: false };
  }
  if (ts.isBinaryExpression(inner) && GUARD_OPERATORS.has(inner.operatorToken.kind)) {
    const right = spreadKeys(source, inner.right, resolve);
    return right === null ? null : { keys: right.keys, sometimes: true };
  }
  if (ts.isConditionalExpression(inner)) {
    const whenTrue = spreadKeys(source, inner.whenTrue, resolve);
    const whenFalse = spreadKeys(source, inner.whenFalse, resolve);
    if (whenTrue === null || whenFalse === null) return null;
    const keys = noKeys();
    mergeSometimes(keys, whenTrue.keys);
    mergeSometimes(keys, whenFalse.keys);
    return { keys, sometimes: true };
  }
  const target = resolve(inner);
  return target === null ? null : { keys: literalKeys(source, target), sometimes: false };
}

// `cond && {…}`, `a || {…}`, `a ?? {…}`: the right side is only sometimes spread.
const GUARD_OPERATORS: ReadonlySet<ts.SyntaxKind> = new Set([
  ts.SyntaxKind.AmpersandAmpersandToken,
  ts.SyntaxKind.BarBarToken,
  ts.SyntaxKind.QuestionQuestionToken,
]);

// The object literal a spread's identifier or call stands for, one level: a same-file `const`
// initialised with one, or the one object literal a same-file function or method returns. Null
// when the name is declared more than once, or is anything else.
function resolvedLiteral(
  source: ts.SourceFile,
  expression: ts.Expression,
): ts.ObjectLiteralExpression | null {
  if (ts.isIdentifier(expression)) {
    const declarations = declarationsNamed(source, expression.text);
    const [only] = declarations;
    if (only === undefined || declarations.length > 1 || !ts.isVariableDeclaration(only)) {
      return null;
    }
    const isConst = (ts.getCombinedNodeFlags(only) & ts.NodeFlags.Const) !== 0;
    const init = only.initializer === undefined ? undefined : skipWrappers(only.initializer);
    return isConst && init !== undefined && ts.isObjectLiteralExpression(init) ? init : null;
  }
  if (!ts.isCallExpression(expression)) return null;
  const name = localCalleeName(skipWrappers(expression.expression));
  if (name === null) return null;
  const declarations = declarationsNamed(source, name);
  const [only] = declarations;
  return only === undefined || declarations.length > 1 ? null : returnedLiteral(only);
}

// A call's callee when it is a same-file name: `f`, or `this.f`. Null otherwise.
function localCalleeName(callee: ts.Expression): string | null {
  if (ts.isIdentifier(callee)) return callee.text;
  const ownMethod =
    ts.isPropertyAccessExpression(callee) && callee.expression.kind === ts.SyntaxKind.ThisKeyword;
  return ownMethod ? callee.name.text : null;
}

type NamedDeclaration =
  | ts.VariableDeclaration
  | ts.FunctionDeclaration
  | ts.MethodDeclaration
  | ts.PropertyDeclaration;

function declarationsNamed(source: ts.SourceFile, name: string): NamedDeclaration[] {
  const found: NamedDeclaration[] = [];
  const visit = (node: ts.Node): void => {
    if (
      (ts.isVariableDeclaration(node) ||
        ts.isFunctionDeclaration(node) ||
        ts.isMethodDeclaration(node) ||
        ts.isPropertyDeclaration(node)) &&
      node.name !== undefined &&
      memberName(node.name) === name
    ) {
      found.push(node);
    }
    ts.forEachChild(node, visit);
  };
  ts.forEachChild(source, visit);
  return found;
}

// The function a declaration is: itself, or the function a variable or property holds.
function functionOf(declaration: NamedDeclaration): ts.Node | undefined {
  if (ts.isFunctionDeclaration(declaration) || ts.isMethodDeclaration(declaration)) {
    return declaration;
  }
  return declaration.initializer === undefined ? undefined : skipWrappers(declaration.initializer);
}

// The object literal a function returns: an arrow's expression body, or the one `return` of its
// body (not counting nested functions' own). Null for anything else.
function returnedLiteral(declaration: NamedDeclaration): ts.ObjectLiteralExpression | null {
  const fn = functionOf(declaration);
  if (
    fn === undefined ||
    !(
      ts.isArrowFunction(fn) ||
      ts.isFunctionExpression(fn) ||
      ts.isFunctionDeclaration(fn) ||
      ts.isMethodDeclaration(fn)
    ) ||
    fn.body === undefined
  ) {
    return null;
  }
  const body = fn.body;
  if (!ts.isBlock(body)) {
    const expression = skipWrappers(body);
    return ts.isObjectLiteralExpression(expression) ? expression : null;
  }
  const returns: ts.ReturnStatement[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isFunctionLike(node)) return;
    if (ts.isReturnStatement(node)) returns.push(node);
    ts.forEachChild(node, visit);
  };
  ts.forEachChild(body, visit);
  const [only] = returns;
  if (only?.expression === undefined || returns.length > 1) return null;
  const expression = skipWrappers(only.expression);
  return ts.isObjectLiteralExpression(expression) ? expression : null;
}

// ── doc_fact ─────────────────────────────────────────────────────────────────

// A cited line's quote may run on past it, as a paragraph wraps: the lines after it read too.
const QUOTE_SPILL_LINES = 3;
// How far down from a line a quote is looked for when placing it in the whole file.
const QUOTE_PLACE_LINES = 30;
const EVIDENCE_MAX = 400;

/** `doc_fact`: the quoted text at the document locator, whitespace collapsed (file header). */
export function checkDocFact(claim: ClaimToCheck, inputs: ClaimInputs): ClaimCheck {
  const expected = claim.expected;
  if (typeof expected !== 'string' || collapseWhitespace(expected) === '') {
    return malformed('a doc_fact claim expects the quoted text');
  }
  const known = knownFactsAt(claim, inputs);
  if (known !== null) return quoteInKnownFacts(known, claim.subject.symbol?.trim() ?? '', expected);
  const read = subjectRead(claim, inputs);
  if ('outcome' in read) return read;
  const doc: Doc = { ...read, lines: splitLines(read.content) };
  const cited = citedRanges(claim, doc.path);
  if (cited.length > 0) return quoteAtLines(doc, cited, expected);
  const symbol = claim.subject.symbol?.trim() ?? '';
  const inSection = symbol === '' ? null : quoteInSection(doc, symbol, expected);
  return inSection ?? quoteInFile(doc, symbol, expected);
}

interface Doc {
  readonly path: string;
  readonly content: string;
  readonly lines: readonly string[];
}

// Lines `from` to `to` of a document, 1-based, inclusive.
function linesOf(doc: Doc, from: number, to: number): string {
  return doc.lines.slice(Math.max(0, from - 1), to).join('\n');
}

// The quote at one of the cited line ranges (each read a few lines on, as a paragraph wraps);
// refuted with the first range's text.
function quoteAtLines(
  doc: Doc,
  cited: readonly { from: number; to: number }[],
  quote: string,
): ClaimCheck {
  const hit = cited.find((range) =>
    quotes(linesOf(doc, range.from, range.to + QUOTE_SPILL_LINES), quote),
  );
  if (hit !== undefined) {
    return holds({
      path: doc.path,
      line: hit.from,
      read: bounded(linesOf(doc, hit.from, hit.to)),
      found: 'quoted',
    });
  }
  const [first] = cited;
  const text = first === undefined ? '' : linesOf(doc, first.from, first.to);
  return refuted({
    path: doc.path,
    line: first?.from,
    read: bounded(text),
    found: 'the quote is not at the cited line',
  });
}

// The quote in the section `name` names; null when no section is called so (the name may be a
// word in the text instead).
function quoteInSection(doc: Doc, name: string, quote: string): ClaimCheck | null {
  const match = matchSection(name, sectionsOf(doc.path, doc.content));
  if ('ambiguous' in match) {
    return undeterminable(
      'ambiguous',
      `${String(match.ambiguous.length)} sections of ${doc.path} are called "${name}"`,
    );
  }
  if (!('section' in match)) return null;
  const { startLine, endLine, qualified } = match.section;
  const text = linesOf(doc, startLine, endLine);
  return quotes(text, quote)
    ? holds({ path: doc.path, line: startLine, found: `quoted in "${qualified}"` })
    : refuted({
        path: doc.path,
        line: startLine,
        read: bounded(text),
        found: `the quote is not in "${qualified}"`,
      });
}

// The quote anywhere in the document; refuted with the line `name` is on, when it is on one.
function quoteInFile(doc: Doc, name: string, quote: string): ClaimCheck {
  const { path } = doc;
  if (quotes(doc.content, quote)) {
    const line = placeQuote(doc.lines, quote);
    const read = line === undefined ? undefined : bounded(linesOf(doc, line, line));
    return holds({ path, line, read, found: 'quoted' });
  }
  const near = name === '' ? null : findSymbol(path, doc.content, name);
  if (near === null) return refuted({ path, found: `the text is nowhere in ${path}` });
  return refuted({
    path,
    line: near.line,
    read: bounded(linesOf(doc, near.line, near.line)),
    found: `the quote is nowhere in ${path}`,
  });
}

// The accepted facts written to the claim's subject document, when the caller passed them.
function knownFactsAt(
  claim: ClaimToCheck,
  inputs: ClaimInputs,
): { path: string; facts: readonly KnownFactText[] } | null {
  const path = subjectPath(claim);
  if (path === null) return null;
  const facts = inputs.knownFacts?.get(path);
  return facts === undefined || facts.length === 0 ? null : { path, facts };
}

// The quote in the known fact the claim's symbol names (its key), else in any fact of the document:
// in its statement or its source's quote. Refuted with the fact's own words and source.
function quoteInKnownFacts(
  known: { path: string; facts: readonly KnownFactText[] },
  symbol: string,
  quote: string,
): ClaimCheck {
  const { path, facts } = known;
  const named = symbol === '' ? facts : facts.filter((fact) => fact.key === symbol);
  if (named.length === 0) {
    return refuted({
      path,
      found: `no known fact "${symbol}" in ${path} (${listOf(facts.map((fact) => fact.key))})`,
    });
  }
  const hit = named.find((fact) => quotes(`${fact.statement}\n${fact.quote}`, quote));
  if (hit !== undefined) {
    return holds({ path, read: bounded(hit.statement), found: `known fact ${hit.key}` });
  }
  const [first] = named;
  if (first === undefined) return refuted({ path, found: `no known fact in ${path}` });
  return refuted({
    path,
    read: bounded(first.quote),
    found: `the quote is not in known fact ${first.key} (${placeOf(first.source)}): ${first.statement}`,
  });
}

function placeOf(place: FactPlace): string {
  return place.line === undefined ? place.path : `${place.path}:${String(place.line)}`;
}

// Whether `text` holds `quote`, whitespace collapsed — and failing that, with markdown's inline
// emphasis and code marks (`*`, `` ` ``) dropped from both, so a quote of the prose holds.
function quotes(text: string, quote: string): boolean {
  const have = collapseWhitespace(text);
  const want = collapseWhitespace(quote);
  if (have.includes(want)) return true;
  const plain = (s: string): string => collapseWhitespace(s.replaceAll(/[*`]/gu, ''));
  const plainWant = plain(want);
  return plainWant !== '' && plain(have).includes(plainWant);
}

// The 1-based line the quote starts on: the first window of lines holding it, narrowed from the
// top while it still does.
function placeQuote(lines: readonly string[], quote: string): number | undefined {
  for (let at = 0; at < lines.length; at += 1) {
    const end = at + QUOTE_PLACE_LINES;
    if (!quotes(lines.slice(at, end).join('\n'), quote)) continue;
    let start = at;
    while (start + 1 < end && quotes(lines.slice(start + 1, end).join('\n'), quote)) start += 1;
    return start + 1;
  }
  return undefined;
}

// The line ranges the claim's `locators` cite in the subject itself.
function citedRanges(claim: ClaimToCheck, path: string): { from: number; to: number }[] {
  const ranges: { from: number; to: number }[] = [];
  for (const raw of claim.locators ?? []) {
    const locator = parseLocator(raw);
    if (locator.path !== path || locator.line === undefined) continue;
    ranges.push({
      from: locator.line,
      to: Math.max(locator.line, locator.lineEnd ?? locator.line),
    });
  }
  return ranges;
}

// ── setting ──────────────────────────────────────────────────────────────────

/** `setting`: the default the target's registry declares for `subject.symbol` (file header). */
export function checkSetting(claim: ClaimToCheck, inputs: ClaimInputs): ClaimCheck {
  const expected = claim.expected;
  if (!isSettingDefault(expected)) {
    return malformed('a setting claim expects a string, number, boolean or null default');
  }
  const key = claim.subject.symbol?.trim() ?? '';
  if (key === '') return malformed('a setting claim names its key in subject.symbol');
  const fact = inputs.settings?.get(key);
  if (fact === undefined) {
    return undeterminable('missing_input', `no registry fact was passed for \`${key}\``);
  }
  if (fact === 'unknown') {
    return undeterminable('fact_unknown', `the registry's default for \`${key}\` is not known`);
  }
  if ('declared' in fact) {
    return refuted({
      path: fact.searched ?? claim.subject.path,
      found: `no setting \`${key}\` is declared`,
    });
  }
  const evidence = {
    path: fact.at?.path ?? claim.subject.path,
    line: fact.at?.line,
    read: fact.at?.text,
    found: `default ${JSON.stringify(fact.default)}`,
  };
  return sameSettingValue(expected, fact.default) ? holds(evidence) : refuted(evidence);
}

function isSettingDefault(value: unknown): value is SettingDefault {
  return (
    value === null ||
    typeof value === 'string' ||
    typeof value === 'number' ||
    typeof value === 'boolean'
  );
}

// The same default, a number or a boolean also as its written text (`"7_200_000"`, `"true"`).
function sameSettingValue(stated: SettingDefault, declared: SettingDefault): boolean {
  if (stated === declared) return true;
  if (typeof stated !== 'string') return false;
  const text = stated.trim();
  if (typeof declared === 'number') {
    const digits = text.replaceAll(/[_\s,]/gu, '');
    return digits !== '' && Number(digits) === declared;
  }
  return (typeof declared === 'boolean' || declared === null) && text === String(declared);
}

/**
 * The default a `defineSetting({ key, default })` — any object literal with `key: '<key>'` — in a
 * TS/JS file declares, when it is a literal (`7_200_000`, `'x'`, `true`, `null`, `-1`): the fact
 * `checkSetting` reads, from the TARGET worktree's text. `{ key, declared: false }` when no object
 * in the file has that key; `'unknown'` when the default is not a literal or the file does not
 * parse.
 */
// eslint-disable-next-line sonarjs/function-return-type -- `SettingFact` is the caller's contract: a fact, or 'unknown'.
export function settingDefaultIn(path: string, content: string, key: string): SettingFact {
  const source = isScriptPath(path) ? scriptOf(path, content) : null;
  if (source === null) return 'unknown';
  let found = null as ts.ObjectLiteralExpression | null;
  const visit = (node: ts.Node): void => {
    if (found !== null) return;
    if (ts.isObjectLiteralExpression(node) && literalProperty(node, 'key') === key) {
      found = node;
      return;
    }
    ts.forEachChild(node, visit);
  };
  ts.forEachChild(source, visit);
  if (found === null) return { key, declared: false, searched: path };
  const property = found.properties.find(
    (p): p is ts.PropertyAssignment =>
      ts.isPropertyAssignment(p) && memberName(p.name) === 'default',
  );
  const literal = property === undefined ? null : literalValue(property.initializer);
  if (property === undefined || literal === null) return 'unknown';
  const line = lineAt(source, property);
  return { key, default: literal.value, at: { path, line, text: lineText(content, line) } };
}

function literalProperty(literal: ts.ObjectLiteralExpression, name: string): string | null {
  for (const property of literal.properties) {
    if (!ts.isPropertyAssignment(property) || memberName(property.name) !== name) continue;
    const value = skipWrappers(property.initializer);
    return ts.isStringLiteralLike(value) ? value.text : null;
  }
  return null;
}

// A literal default's value (`'x'`, `7_200_000`, `-1`, `true`, `null`); null for anything else.
function literalValue(expression: ts.Expression): { value: SettingDefault } | null {
  const value = skipWrappers(expression);
  if (ts.isStringLiteralLike(value)) return { value: value.text };
  if (ts.isNumericLiteral(value)) return { value: Number(value.text) };
  if (
    ts.isPrefixUnaryExpression(value) &&
    value.operator === ts.SyntaxKind.MinusToken &&
    ts.isNumericLiteral(value.operand)
  ) {
    return { value: -Number(value.operand.text) };
  }
  const keyword = KEYWORD_VALUES.get(value.kind);
  return keyword === undefined ? null : { value: keyword };
}

const KEYWORD_VALUES: ReadonlyMap<ts.SyntaxKind, boolean | null> = new Map([
  [ts.SyntaxKind.TrueKeyword, true],
  [ts.SyntaxKind.FalseKeyword, false],
  [ts.SyntaxKind.NullKeyword, null],
]);

// ── command ──────────────────────────────────────────────────────────────────

/** `command`: the script is in `package.json`, and parses the stated flag (file header). */
export function checkCommand(claim: ClaimToCheck, inputs: ClaimInputs): ClaimCheck {
  const expected = claim.expected;
  if (
    !isRecordLike(expected) ||
    typeof expected['script'] !== 'string' ||
    expected['script'] === ''
  ) {
    return malformed('a command claim expects { script, flag? }');
  }
  const flagValue = expected['flag'];
  if (flagValue !== undefined && typeof flagValue !== 'string') {
    return malformed("a command claim's flag is a string");
  }
  const script = expected['script'];
  const path = subjectPath(claim);
  if (path === null) return malformed(`"${claim.subject.path}" is not a repo path`);
  const packages = packagesFor(path, inputs.packageScripts);
  if (packages.length === 0) {
    return undeterminable('missing_input', `no package.json scripts were passed for ${path}`);
  }
  const owner = packages
    .map((entry) => ({ path: entry.path, command: scriptCommand(entry.scripts, script) }))
    .find((entry): entry is { path: string; command: string } => entry.command !== null);
  if (owner === undefined) {
    if (packages.some((entry) => entry.scripts === 'unknown')) {
      return undeterminable('fact_unknown', `a package.json for ${path} could not be read`);
    }
    const [nearest] = packages;
    const names =
      nearest === undefined || nearest.scripts === 'unknown' ? [] : Object.keys(nearest.scripts);
    return refuted({
      path: nearest?.path ?? 'package.json',
      found: `no script "${script}"; it has ${listOf(andMore(names, 12)) || 'none'}`,
    });
  }
  const command = owner.command;
  const scriptEvidence = {
    path: owner.path,
    read: `"${script}": "${command}"`,
    found: 'the script is there',
  };
  const flag = flagValue?.trim() ?? '';
  if (flag === '') return holds(scriptEvidence);
  return flagOfScript(inputs, { path, script, owner, flag, scriptEvidence });
}

// `command` with a flag: the flag in the argument parsing of the file the script runs.
function flagOfScript(
  inputs: ClaimInputs,
  at: {
    path: string;
    script: string;
    owner: { path: string; command: string };
    flag: string;
    scriptEvidence: ClaimEvidence;
  },
): ClaimCheck {
  const { path, script, owner, flag, scriptEvidence } = at;
  const command = owner.command;
  // A claim whose subject is the very file the script names (its path ends in the script's entry
  // word) is checked there, as written.
  const named = command.split(/\s+/u).find((token) => SCRIPT_ENTRY_RE.test(token));
  const own = named === undefined ? null : entryFile(inputs, path, named);
  if (own !== null && own.path === path) return flagInEntry(own, flag);
  // Else the file the script runs — followed where pnpm hands it on to another workspace package
  // (`script-entry.ts`, verified-review-cycle 11.2).
  const run = scriptEntryOf(owner.path, command, {
    files: inputs.files ?? new Map(),
    packageScripts: inputs.packageScripts ?? new Map(),
  });
  switch (run.kind) {
    case 'none': {
      return undeterminable(
        'needs_reading',
        `"${script}" (\`${command}\`): ${run.why}, so its argument parsing is not read here`,
        scriptEvidence,
      );
    }
    case 'read': {
      return undeterminable(
        'missing_input',
        `"${script}" hands on through ${listOf(run.paths)}, which were not passed in`,
      );
    }
    case 'entry': {
      // A script's own file may be named by its tail (the subject, or a passed file ending in it);
      // a hand-off names the file exactly.
      const entry = run.handedOn
        ? exactEntryFile(inputs, run.path)
        : entryFile(inputs, path, entryTokenOf(owner.path, run.path));
      if (entry === null) {
        return undeterminable(
          'missing_input',
          `"${script}" runs ${run.path}, whose text was not passed in`,
        );
      }
      return flagInEntry(entry, flag);
    }
  }
}

function flagInEntry(entry: { path: string; file: ClaimFileRead }, flag: string): ClaimCheck {
  if (entry.file.read === 'absent') return refuted({ path: entry.path, found: NO_FILE });
  if (entry.file.read !== 'ok') return unreadable(entry.path, entry.file.read);
  return flagInParsing(entry.path, entry.file.content, flag);
}

// The entry's path as its script wrote it: relative to the script's own package.
function entryTokenOf(ownerPackage: string, entryPath: string): string {
  const dir = dirOf(ownerPackage);
  return dir !== '' && entryPath.startsWith(`${dir}/`)
    ? entryPath.slice(dir.length + 1)
    : entryPath;
}

function exactEntryFile(
  inputs: ClaimInputs,
  path: string,
): { path: string; file: ClaimFileRead } | null {
  const file = fileOf(inputs, path);
  return file === undefined ? null : { path, file };
}

function flagInParsing(path: string, content: string, flag: string): ClaimCheck {
  const [name = '', ...rest] = flag.split(/\s+/u);
  const value = rest.join(' ');
  const source = isScriptPath(path) ? scriptOf(path, content) : null;
  if (source === null) {
    return undeterminable(
      'unparsed',
      `${path} is not TypeScript or JavaScript; its flags are not read here`,
    );
  }
  const parsing = flagsParsed(source);
  const hit = parsing.find((parsed) => parsed.flag === name || parsed.flag === name.split('=')[0]);
  if (hit === undefined) {
    if (parsing.length === 0) {
      return undeterminable(
        'needs_reading',
        `${path} parses no flag of its own (it may hand its arguments on)`,
      );
    }
    const taken = listOf(andMore([...new Set(parsing.map((parsed) => parsed.flag))], 12));
    return refuted({ path, found: `${name} is not among the flags it parses: ${taken}` });
  }
  const evidence = {
    path,
    line: hit.line,
    read: lineText(content, hit.line),
    found: `${name} is parsed`,
  };
  if (value !== '') {
    return undeterminable(
      'value_not_checked',
      `${name} is parsed; the value "${value}" is not checked`,
      evidence,
    );
  }
  return holds(evidence);
}

// The flags a script's own argument parsing takes, each with its line: `parseArgs({ options })`'s
// keys (`--name`, and `-x` for a `short`), yargs' `.option('name')`, and every string literal
// that is a flag (`'--name'`, `'--name='`, commander's `'-n, --name <v>'`).
interface ParsedFlag {
  readonly flag: string;
  readonly line: number;
}

function flagsParsed(source: ts.SourceFile): ParsedFlag[] {
  const flags: ParsedFlag[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      const name = calleeName(node.expression);
      if (name === 'parseArgs') flags.push(...parseArgsOptions(source, node));
      const [first] = node.arguments;
      if ((name === 'option' || name === 'options') && first !== undefined) {
        const literal = skipWrappers(first);
        if (ts.isStringLiteralLike(literal) && /^[\w-]+$/u.test(literal.text)) {
          flags.push({ flag: `--${literal.text}`, line: lineAt(source, node) });
        }
      }
    }
    if (ts.isStringLiteralLike(node)) {
      for (const flag of flagsInLiteral(node.text))
        flags.push({ flag, line: lineAt(source, node) });
    }
    ts.forEachChild(node, visit);
  };
  ts.forEachChild(source, visit);
  return flags;
}

function parseArgsOptions(source: ts.SourceFile, call: ts.CallExpression): ParsedFlag[] {
  return call.arguments.flatMap((arg) => {
    const config = skipWrappers(arg);
    if (!ts.isObjectLiteralExpression(config)) return [];
    return config.properties.flatMap((property) => {
      if (!ts.isPropertyAssignment(property) || memberName(property.name) !== 'options') return [];
      const options = skipWrappers(property.initializer);
      return ts.isObjectLiteralExpression(options) ? optionFlags(source, options) : [];
    });
  });
}

// Each option of a `parseArgs` `options` object as `--name`, and `-x` for its `short`.
function optionFlags(source: ts.SourceFile, options: ts.ObjectLiteralExpression): ParsedFlag[] {
  return options.properties.flatMap((option) => {
    const name = memberName(option.name);
    if (name === null) return [];
    const line = lineAt(source, option);
    const spec = ts.isPropertyAssignment(option) ? skipWrappers(option.initializer) : undefined;
    const short =
      spec !== undefined && ts.isObjectLiteralExpression(spec)
        ? literalProperty(spec, 'short')
        : null;
    return short === null
      ? [{ flag: `--${name}`, line }]
      : [
          { flag: `--${name}`, line },
          { flag: `-${short}`, line },
        ];
  });
}

// The flags a literal is: `--name`, `--name=`, or a list of them with an argument spec
// (`-n, --name <value>`, `--name [value]`). Prose that begins with a flag (`--name is required`) is
// not one.
function flagsInLiteral(text: string): string[] {
  const words = text.trim().split(/\s+/u);
  if (!words[0]?.startsWith('-')) return [];
  const argumentAt = words.findIndex((word) => word.startsWith('<') || word.startsWith('['));
  const spec = (argumentAt === -1 ? words : words.slice(0, argumentAt)).join(' ');
  const parts = (spec.endsWith('=') ? spec.slice(0, -1) : spec)
    .split(/[,|]/u)
    .map((part) => part.trim());
  return parts.every((part) => FLAG_RE.test(part)) ? parts : [];
}

const FLAG_RE = /^--?\w[\w-]*$/u;

function packagesFor(
  path: string,
  scripts: ReadonlyMap<string, PackageScriptsFact> | undefined,
): { path: string; scripts: PackageScriptsFact }[] {
  if (scripts === undefined) return [];
  const found: { path: string; scripts: PackageScriptsFact }[] = [];
  let dir = dirOf(path);
  for (;;) {
    const candidate = dir === '' ? 'package.json' : `${dir}/package.json`;
    const fact = scripts.get(candidate);
    if (fact !== undefined) found.push({ path: candidate, scripts: fact });
    if (dir === '') return found;
    dir = dirOf(dir);
  }
}

// A script's command in a package's scripts; null when it has none of that name.
function scriptCommand(scripts: PackageScriptsFact, name: string): string | null {
  if (scripts === 'unknown') return null;
  return new Map(Object.entries(scripts)).get(name) ?? null;
}

// The file a script's entry token names: the subject when its path ends in the token, else a
// passed file whose path does.
function entryFile(
  inputs: ClaimInputs,
  subject: string,
  token: string,
): { path: string; file: ClaimFileRead } | null {
  const tail = normalizeRepoPath(token);
  if (tail === null) return null;
  const endsIn = (p: string): boolean => p === tail || p.endsWith(`/${tail}`);
  if (endsIn(subject)) {
    const file = fileOf(inputs, subject);
    if (file !== undefined) return { path: subject, file };
  }
  for (const [p, file] of inputs.files ?? []) if (endsIn(p)) return { path: p, file };
  return null;
}

// ── shell_flag ───────────────────────────────────────────────────────────────

/** `shell_flag`: the flag, and its value, on an invocation at the subject (file header). */
export function checkShellFlag(claim: ClaimToCheck, inputs: ClaimInputs): ClaimCheck {
  const expected = claim.expected;
  if (
    !isRecordLike(expected) ||
    typeof expected['flag'] !== 'string' ||
    expected['flag'].trim() === ''
  ) {
    return malformed('a shell_flag claim expects { flag, value? }');
  }
  const value = expected['value'];
  if (value !== undefined && typeof value !== 'string') {
    return malformed("a shell_flag claim's value is a string");
  }
  const flag = expected['flag'].trim();
  const read = subjectRead(claim, inputs);
  if ('outcome' in read) return read;
  const { path, content } = read;
  const commands = logicalLines(content);
  const passing = commands.filter((command) => command.text.includes(flag));
  if (passing.length === 0)
    return refuted({ path, found: `no invocation in ${path} passes ${flag}` });
  const cited = citedRanges(claim, path);
  const atLocator = passing.filter((command) =>
    cited.some((range) => command.from <= range.to && command.to >= range.from),
  );
  const sites = (atLocator.length > 0 ? atLocator : passing).flatMap((command) =>
    flagValues(command.text, flag).map((found) => ({ command, found })),
  );
  if (sites.length === 0) {
    return undeterminable(
      'needs_reading',
      `${flag} is in ${path}, but not as a flag of an invocation read here`,
      evidenceAt(path, passing[0]),
    );
  }
  const stated = value === undefined ? '' : value.trim();
  if (stated === '') return holds(evidenceAt(path, sites[0]?.command, `${flag} is passed`));
  const match = sites.find((site) => site.found === stated);
  if (match !== undefined) return holds(evidenceAt(path, match.command, `${flag} ${stated}`));
  const unknown = sites.find((site) => site.found === null || site.found.includes('$'));
  if (unknown !== undefined) {
    return undeterminable(
      'value_not_checked',
      `${flag} takes ${unknown.found ?? 'no literal value'} at ${path}:${String(unknown.command.from)}`,
      evidenceAt(path, unknown.command, `${flag} ${unknown.found ?? ''}`.trim()),
    );
  }
  const [first] = sites;
  return refuted(evidenceAt(path, first?.command, `${flag} ${first?.found ?? ''}`.trim()));
}

interface LogicalLine {
  readonly from: number;
  readonly to: number;
  readonly text: string;
}

// The file's commands: lines joined across a trailing `\`, comment lines (`#`, `//`) left out.
function logicalLines(content: string): LogicalLine[] {
  const commands: LogicalLine[] = [];
  let from = 0;
  let parts: string[] = [];
  for (const [index, line] of splitLines(content).entries()) {
    const trimmed = line.trim();
    if (parts.length === 0 && (trimmed.startsWith('#') || trimmed.startsWith('//'))) continue;
    const continued = trimmed.endsWith('\\');
    if (parts.length === 0) from = index + 1;
    parts.push(continued ? trimmed.slice(0, -1) : trimmed);
    if (continued) continue;
    commands.push({ from, to: index + 1, text: parts.join(' ') });
    parts = [];
  }
  if (parts.length > 0) {
    commands.push({ from, to: from + parts.length - 1, text: parts.join(' ') });
  }
  return commands;
}

// Each value `flag` takes in a command: `--flag value` (null when the next word is another flag or
// there is none) or `--flag=value`, quotes and a YAML list's commas taken off.
function flagValues(command: string, flag: string): (string | null)[] {
  const words = command
    .split(/\s+/u)
    .map((word) => unquoted(word))
    .filter((word) => word !== '');
  const values: (string | null)[] = [];
  words.forEach((word, index) => {
    if (word === flag) {
      const next = words[index + 1];
      values.push(next === undefined || next.startsWith('-') ? null : next);
    } else if (word.startsWith(`${flag}=`)) {
      values.push(word.slice(flag.length + 1));
    }
  });
  return values;
}

// A word without the quotes, brackets and commas a YAML or JSON list wraps it in.
function unquoted(word: string): string {
  let from = 0;
  let to = word.length;
  while (from < to && '["\''.includes(word.charAt(from))) from += 1;
  while (to > from && ']"\','.includes(word.charAt(to - 1))) to -= 1;
  return word.slice(from, to);
}

function evidenceAt(path: string, command: LogicalLine | undefined, found?: string): ClaimEvidence {
  if (command === undefined) return { path, found: found ?? '' };
  const text = bounded(command.text);
  return { path, line: command.from, read: text, found: found ?? text };
}

// ── area ─────────────────────────────────────────────────────────────────────

/** `area`: the code map gives the subject's path the stated area (file header). */
export function checkArea(claim: ClaimToCheck, inputs: ClaimInputs): ClaimCheck {
  const expected = claim.expected;
  if (typeof expected !== 'string' || expected.trim() === '') {
    return malformed('an area claim expects a functional area id');
  }
  const path = subjectPath(claim);
  if (path === null) return malformed(`"${claim.subject.path}" is not a repo path`);
  const fact = inputs.areas?.get(path);
  if (fact === undefined)
    return undeterminable('missing_input', `no code-map areas were passed for ${path}`);
  if (fact === 'unknown')
    return undeterminable('fact_unknown', `the code map's areas for ${path} are not known`);
  const evidence = {
    path: fact.policy ?? path,
    found:
      fact.areas.length === 0
        ? `the code map gives ${path} no area`
        : `the code map gives ${path} ${listOf(fact.areas.map((area) => ticked(area)))}`,
  };
  return fact.areas.includes(expected.trim()) ? holds(evidence) : refuted(evidence);
}

// ── order ────────────────────────────────────────────────────────────────────

/** `order`: not settled deterministically — Phase 3's reading verifier reads it. */
export function checkOrder(claim: ClaimToCheck): ClaimCheck {
  const expected = stringList(claim.expected);
  if (expected?.length !== 2)
    return malformed('an order claim expects the two steps, first one first');
  return undeterminable('needs_reading', 'the order of two steps is settled by reading the code');
}

// ── behaviour (11.3) ─────────────────────────────────────────────────────────

const FAILURE_OUTCOME_SET: ReadonlySet<string> = new Set(FAILURE_OUTCOMES);

// Why a behaviour claim's `expected` does not fit its kind; null when it does.
function behaviourShapeProblem(kind: string, expected: unknown): string | null {
  switch (kind) {
    case 'can_throw': {
      return typeof expected === 'boolean' ? null : 'a can_throw claim expects true or false';
    }
    case 'reachable': {
      return isRecordLike(expected) &&
        typeof expected['reachable'] === 'boolean' &&
        optionalText(expected['from'])
        ? null
        : 'a reachable claim expects { reachable: true | false, from?: "<entry point>" }';
    }
    case 'failure': {
      return isRecordLike(expected) &&
        typeof expected['outcome'] === 'string' &&
        FAILURE_OUTCOME_SET.has(expected['outcome']) &&
        optionalText(expected['within'])
        ? null
        : `a failure claim expects { outcome: ${[...FAILURE_OUTCOMES].join(' | ')}, within?: "<function>" }`;
    }
    case 'retention': {
      return isRecordLike(expected) &&
        typeof expected['retained'] === 'boolean' &&
        typeof expected['after'] === 'string' &&
        expected['after'].trim() !== ''
        ? null
        : 'a retention claim expects { retained: true | false, after: "<the event>" }';
    }
    default: {
      return `"${kind}" is not a behaviour claim kind`;
    }
  }
}

function optionalText(value: unknown): boolean {
  return value === undefined || (typeof value === 'string' && value.trim() !== '');
}

/**
 * `can_throw`, `reachable`, `failure`, `retention`: the mechanical part only (file header) — then
 * left for reading.
 */
export function checkBehaviour(claim: ClaimToCheck, inputs: ClaimInputs): ClaimCheck {
  const problem = behaviourShapeProblem(claim.kind, claim.expected);
  if (problem !== null) return malformed(problem);
  const symbol = claim.subject.symbol?.trim() ?? '';
  if (symbol === '') {
    return malformed(`a ${claim.kind} claim names the function, call or store as subject.symbol`);
  }
  const read = subjectRead(claim, inputs);
  if (!('content' in read)) return read;
  const name = lastIdentifierOf(symbol);
  if (name !== null && wordAt(read.content, name) === -1) {
    return malformed(
      `\`${name}\` does not occur in ${read.path} — name the file the ${claim.kind === 'retention' ? 'store' : 'code'} is in as subject.path`,
    );
  }
  return undeterminable(
    'needs_reading',
    `what ${ticked(symbol)} does is settled by reading the code`,
  );
}

// The last identifier a symbol names — `save` of `this.store.save()`, `Runner.run` → `run`; null
// when it names none (a phrase).
function lastIdentifierOf(symbol: string): string | null {
  // A call's arguments are not what it names: `this.record(id, body)` names `record`.
  const bare = withoutParentheses(symbol).trim();
  // A phrase ("the session map") names no one identifier: not checked.
  if (/\s/u.test(bare)) return null;
  return bare.match(/[A-Za-z_$][\w$]*/gu)?.at(-1) ?? null;
}

// The text with every parenthesised part taken out, nesting followed.
function withoutParentheses(text: string): string {
  let depth = 0;
  let out = '';
  for (const char of text) {
    if (char === '(') depth += 1;
    else if (char === ')') depth = Math.max(0, depth - 1);
    else if (depth === 0) out += char;
  }
  return out;
}

// ── shared ───────────────────────────────────────────────────────────────────

const NO_FILE = 'no file at this path';

// Evidence as the checks build it, a place or a read possibly not known; `withoutUndefined` makes
// it a `ClaimEvidence`.
interface EvidenceDraft {
  readonly path: string;
  readonly line?: number | undefined;
  readonly read?: string | undefined;
  readonly found: string;
}

function holds(evidence?: EvidenceDraft): ClaimCheck {
  return evidence === undefined
    ? { outcome: 'holds' }
    : { outcome: 'holds', evidence: withoutUndefined(evidence) };
}

function refuted(evidence: EvidenceDraft): ClaimCheck {
  return { outcome: 'refuted', evidence: withoutUndefined(evidence) };
}

function undeterminable(
  why: UndeterminableWhy,
  reason: string,
  evidence?: EvidenceDraft,
): ClaimCheck {
  return evidence === undefined
    ? { outcome: 'undeterminable', why, reason }
    : { outcome: 'undeterminable', why, reason, evidence: withoutUndefined(evidence) };
}

function malformed(reason: string): ClaimCheck {
  return undeterminable('malformed', reason);
}

function unreadable(path: string, why: ClaimReadFailure): ClaimCheck {
  return { outcome: 'unreadable', path, why };
}

function missingRead(path: string): ClaimCheck {
  return undeterminable('missing_input', `${path} was not read for the check`);
}

// Evidence with no `line` or `read` key it has no value for.
function withoutUndefined(evidence: EvidenceDraft): ClaimEvidence {
  const { line, read, ...rest } = evidence;
  return {
    ...rest,
    ...(line !== undefined && { line }),
    ...(read !== undefined && { read }),
  };
}

function subjectPath(claim: ClaimToCheck): string | null {
  const path = normalizeRepoPath(claim.subject.path);
  return path === null || path === '' ? null : path;
}

function fileOf(inputs: ClaimInputs, path: string): ClaimFileRead | undefined {
  return inputs.files?.get(path);
}

// The subject's text, or the outcome that stands in for it: malformed path, not passed, absent
// (refuted), or a failed read (unreadable).
function subjectRead(
  claim: ClaimToCheck,
  inputs: ClaimInputs,
): { path: string; content: string } | ClaimCheck {
  const path = subjectPath(claim);
  if (path === null) return malformed(`"${claim.subject.path}" is not a repo path`);
  const file = fileOf(inputs, path);
  if (file === undefined) return missingRead(path);
  if (file.read === 'absent') return refuted({ path, found: NO_FILE });
  if (file.read !== 'ok') return unreadable(path, file.read);
  return { path, content: file.content };
}

function stringList(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null;
  const items = value.filter((item): item is string => typeof item === 'string');
  return items.length === value.length ? [...new Set(items.map((item) => item.trim()))] : null;
}

function isRecordLike(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isScriptPath(path: string): boolean {
  return SCRIPT_KINDS.has(extensionOf(path));
}

function extensionOf(path: string): string {
  const name = path.slice(path.lastIndexOf('/') + 1);
  const dot = name.lastIndexOf('.');
  return dot <= 0 ? '' : name.slice(dot + 1).toLowerCase();
}

function lineAt(source: ts.SourceFile, node: ts.Node): number {
  return source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
}

function lineText(content: string, line: number): string {
  return bounded(splitLines(content)[line - 1] ?? '');
}

function lineEvidence(path: string, content: string, line: number, found: string): ClaimEvidence {
  return { path, line, read: lineText(content, line), found };
}

function oneLineText(source: ts.SourceFile, node: ts.Node): string {
  return truncate(collapseWhitespace(node.getText(source)), 80);
}

function ticked(text: string): string {
  return `\`${text}\``;
}

function bounded(text: string): string {
  return truncate(text.trim(), EVIDENCE_MAX);
}

// Where `word` occurs in `text` with no identifier character on either side; -1 when it does not.
function wordAt(text: string, word: string): number {
  for (let from = 0; ; ) {
    const at = text.indexOf(word, from);
    if (at === -1) return -1;
    if (!isWordChar(text[at - 1]) && !isWordChar(text[at + word.length])) return at;
    from = at + 1;
  }
}

function isWordChar(char: string | undefined): boolean {
  return char !== undefined && /[\w$-]/u.test(char);
}
