// Document-catalog lint (doc-catalog Phase 1) — the schema doc's "Hard
// rules", as errors, plus softer authoring warnings, plus advisories that
// never fail (a functional area named by its former id). Pure: everything it
// checks against (concern vocabulary, live activity keys, area ids, path
// existence) is injected, so the same lint runs in the CLI script, in CI and
// in tests without touching disk or DB.
//
// The COMPILER never throws so the pipeline keeps running; the LINT is where
// a broken catalog fails loudly. Compile-time skips (bad YAML, schema
// violations, duplicate ids) are therefore promoted to errors here.

import type { BaseSetLevel, CompiledDocument, DocumentIndex } from '@rogo/api-schemas';
import { BASE_SLOTS, BASIC_PRINCIPLE_TITLES, baseFieldValues, baseSlotOf } from '@rogo/api-schemas';
import { normalizeRepoPath } from '@rogo/api-schemas/primitives';

import { lintObligationItems } from '../obligation-ledger/item-lint.js';

import { hasScope, isDeliverable, WORK_ANSWERING_KEYS } from './select.js';

export interface DocumentLintVocabulary {
  concerns: ReadonlySet<string>;
  // The functional areas the repo's code map defines: their current ids.
  functionalAreas: ReadonlySet<string>;
  // A former id (the central list's `formerly`) → every current id listing it. A document
  // naming one still resolves — to all of them, for a split — so it is an advisory to write
  // the current id, never a failure (_plans/functional-areas/functional-area-hierarchy.md,
  // 2.4). Absent = no former ids.
  formerFunctionalAreas?: ReadonlyMap<string, readonly string[]>;
  // Exact activity type or role → the LIVE activity types it expands to.
  // `null` = not a recognized token at all; `[]` = recognized but expands to
  // zero live activities (both are errors, worded differently).
  expandActivityKey(key: string): string[] | null;
  // Repo-root-relative path existence, for `examples` anchors.
  pathExists(relPath: string): boolean;
  // The `##` sections Rogo renders into a design document a document's instructions may cite
  // (`design/design.md`, model-step-tools 2.4); null for a path it does not render. Absent: the
  // locator check does not run.
  renderedSectionsOf?: (path: string) => readonly string[] | null;
}

// The repo's base-set settings (`documents:` in `_rogo/rogo.yaml`): where the explanations live
// and how strictly a missing slot or `_docs` file is held. Absent: the repo-level base-set check
// does not run (each document's own `base:` / `explainedIn:` is still checked).
export interface DocumentLintBaseSet {
  level: BaseSetLevel;
  docsRoot: string;
}

export interface DocumentLintResult {
  errors: string[];
  warnings: string[];
  // Printed, never failing: a functional area named by a former id.
  advisories: string[];
}

// Required body sections per kind (schema doc, "kind and the body").
const REQUIRED_SECTIONS: Record<CompiledDocument['kind'], string[]> = {
  rule: ['Statement', 'Why'],
  architecture: ['Summary', 'Constraints'],
  standard: ['Summary', 'Conventions'],
  checklist: ['Items'],
  reference: [],
};

// Modality is a field, not prose (hard rule 3).
const MODAL_VERBS = ['must', 'shall', 'should', 'may'];
// No all-caps RFC-2119 keyword anywhere in a reference document (hard rule 4).
const RFC_2119_CAPS = /\b(?:MUST|SHALL|SHOULD|MAY|REQUIRED|RECOMMENDED|OPTIONAL)\b/;

export function lintDocuments(
  index: DocumentIndex,
  vocab: DocumentLintVocabulary,
  baseSet?: DocumentLintBaseSet,
): DocumentLintResult {
  // A file the compiler had to skip is an authoring defect, not background
  // noise — the lint's whole job is to refuse it.
  const errors: string[] = [...index.warnings];
  const warnings: string[] = [];
  const advisories: string[] = [];
  const ids = new Set(index.documents.map((doc) => doc.id));

  for (const doc of index.documents) {
    lintVocabularies(doc, vocab, errors, advisories);
    lintActivityKeys(doc, vocab, errors);
    lintForce(doc, errors, warnings);
    lintAnsweredInWork(doc, vocab, warnings);
    lintBody(doc, errors, warnings);
    lintLineage(doc, ids, vocab, errors, warnings);
    lintBaseFields(doc, vocab, errors);
    lintLocators(doc, vocab, errors);
  }
  lintBaseOwners(index.documents, errors);
  if (baseSet !== undefined) lintBaseSet(index.documents, vocab, baseSet, errors, warnings);

  return { errors, warnings, advisories };
}

// ── locators into Rogo's rendered documents (model-step-tools 2.4) ───────────

// `design/design.md#Functional areas`: a rendered document's path and what follows its `#`.
const LOCATOR = /\b([a-z][\w-]*\/[\w-]+\.md)#([^)\n]+)/gu;

// A heading an instruction asks the author to write itself: "in a `### Side effects` section".
const ASKED_HEADING = /`#{2,6} ([^`]+)`/gu;

// An instruction that tells an author to cite a section of a design document must name one the
// renderer writes, or one the same instruction asks the author to write (a `### <Name>` section of
// the narrative): a section that is neither leaves the author writing a heading of their own just
// to have something to cite. The text after `#` names a section when it starts with its name (an
// instruction goes on after the locator: "#Functional areas in the CR docs folder").
function lintLocators(
  doc: CompiledDocument,
  vocab: DocumentLintVocabulary,
  errors: string[],
): void {
  const sectionsOf = vocab.renderedSectionsOf;
  if (sectionsOf === undefined) return;
  const texts = [...Object.values(doc.activities), doc.remedy ?? '', doc.denyHint ?? ''];
  for (const text of texts) {
    const flat = text.replaceAll(/\s+/gu, ' ');
    const asked = [...flat.matchAll(ASKED_HEADING)].map((match) => match[1] ?? '');
    for (const match of flat.matchAll(LOCATOR)) {
      const [, file = '', after = ''] = match;
      const sections = sectionsOf(file);
      if (sections === null) continue;
      const named = [...sections, ...asked].some(
        (name) => name !== '' && after.toLowerCase().startsWith(name.toLowerCase()),
      );
      if (!named)
        errors.push(
          `${doc.sourceFile}: ${file}#${after.trim()} names a section ${file} does not render; it renders: ${sections.join(', ')}`,
        );
    }
  }
}

// ── unknown vocabulary values (hard rule 1) ────────────────────────────────

function lintVocabularies(
  doc: CompiledDocument,
  vocab: DocumentLintVocabulary,
  errors: string[],
  advisories: string[],
): void {
  for (const concern of doc.concerns) {
    if (!vocab.concerns.has(concern)) {
      errors.push(`${doc.sourceFile}: unknown concern "${concern}"`);
    }
  }
  for (const area of doc.functionalAreas) {
    if (vocab.functionalAreas.has(area)) continue;
    const current = vocab.formerFunctionalAreas?.get(area);
    if (current === undefined || current.length === 0) {
      errors.push(`${doc.sourceFile}: unknown functional area "${area}"`);
      continue;
    }
    const names = current.map((id) => `"${id}"`).join(' and ');
    const noun = current.length === 1 ? 'id' : 'ids';
    advisories.push(
      `${doc.sourceFile}: functional area "${area}" is a former id — it resolves, but use the current ${noun} ${names}`,
    );
  }
}

function lintActivityKeys(
  doc: CompiledDocument,
  vocab: DocumentLintVocabulary,
  errors: string[],
): void {
  for (const key of [...Object.keys(doc.activities), ...doc.excludeActivities]) {
    const expanded = vocab.expandActivityKey(key);
    if (expanded === null) {
      errors.push(`${doc.sourceFile}: "${key}" is neither a live activity type nor a role`);
    } else if (expanded.length === 0) {
      errors.push(`${doc.sourceFile}: activities key "${key}" expands to zero live activities`);
    }
  }
}

// ── force axis ─────────────────────────────────────────────────────────────

function lintForce(doc: CompiledDocument, errors: string[], warnings: string[]): void {
  // If it binds, it is in the prompt (hard rule 2).
  if (doc.severity === 'blocking' && doc.delivery === 'reference') {
    errors.push(`${doc.sourceFile}: severity "blocking" with delivery "reference"`);
  }
  if (doc.modality !== undefined && doc.kind !== 'rule') {
    warnings.push(`${doc.sourceFile}: modality is meaningful only on kind "rule" — ignored`);
  }
  if (doc.severity === 'blocking' && doc.evidence === 'none') {
    warnings.push(
      `${doc.sourceFile}: blocking with evidence "none" — the gate can demand a row but no proof`,
    );
  }
  // A warning, not an error: a rule that genuinely holds everywhere is
  // unscoped by right. But an unscoped blocking document reaches every step
  // it is addressed to, at every point of every CR, and each one owes an
  // answer to every item of it, with no whole-document `not_applicable`
  // (pipeline-efficiency #12b; the obligation ledger, 7.3) — so the
  // author is asked to say where it applies when it does not apply
  // everywhere. Deprecated and superseded documents are never delivered.
  if (doc.severity === 'blocking' && isDeliverable(doc) && !hasScope(doc)) {
    warnings.push(
      `${doc.sourceFile}: blocking with no scope (no paths, functionalAreas or requestKinds) — every step it reaches owes an answer to each of its items, and none may answer the whole document not_applicable; scope it unless it holds everywhere`,
    );
  }
}

// ── answered in the work (in-session-doer-validation Q1) ───────────────────

// `answeredInWork: true` asks a designer's or a planner's `holds` to cite its own rendered work.
// Warnings, never errors: each case below is a mark that changes nothing, not a broken catalog.
function lintAnsweredInWork(
  doc: CompiledDocument,
  vocab: DocumentLintVocabulary,
  warnings: string[],
): void {
  if (doc.answeredInWork !== true) return;
  if (doc.kind === 'reference') {
    warnings.push(
      `${doc.sourceFile}: answeredInWork on kind "reference" — it owes no obligations; remove it`,
    );
    return;
  }
  if (doc.evidence !== 'cite_file' && doc.evidence !== 'quote_line') {
    warnings.push(
      `${doc.sourceFile}: answeredInWork with evidence "${doc.evidence}" — a work-answered holds cites the work (a design section, a plan step); give it evidence cite_file or quote_line`,
    );
  }
  const workTypes = new Set(
    WORK_ANSWERING_KEYS.flatMap((key) => vocab.expandActivityKey(key) ?? []),
  );
  const addressed = Object.keys(doc.activities).flatMap(
    (key) => vocab.expandActivityKey(key) ?? [],
  );
  if (!addressed.some((type) => workTypes.has(type))) {
    warnings.push(
      `${doc.sourceFile}: answeredInWork, but no activities key reaches the ${WORK_ANSWERING_KEYS.join(' or the ')} — the only activities it applies to; address one, or remove it`,
    );
  }
}

// ── body contract ──────────────────────────────────────────────────────────

function lintBody(doc: CompiledDocument, errors: string[], warnings: string[]): void {
  const headings = new Set(doc.bodySections.map((s) => s.heading.toLowerCase()));
  for (const required of REQUIRED_SECTIONS[doc.kind]) {
    if (!headings.has(required.toLowerCase())) {
      errors.push(`${doc.sourceFile}: kind "${doc.kind}" requires a \`## ${required}\` section`);
    }
  }

  if (doc.kind === 'rule') {
    const statement = doc.statement.toLowerCase();
    const words = new Set(statement.split(/[^a-z]+/));
    for (const verb of MODAL_VERBS) {
      if (words.has(verb)) {
        errors.push(
          `${doc.sourceFile}: modal verb "${verb}" inside \`## Statement\` — modality is a field, not prose`,
        );
      }
    }
  }

  if (doc.kind === 'reference' && RFC_2119_CAPS.test(doc.body)) {
    errors.push(`${doc.sourceFile}: RFC-2119 keyword in a reference document — it never binds`);
  }

  // The obligation list (design-review-convergence 7.1 / 7.11): numbering, mixed markers, tags.
  const items = lintObligationItems(doc);
  errors.push(...items.errors);
  warnings.push(...items.warnings);
}

// ── lineage + anchors ──────────────────────────────────────────────────────

function lintLineage(
  doc: CompiledDocument,
  ids: ReadonlySet<string>,
  vocab: DocumentLintVocabulary,
  errors: string[],
  warnings: string[],
): void {
  for (const target of doc.replaces) {
    if (!ids.has(target)) {
      errors.push(
        `${doc.sourceFile}: replaces "${target}", which is not a document in the catalog`,
      );
    }
  }
  if (doc.supersededBy !== null && !ids.has(doc.supersededBy)) {
    errors.push(
      `${doc.sourceFile}: supersededBy "${doc.supersededBy}", which is not a document in the catalog`,
    );
  }
  if (doc.supersededBy !== null && doc.status !== 'superseded') {
    warnings.push(`${doc.sourceFile}: supersededBy is set but status is "${doc.status}"`);
  }

  lintAnchors(doc, vocab, errors);
}

function lintAnchors(doc: CompiledDocument, vocab: DocumentLintVocabulary, errors: string[]): void {
  for (const anchor of [...(doc.examples?.good ?? []), ...(doc.examples?.bad ?? [])]) {
    if (!vocab.pathExists(anchor)) {
      errors.push(`${doc.sourceFile}: example "${anchor}" does not exist in the repository`);
    }
  }

  if (doc.check !== undefined) {
    if (doc.check.runner === 'allowlisted_script' && doc.check.script === undefined) {
      errors.push(`${doc.sourceFile}: check.runner "allowlisted_script" requires check.script`);
    }
    if (doc.check.runner !== 'allowlisted_script' && doc.check.pattern === undefined) {
      errors.push(`${doc.sourceFile}: check.runner "${doc.check.runner}" requires check.pattern`);
    }
  }
}

// ── the base set (architecture-base-documents 1.2; `BASE_SLOTS`) ───────────

// One document's own base fields: a dead `explainedIn` on any document; on a `base:` document, the
// explanation its slot requires, and a status that still delivers it.
function lintBaseFields(
  doc: CompiledDocument,
  vocab: DocumentLintVocabulary,
  errors: string[],
): void {
  if (doc.explainedIn !== undefined && !vocab.pathExists(doc.explainedIn)) {
    errors.push(
      `${doc.sourceFile}: explainedIn "${doc.explainedIn}" does not exist in the repository`,
    );
  }
  if (doc.base === undefined) return;
  const slot = baseSlotOf(doc.base);
  if (slot?.explainedInRequired === true && doc.explainedIn === undefined) {
    errors.push(
      `${doc.sourceFile}: base "${doc.base}" requires explainedIn — the explanation its rules are extracted from`,
    );
  }
  if (!isDeliverable(doc)) {
    errors.push(
      `${doc.sourceFile}: base "${doc.base}" on a ${doc.status} document — a base slot is filled by a document that is delivered`,
    );
  }
}

// A slot claimed by more documents than it allows: one owner, or a cross-cutting concern's limit.
function lintBaseOwners(docs: readonly CompiledDocument[], errors: string[]): void {
  for (const value of baseFieldValues()) {
    const claims = docs.filter((doc) => doc.base === value);
    const limit = baseSlotOf(value)?.maxDocuments ?? 1;
    if (claims.length <= limit) continue;
    const who = claims.map((doc) => doc.id).join(', ');
    errors.push(
      `base "${value}" is claimed by ${String(claims.length)} documents (${who}); it allows ${String(limit)}`,
    );
  }
}

// The repo-level check: every slot a document fills is claimed by a delivered document, and every
// `_docs` base file exists under the docs root — a warning or an error by the repo's level.
// Explanation-only slots and the `decisions` store are never looked for as documents.
function lintBaseSet(
  docs: readonly CompiledDocument[],
  vocab: DocumentLintVocabulary,
  baseSet: DocumentLintBaseSet,
  errors: string[],
  warnings: string[],
): void {
  const report = baseSet.level === 'required' ? errors : warnings;
  for (const value of baseFieldValues()) {
    if (docs.some((doc) => doc.base === value && isDeliverable(doc))) continue;
    report.push(
      `base set: no document fills "${value}" — give its _rogo document \`base: ${value}\``,
    );
  }
  lintBasicPrinciples(docs, warnings);
  const root = normalizeRepoPath(baseSet.docsRoot);
  for (const slot of BASE_SLOTS) {
    if (slot.docsFile === null) continue;
    const file = root === null || root === '' ? slot.docsFile : `${root}/${slot.docsFile}`;
    if (!vocab.pathExists(file)) {
      report.push(`base set: "${file}" (the ${slot.slot} explanation) does not exist`);
    }
  }
}

// The design-principles document names every basic principle by its title — a warning only: a
// refresh adds the missing ones (rogo-documents step 2).
function lintBasicPrinciples(docs: readonly CompiledDocument[], warnings: string[]): void {
  const principles = docs.find((doc) => doc.base === 'design-principles' && isDeliverable(doc));
  if (principles === undefined) return;
  const missing = BASIC_PRINCIPLE_TITLES.filter((title) => !principles.statement.includes(title));
  if (missing.length === 0) return;
  const named = missing.map((title) => JSON.stringify(title)).join(', ');
  warnings.push(
    `${principles.sourceFile}: the design principles lack ${named} — add them as the SOLID baseline's next items (rogo-documents step 2)`,
  );
}
