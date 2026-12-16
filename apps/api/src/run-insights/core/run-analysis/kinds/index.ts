// The analysis kinds, one registration line each (_plans/cr-retro/run-analysis-service.md, 6.4).

import type { AnalysisContextTools } from './context-tools.js';
import { AnalysisKindRegistry } from './kind.js';
import { runQuestionKind } from './run-question.js';

// `contextTools`: the sets the kinds registered after it may mount (the composition root's).
export function defaultAnalysisKinds(contextTools?: AnalysisContextTools): AnalysisKindRegistry {
  return new AnalysisKindRegistry(contextTools).register(runQuestionKind);
}
