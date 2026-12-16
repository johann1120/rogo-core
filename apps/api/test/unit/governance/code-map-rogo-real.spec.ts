// Rogo's own code map, compiled from the live `_rogo/` tree of this repository
// (_plans/functional-areas/functional-area-hierarchy.md, Phase 3 verification: "a unit spec in
// `pnpm check` compiles Rogo's real `_rogo/` tree and asserts its invariants").
//
// It reads the real tree, so a policy, central-list or document edit that breaks the map fails here,
// in `pnpm check`, instead of at the first change request a stack classifies against it.

import path from 'node:path';
import { fileURLToPath } from 'node:url';

import type { CompiledAreaIndex } from '@rogo/api-schemas';
import { beforeAll, describe, expect, it } from 'vitest';
import { lintRepoDocuments } from '../../../scripts/documents-lint-repo.js';
import { PROMPT_SECTION_BUDGET_BYTES } from '../../../src/change-requests/infrastructure/agents/execution/output-parsers.js';
import {
  compileAreaIndex,
  listRepoFiles,
} from '../../../src/governance/core/code-map-driven-governance/area-map.js';
import { areaListLines } from '../../../src/governance/core/code-map-driven-governance/brief.js';
import { definitionsOf } from '../../../src/governance/core/code-map-driven-governance/hierarchy.js';
import { codeMapFindings } from '../../../src/governance/core/code-map-driven-governance/lint.js';
import { compileDecisionIndex } from '../../../src/governance/core/design-decision-driven-governance/compile.js';
import { compileDocumentIndex } from '../../../src/governance/core/document-driven-governance/compile.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../..');

let index: CompiledAreaIndex;
let allPaths: string[];
let currentIds: Set<string>;
let formerIds: Set<string>;

beforeAll(async () => {
  [index, allPaths] = await Promise.all([compileAreaIndex(REPO_ROOT), listRepoFiles(REPO_ROOT)]);
  const definitions = definitionsOf(index);
  currentIds = new Set(definitions.map((definition) => definition.id));
  formerIds = new Set(definitions.flatMap((definition) => definition.formerly));
});

describe("Rogo's real code map", () => {
  it('is on the central list, with no compile or hierarchy error', () => {
    expect(index.format).toBe('central');
    expect(index.errors).toEqual([]);
    expect(index.hierarchyErrors).toEqual([]);
  });

  it("gives every functional area's parent a definition of its own", () => {
    const orphans = definitionsOf(index)
      .filter((definition) => definition.parent !== null && !currentIds.has(definition.parent))
      .map((definition) => `${definition.id} → ${String(definition.parent)}`);
    expect(orphans).toEqual([]);
  });

  it('claims every file under a source root, and every hub exists (the lint has no error)', () => {
    // Read cost is advisory and not measured here: it reads every file, and never fails.
    const findings = codeMapFindings(index, allPaths, []);
    expect(findings.errors).toEqual([]);
    expect(findings.warnings).toEqual([]);
  });

  it("binds every control document's functionalAreas to current ids, never a former one", async () => {
    const documents = await compileDocumentIndex(REPO_ROOT);
    expect(documents.documents.length).toBeGreaterThan(0);
    const stale = documents.documents.flatMap((document) =>
      document.functionalAreas
        .filter((id) => !currentIds.has(id))
        .map((id) => `${document.sourceFile}: ${id}${formerIds.has(id) ? ' (former id)' : ''}`),
    );
    expect(stale).toEqual([]);
  });

  it("names only ids the map knows in a decision's areas (a former id still resolves)", async () => {
    // A decision is a record of its change request: its areas are not rewritten when an id is
    // renamed later, and the decision query resolves former ids (decisionQueryAreas). An id the
    // map has never known is the only failure.
    const decisions = await compileDecisionIndex(REPO_ROOT);
    const unknown = decisions.decisions.flatMap((decision) =>
      decision.areas
        .filter((id) => !currentIds.has(id) && !formerIds.has(id))
        .map((id) => `${decision.sourceFile}: ${id}`),
    );
    expect(unknown).toEqual([]);
  });

  it("keeps the cr-intake analyst's functional-area list inside the prompt-section budget", () => {
    const bytes = Buffer.byteLength(areaListLines(index).join('\n'), 'utf8');
    expect(bytes).toBeLessThan(PROMPT_SECTION_BUDGET_BYTES);
  });

  // `documents:lint` is not a gate stage; this is what keeps Rogo's catalog — the base set at the
  // level `_rogo/rogo.yaml` sets (architecture-base-documents 1.4) — from decaying.
  it('lints its control documents with no error, at the base-set level rogo.yaml sets', async () => {
    const { result } = await lintRepoDocuments(REPO_ROOT);
    expect(result.errors).toEqual([]);
  });
});
