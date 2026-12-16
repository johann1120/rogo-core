// The shared shapes every evidence strategy reads and produces. Split out of
// `index.ts` (the registry) so a strategy module importing its types doesn't
// import the registry back — that was a circular import (`files.ts` →
// `index.ts` → `files.ts`) dependency-cruiser correctly refuses.

import type { ReleasePlanPhase } from '@rogo/api-schemas';

import type { ItemGroup } from '../types';

export interface DeveloperFileChange {
  readonly filePath: string;
  readonly operation: string;
  readonly isTest: boolean;
}

export interface ScopeVerdictFile {
  readonly path: string;
  readonly status: 'in-scope' | 'out-of-scope';
  readonly area: string;
}

export interface EvidenceContext {
  readonly phaseCompleted: boolean;
  readonly developerFileChanges: readonly DeveloperFileChange[];
  readonly scopeVerdictFiles: readonly ScopeVerdictFile[];
  // Requirement id → title, from the intake's latest payload — so a
  // requirement row can say what R3 IS, not just that it exists. The title,
  // not the statement: the row is one line, and the statement is a list.
  readonly requirementTitles: ReadonlyMap<string, string>;
}

export type BuildItemGroup = (phasePlan: ReleasePlanPhase, ctx: EvidenceContext) => ItemGroup;
