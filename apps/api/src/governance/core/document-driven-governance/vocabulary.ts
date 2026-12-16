// The closed `concerns` vocabulary (doc-catalog Phase 1). Platform baseline
// here; a target repo adds its own tokens in `_rogo/rogo.yaml`
// (`{ schemaVersion: 1, concerns: [...] }`). Unknown token = lint error —
// closed vocabularies are what make subject routing and coverage questions
// answerable.

/* eslint-disable security/detect-non-literal-fs-filename -- path derives from the worktree root */

import { readFile } from 'node:fs/promises';
import path from 'node:path';

import type { DocumentsConfig } from '@rogo/api-schemas';
import { DEFAULT_DOCUMENTS_CONFIG, rogoConfigSchema, schemaIssuesOf } from '@rogo/api-schemas';
import { errorMessage } from '@rogo/api-schemas/primitives';
import { parse as parseYaml } from 'yaml';

import { nullOnReadFailure } from '../read-failure.js';

// The platform baseline (`_docs/features/document-driven-governance.md`, Vocabularies).
export const PLATFORM_CONCERNS: readonly string[] = [
  'architecture',
  'boundaries',
  'api-contract',
  'data-model',
  'persistence',
  'integration',
  'concurrency',
  'state',
  'security',
  'authn-authz',
  'secrets',
  'privacy',
  'compliance',
  'performance',
  'reliability',
  'error-handling',
  'observability',
  'logging',
  'resilience',
  'testing',
  'style',
  'naming',
  'conventions',
  'dependencies',
  'documentation',
  'accessibility',
  'i18n',
  'ui',
  'communication',
  'process',
];

const ROGO_CONFIG_FILE = '_rogo/rogo.yaml';

export interface ConcernVocabulary {
  concerns: ReadonlySet<string>;
  // The base-set settings (`documents:`): its docs root and its level. The defaults when the file
  // is missing, broken or silent on them.
  documents: DocumentsConfig;
  warnings: string[];
}

// Baseline + the repo's additions, and its base-set settings: the one reader of `rogo.yaml`. A
// missing `rogo.yaml` is the normal state; a broken one is a warning and the baseline and the
// default settings stand — the compiler's never-throw discipline.
export async function loadConcernVocabulary(worktreePath: string): Promise<ConcernVocabulary> {
  const concerns = new Set(PLATFORM_CONCERNS);
  const warnings: string[] = [];

  // Unreadable is still the baseline; the read failure is logged (16.2).
  const raw = await readFile(path.join(worktreePath, ROGO_CONFIG_FILE), 'utf8').catch(
    nullOnReadFailure('documents.vocabulary.unreadable', { path: ROGO_CONFIG_FILE }),
  );
  const documents = DEFAULT_DOCUMENTS_CONFIG;
  if (raw === null) return { concerns, documents, warnings };

  let value: unknown;
  try {
    value = parseYaml(raw);
  } catch (error) {
    warnings.push(`${ROGO_CONFIG_FILE}: invalid YAML — ${errorMessage(error)}`);
    return { concerns, documents, warnings };
  }

  const parsed = rogoConfigSchema.safeParse(value);
  if (!parsed.success) {
    const issues = schemaIssuesOf(parsed.error, { separator: '; ', cap: 3, root: '' });
    warnings.push(`${ROGO_CONFIG_FILE}: schema invalid — ${issues}`);
    return { concerns, documents, warnings };
  }

  for (const concern of parsed.data.concerns) concerns.add(concern);
  return { concerns, documents: parsed.data.documents, warnings };
}
