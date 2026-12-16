// The one kinds factory (_plans/cr-retro/run-retrospective-service.md, 2.4): every analysis kind a
// model answers — `run_question@1`, each retrospective type's and `improvement_suggestions@1` —
// built in one place, so the api's RunAnalysisService and the worker's ModelAnalyst hold the same
// kinds. Registered in the api alone, `ask` would accept a kind the worker then refuses with "no
// analysis kind". The context tool sets a kind mounts are registered here too, before the kinds
// that name them (_plans/tech-debt-from-retros/top-improvements-tool.md, 5.4); their tools read
// the process's registered `ImprovementReads` when a run builds them.

import { improvementContextTools } from '../core/improvement-suggestions/context-tools.js';
import {
  IMPROVEMENT_CONTEXT_TOOLS,
  improvementSuggestionsKind,
} from '../core/improvement-suggestions/kind.js';
import { AnalysisContextTools } from '../core/run-analysis/kinds/context-tools.js';
import { defaultAnalysisKinds } from '../core/run-analysis/kinds/index.js';
import type { AnalysisKindRegistry } from '../core/run-analysis/kinds/kind.js';
import { defaultRetrospectiveTypes } from '../core/run-retrospectives/types/index.js';

export function analysisContextTools(): AnalysisContextTools {
  return new AnalysisContextTools().register(IMPROVEMENT_CONTEXT_TOOLS, improvementContextTools());
}

export function analysisKinds(): AnalysisKindRegistry {
  const kinds = defaultAnalysisKinds(analysisContextTools());
  for (const type of defaultRetrospectiveTypes().all()) kinds.register(type.kind);
  return kinds.register(improvementSuggestionsKind());
}
