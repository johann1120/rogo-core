// What a started change request runs on — the two definitions (CR + phase)
// frozen at `/start`, with a content hash. Written to the CR row in the same
// step that starts the workflow; read back by the snapshot read model and by
// redo, which refuses when the hash the workflow carries differs from the
// row's (architecture-review Phase 6). The definitions themselves are code
// (`core/pipeline/step-tables.ts`); the snapshot is what makes an in-flight
// CR immune to a later code change.

import { sha256 } from '../../../shared/core/domain/content-digest.js';
import type { WorkflowDefinitionRow } from './workflow.js';

export interface DefinitionSnapshot {
  cr: WorkflowDefinitionRow;
  phase: WorkflowDefinitionRow;
}

export interface RecordedDefinition extends DefinitionSnapshot {
  hash: string;
}

// JSON with keys sorted at every level, so the same definition hashes the
// same whichever object was built first.
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map((v) => canonical(v)).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .toSorted(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`);
    return `{${entries.join(',')}}`;
  }
  return JSON.stringify(value);
}

export function hashDefinitions(snapshot: DefinitionSnapshot): string {
  return sha256(canonical(snapshot));
}
