// Document-catalog compiler (doc-catalog Phase 1): reads a target repo's
// authored `_rogo/**/*.md` documents into one flat DocumentIndex.
//
// Same discipline as the decision-memory and area-map compilers it sits
// beside: bad YAML, schema violations and duplicate ids become `warnings`,
// never throws — one malformed document must not take an activity down.
// Vocabulary and cross-reference checks (unknown concerns, dead activity
// keys, dangling `replaces`) are the LINT's job, not the compiler's: the
// pipeline must keep running on a catalog the lint would fail.
//
// Compiled per run, never cached at boot: the worktree is the CR's branch,
// and the catalog must reflect the bytes on it.

/* eslint-disable security/detect-non-literal-fs-filename -- paths derive from the worktree root */

import type { Dirent } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';

import type { CompiledDocument, DocumentIndex, DocumentSection } from '@rogo/api-schemas';
import { documentFrontmatterSchema, schemaIssuesOf } from '@rogo/api-schemas';
import {
  errorMessage,
  headings,
  lineWindow,
  splitFrontmatter,
  splitLines,
} from '@rogo/api-schemas/primitives';
import { parse as parseYaml } from 'yaml';
import { shortDigest } from '../../../shared/core/domain/content-digest.js';
import { section } from '../design-decision-driven-governance/compile.js';
import { getGovernanceLog } from '../ports/GovernanceLog.port.js';
import { noteReadFailure, nullOnReadFailure } from '../read-failure.js';

// Only the ROOT `_rogo/` — folder layout beneath it is free (schema hard
// rule 6), except the stores other compilers own.
const DOCUMENTS_ROOT = '_rogo';
// Reserved subtrees: `decisions/` is the ADR store, `change-requests/` holds
// CR deliverables. Neither contains catalog documents.
const RESERVED_DIRS = new Set(['decisions', 'change-requests']);
// Runaway-repo backstop; a real catalog is dozens of documents, not hundreds.
export const MAX_DOCUMENT_FILES = 500;

export async function compileDocumentIndex(worktreePath: string): Promise<DocumentIndex> {
  return compileSources(await findDocumentFiles(worktreePath), (sourceFile) =>
    // An unreadable file is skipped, as it always was; the read failure is logged (16.2).
    readFile(path.join(worktreePath, sourceFile), 'utf8').catch(
      nullOnReadFailure('documents.source.unreadable', { path: sourceFile }),
    ),
  );
}

// Compile from a full branch file listing + a reader — the functional area
// store's source, which reads a repository's default branch out of the bare
// clone (no worktree), the way `compileAreaIndexFromFiles` does for the map.
export async function compileDocumentIndexFromFiles(
  allPaths: readonly string[],
  read: (relPath: string) => Promise<string | null>,
): Promise<DocumentIndex> {
  const sourceFiles = allPaths
    .filter((p) => p.startsWith(`${DOCUMENTS_ROOT}/`) && p.endsWith('.md'))
    .filter((p) => !RESERVED_DIRS.has(p.split('/')[1] ?? ''))
    .toSorted((a, b) => a.localeCompare(b))
    .slice(0, MAX_DOCUMENT_FILES);
  return compileSources(sourceFiles, read);
}

async function compileSources(
  sourceFiles: readonly string[],
  read: (relPath: string) => Promise<string | null>,
): Promise<DocumentIndex> {
  const warnings: string[] = [];
  const documents: CompiledDocument[] = [];
  const seen = new Map<string, string>(); // document id → sourceFile

  for (const sourceFile of sourceFiles) {
    const raw = await read(sourceFile);
    if (raw === null) {
      // Skipped, as always. Why the read failed is the reader's line (a disk read's
      // `documents.source.unreadable`); this says the catalog went without it.
      getGovernanceLog().debug({ path: sourceFile }, 'documents.source.skipped');
      continue;
    }
    const doc = parseDocumentSource(sourceFile, raw, warnings);
    if (doc === null) continue;
    const prior = seen.get(doc.id);
    if (prior !== undefined) {
      // First file wins — the walk is sorted, so the winner is stable.
      warnings.push(
        `${sourceFile}: duplicate document id "${doc.id}" (already declared in ${prior}) — skipped`,
      );
      continue;
    }
    seen.set(doc.id, sourceFile);
    documents.push(doc);
  }

  return { documents, warnings };
}

// ── parse ──────────────────────────────────────────────────────────────────

function parseDocumentSource(
  sourceFile: string,
  raw: string,
  warnings: string[],
): CompiledDocument | null {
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

  const parsed = documentFrontmatterSchema.safeParse(value);
  if (!parsed.success) {
    const issues = schemaIssuesOf(parsed.error, { separator: '; ', cap: 3, root: '' });
    warnings.push(`${sourceFile}: schema invalid — ${issues}`);
    return null;
  }

  // The stored body is LF-joined, whatever line endings the file has.
  const trimmedBody = splitLines(body).join('\n').trim();
  const statement = bindingStatement(parsed.data.kind, trimmedBody);
  return {
    ...parsed.data,
    sourceFile,
    body: trimmedBody,
    bodySections: bodySections(trimmedBody),
    statement,
    digest: documentDigest(parsed.data.id, statement, parsed.data.severity, parsed.data.modality),
  };
}

// The bytes author and reviewer are scored against. First 8 hex chars is
// plenty for change detection; the digest is never rendered into a prompt.
export function documentDigest(
  id: string,
  statement: string,
  severity: string,
  modality: string | undefined,
): string {
  return shortDigest(`${id}|${statement}|${severity}|${modality ?? ''}`, 8);
}

// The binding text per `kind` (schema doc, "kind and the body"). Read by
// heading, not position. Missing sections yield an empty contribution — the
// LINT reports them; the compiler stays quiet.
function bindingStatement(kind: CompiledDocument['kind'], body: string): string {
  switch (kind) {
    case 'rule': {
      return section(body, 'Statement');
    }
    case 'architecture': {
      return joinSections(section(body, 'Summary'), section(body, 'Constraints'));
    }
    case 'standard': {
      return joinSections(section(body, 'Summary'), section(body, 'Conventions'));
    }
    case 'checklist': {
      return section(body, 'Items');
    }
    case 'reference': {
      return '';
    } // never binding
  }
}

function joinSections(...parts: string[]): string {
  return parts.filter((part) => part !== '').join('\n\n');
}

// Every `## `-headed section in authored order (`headings` at level 2: a `##`
// in fenced code is no heading). h2 only — deeper headings (`### Do` /
// `### Don't`) and an `#` belong to their enclosing section's content, which
// runs to the next `##`.
function bodySections(body: string): DocumentSection[] {
  const h2 = headings(body, { levels: [2] });
  return h2.map((heading, at) => ({
    heading: heading.text,
    content: lineWindow(body, heading.line + 1, (h2[at + 1]?.line ?? Number.POSITIVE_INFINITY) - 1)
      .join('\n')
      .trim(),
  }));
}

// ── files ──────────────────────────────────────────────────────────────────

// Every `.md` under the root `_rogo/`, recursively, skipping reserved
// subtrees. Bounded and sorted so compilation is deterministic (and so
// "first file wins" on a duplicate id is stable).
async function findDocumentFiles(root: string): Promise<string[]> {
  const found: string[] = [];
  await walk(path.join(root, DOCUMENTS_ROOT), DOCUMENTS_ROOT, found);
  return found.toSorted((a, b) => a.localeCompare(b)).slice(0, MAX_DOCUMENT_FILES);
}

async function walk(absDir: string, relDir: string, found: string[]): Promise<void> {
  if (found.length >= MAX_DOCUMENT_FILES) return;
  for (const entry of await safeReaddir(absDir)) {
    if (entry.isDirectory()) {
      if (relDir === DOCUMENTS_ROOT && RESERVED_DIRS.has(entry.name)) continue;
      await walk(path.join(absDir, entry.name), `${relDir}/${entry.name}`, found);
    } else if (entry.isFile() && entry.name.endsWith('.md')) {
      found.push(`${relDir}/${entry.name}`);
    }
  }
}

// No `_rogo/` yet is the normal state of a fresh repo, not an error. Any other
// failure is still read as empty, and logged (16.2).
async function safeReaddir(dir: string): Promise<Dirent[]> {
  try {
    return await readdir(dir, { withFileTypes: true });
  } catch (error) {
    noteReadFailure('documents.dir.unreadable', error, { path: dir }, ['ENOENT', 'ENOTDIR']);
    return [];
  }
}
