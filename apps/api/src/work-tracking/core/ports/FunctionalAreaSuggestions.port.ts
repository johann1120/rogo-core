import type { AidDraft, SuggestedFunctionalArea } from '@rogo/api-schemas';
import type { Viewer } from '../../../shared/core/domain/access-scope.js';

export type FunctionalAreaSuggestions = (
  draft: AidDraft,
  viewer: Viewer,
) => Promise<SuggestedFunctionalArea[]>;
