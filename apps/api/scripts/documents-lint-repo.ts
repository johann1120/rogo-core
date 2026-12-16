// One repo's documents, compiled and linted the way `pnpm documents:lint` does — its concern
// vocabulary and base-set settings from `_rogo/rogo.yaml`, its functional areas (former ids
// included) from its code map, path existence on disk — and the report the CLI prints. The CLI
// (`documents-lint.ts`) and the specs that hold Rogo's own catalog to the lint call this, so
// they cannot disagree on what the lint says.

/* eslint-disable security/detect-non-literal-fs-filename -- paths derive from the linted repo root */

import { existsSync } from 'node:fs';
import path from 'node:path';

import type { DocumentIndex } from '@rogo/api-schemas';

import { expandActivityKey } from '../src/change-requests/core/activities/activity-types.js';
import { renderedSectionsOf } from '../src/change-requests/core/deliverables/rendered-sections.js';
import { compileAreaIndex } from '../src/governance/core/code-map-driven-governance/area-map.js';
import { definitionsOf } from '../src/governance/core/code-map-driven-governance/hierarchy.js';
import { compileDocumentIndex } from '../src/governance/core/document-driven-governance/compile.js';
import type { DocumentLintResult } from '../src/governance/core/document-driven-governance/lint.js';
import { lintDocuments } from '../src/governance/core/document-driven-governance/lint.js';
import { loadConcernVocabulary } from '../src/governance/core/document-driven-governance/vocabulary.js';
import { askPurposeNames } from '../src/models/core/ask/purposes.js';

export interface LintedRepo {
  index: DocumentIndex;
  result: DocumentLintResult;
  // The lint's warnings with the config reader's (a broken `rogo.yaml`) ahead of them.
  warnings: string[];
}

export async function lintRepoDocuments(target: string): Promise<LintedRepo> {
  const index = await compileDocumentIndex(target);
  const vocab = await loadConcernVocabulary(target);
  // The functional-area vocabulary: every defined id, and each former id with the current ids
  // it resolves to (functional-area-hierarchy 2.4).
  const definitions = definitionsOf(await compileAreaIndex(target));
  const areaIds = new Set(definitions.map((definition) => definition.id));
  const formerAreaIds = new Map<string, string[]>();
  for (const definition of definitions) {
    for (const former of definition.formerly) {
      formerAreaIds.set(former, [...(formerAreaIds.get(former) ?? []), definition.id]);
    }
  }
  const result = lintDocuments(
    index,
    {
      concerns: vocab.concerns,
      functionalAreas: areaIds,
      formerFunctionalAreas: formerAreaIds,
      // An Ask purpose (`similar_work`) is addressed the way an activity type is.
      expandActivityKey: (key) =>
        expandActivityKey(key) ?? (askPurposeNames().includes(key) ? [key] : null),
      pathExists: (relPath) => existsSync(path.join(target, relPath)),
      renderedSectionsOf,
    },
    { level: vocab.documents.baseSet, docsRoot: vocab.documents.docsRoot },
  );
  return { index, result, warnings: [...vocab.warnings, ...result.warnings] };
}

export interface LintReport {
  exitCode: 0 | 1;
  // Lines for stdout and stderr, in order.
  out: string[];
  err: string[];
}

/** What the CLI prints for a linted repo, and its exit code: 1 on errors only. */
export function lintReport(target: string, linted: LintedRepo): LintReport {
  const { index, result, warnings } = linted;
  const out: string[] = [];
  const err: string[] = [];
  // The base-set check runs first: an empty catalog that requires the set still fails.
  if (index.documents.length === 0 && index.warnings.length === 0 && result.errors.length === 0) {
    out.push(`No _rogo documents found under ${target} — nothing to lint.`);
    for (const warning of warnings) err.push(`  ! ${warning}`);
    return { exitCode: 0, out, err };
  }

  out.push(`Documents (${String(index.documents.length)}):`);
  for (const doc of index.documents) {
    out.push(
      `  ${doc.id} — ${doc.title}  [${doc.kind}/${doc.severity}/${doc.delivery}]  (${doc.sourceFile})`,
    );
  }
  if (result.advisories.length > 0) {
    out.push(`\nAdvisories (${String(result.advisories.length)}) — never failing:`);
    for (const advisory of result.advisories) out.push(`  · ${advisory}`);
  }
  if (warnings.length > 0) {
    err.push(`\nWarnings (${String(warnings.length)}):`);
    for (const warning of warnings) err.push(`  ! ${warning}`);
  }
  if (result.errors.length > 0) {
    err.push(`\nErrors (${String(result.errors.length)}):`);
    for (const error of result.errors) err.push(`  ✗ ${error}`);
    err.push(
      `\n${String(result.errors.length)} error(s), ${String(warnings.length)} warning(s), ${String(result.advisories.length)} advisory(ies).`,
    );
    return { exitCode: 1, out, err };
  }
  out.push('\nCatalog is clean.');
  return { exitCode: 0, out, err };
}
