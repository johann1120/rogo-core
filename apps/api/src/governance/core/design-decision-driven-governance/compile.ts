// Decision-memory compiler (design-stage req §24): reads `_rogo/decisions/*.md`
// ADR files back into one flat DecisionIndex. The files come from the CR
// store's decisions as a branch sees them at its base (one-cr-store 9.6,
// `compileDecisionSources`, what `WorktreeDecisionMemory` compiles), or off a
// checked-out tree (`compileDecisionIndex`, the one-time import and the specs).
//
// The store is authored one-file-per-decision so it merges cleanly across
// concurrent CR branches, but every consumer (retrieval, the
// forced-supersede gate, the tool handlers) wants the whole set at once —
// so the fold happens HERE, at compile time, not at read time.
//
// Same discipline as the area-map compiler it mirrors: bad YAML, schema
// violations, duplicate ids and dangling `supersedes` targets become
// `warnings`, never throws. One malformed decision file must not take a
// design activity down.

/* eslint-disable security/detect-non-literal-fs-filename -- paths derive from the worktree root */

import type { Dirent } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';

import type { DecisionIndex, DecisionRecord } from '@rogo/api-schemas';
import { decisionFrontmatterSchema, schemaIssuesOf } from '@rogo/api-schemas';
import {
  errorMessage,
  headings,
  lineWindow,
  sectionSlug,
  splitFrontmatter,
} from '@rogo/api-schemas/primitives';
import { parse as parseYaml } from 'yaml';

import { noteReadFailure, nullOnReadFailure } from '../read-failure.js';

// Only the ROOT `_rogo/decisions/` — decisions are cross-cutting by nature,
// and the area-map walk never descends into `_rogo`, so the two stores never
// see each other's files.
const DECISIONS_DIR = '_rogo/decisions';
// Runaway-repo backstop; a real store is dozens of decisions, not thousands.
const MAX_DECISION_FILES = 1000;

// One decision file: its repository path and its text.
export interface DecisionSource {
  readonly sourceFile: string;
  readonly raw: string;
}

export async function compileDecisionIndex(worktreePath: string): Promise<DecisionIndex> {
  const sources: DecisionSource[] = [];
  for (const sourceFile of await findDecisionFiles(worktreePath)) {
    // An unreadable file is skipped, as it always was; the read failure is logged (16.2).
    const raw = await readFile(path.join(worktreePath, sourceFile), 'utf8').catch(
      nullOnReadFailure('decisions.source.unreadable', { path: sourceFile }),
    );
    if (raw !== null) sources.push({ sourceFile, raw });
  }
  return compileDecisionSources(sources);
}

// The files compiled, in the order given (sort them for a stable "first file wins").
export function compileDecisionSources(sources: readonly DecisionSource[]): DecisionIndex {
  const warnings: string[] = [];
  const decisions: DecisionRecord[] = [];
  const seen = new Map<string, string>(); // decision id → sourceFile

  for (const { sourceFile, raw } of sources) {
    const record = parseDecisionSource(sourceFile, raw, warnings);
    if (record === null) continue;
    const prior = seen.get(record.id);
    if (prior !== undefined) {
      warnings.push(
        `${sourceFile}: duplicate decision id "${record.id}" (already declared in ${prior}) — skipped`,
      );
      continue;
    }
    seen.set(record.id, sourceFile);
    decisions.push(record);
  }

  warnings.push(...danglingSupersedesWarnings(decisions, seen));
  return { decisions, warnings };
}

// ── parse ──────────────────────────────────────────────────────────────────

function parseDecisionSource(
  sourceFile: string,
  raw: string,
  warnings: string[],
): DecisionRecord | null {
  const { frontmatter, body } = splitFrontmatter(raw);
  if (frontmatter === null) {
    warnings.push(`${sourceFile}: no \`---\` YAML frontmatter — skipped`);
    return null;
  }

  let value: unknown;
  try {
    value = parseYaml(frontmatter);
  } catch (error) {
    warnings.push(`${sourceFile}: invalid YAML — ${errorMessage(error)}`);
    return null;
  }

  const parsed = decisionFrontmatterSchema.safeParse(value);
  if (!parsed.success) {
    const issues = schemaIssuesOf(parsed.error, { separator: '; ', cap: 3, root: '' });
    warnings.push(`${sourceFile}: schema invalid — ${issues}`);
    return null;
  }

  return {
    ...parsed.data,
    context: section(body, 'Context'),
    decision: section(body, 'Decision'),
    consequences: section(body, 'Consequences'),
    sourceFile,
  };
}

// The ADR body is three `## `-headed sections. Read by heading rather than by
// position so a writer may reorder them or add sections of its own: the first
// heading of ANY level whose `sectionSlug` is the wanted one's (`headings`, so
// a `#` line in fenced code is no heading), its text running to the next
// heading of any level — a `###` under it ends it too — trimmed; '' when
// absent. Exported for the document-catalog compiler, which reads the same
// authored-markdown shape (doc-catalog Phase 1).
export function section(body: string, heading: string): string {
  const wanted = sectionSlug(heading);
  if (wanted === '') return '';
  const all = headings(body);
  const at = all.findIndex((candidate) => sectionSlug(candidate.text) === wanted);
  const found = all.at(at);
  if (at === -1 || found === undefined) return '';
  const end = all.at(at + 1)?.line ?? Number.POSITIVE_INFINITY;
  return lineWindow(body, found.line + 1, end - 1)
    .join('\n')
    .trim();
}

// ── files ──────────────────────────────────────────────────────────────────

// Every `_rogo/decisions/*.md`, bounded and sorted so compilation is
// deterministic (and so "first file wins" on a duplicate id is stable).
async function findDecisionFiles(root: string): Promise<string[]> {
  const entries = await safeReaddir(path.join(root, DECISIONS_DIR));
  return entries
    .filter((entry) => entry.isFile() && entry.name.endsWith('.md'))
    .map((entry) => `${DECISIONS_DIR}/${entry.name}`)
    .toSorted((a, b) => a.localeCompare(b))
    .slice(0, MAX_DECISION_FILES);
}

// No decision store yet is the normal state of a fresh repo, not an error. Any
// other failure is still read as empty, and logged (16.2).
async function safeReaddir(dir: string): Promise<Dirent[]> {
  try {
    return await readdir(dir, { withFileTypes: true });
  } catch (error) {
    noteReadFailure('decisions.dir.unreadable', error, { path: dir }, ['ENOENT', 'ENOTDIR']);
    return [];
  }
}

// A `supersedes` naming a decision nobody made means the supersede chain lies
// about history — the cheap staleness check that catches a hand-edited file
// or a decision deleted out from under its successor.
function danglingSupersedesWarnings(
  decisions: DecisionRecord[],
  seen: Map<string, string>,
): string[] {
  const warnings: string[] = [];
  for (const decision of decisions) {
    for (const target of decision.supersedes) {
      if (!seen.has(target)) {
        warnings.push(
          `${decision.sourceFile}: supersedes "${target}", which is not a decision in the store`,
        );
      }
    }
  }
  return warnings;
}
