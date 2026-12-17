import type { AidDraft, SuggestedFunctionalArea } from '@rogo/api-schemas';

export type FunctionalAreaSuggestions = (draft: AidDraft) => Promise<SuggestedFunctionalArea[]>;
