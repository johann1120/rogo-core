// "Suggested" under the functional area picker
// (_plans/initiatives-and-epics/detailed-design-stage1.md, chunk 3b): the
// functional areas the model reads the draft as touching, the primary first.
// Each is a chip, "+ <name>", with the model's reason on hover; a click takes
// it, and "Take all" takes every one shown when there are several. Taking is
// the same as picking by hand: the areas go to `onTake` without their
// reasons, and nothing marks them as the model's afterwards.
//
// A suggestion the draft already has (`taken`) is not shown, so a taken chip
// disappears; with none left the aid shows nothing. Names come from `names`,
// the caller's lookup over the functional area store, so this component needs
// nothing from the pickers beside it. The answer comes from `useAid` over
// `fetchSuggestedFunctionalAreas`.

import type { SuggestedFunctionalArea, WorkItemFunctionalArea } from '@rogo/api-schemas';
import { ModelAid } from '@/models/components/model-aid/ModelAid';
import type { AidState } from '@/models/components/model-aid/useAid';
import { Button } from '@/shared/components/ui/button';
import { PlusIcon } from '@/shared/components/ui/icons';

function same(a: WorkItemFunctionalArea, b: WorkItemFunctionalArea): boolean {
  return a.repositoryId === b.repositoryId && a.functionalAreaId === b.functionalAreaId;
}

// The area alone: the reason stays with the suggestion.
function areaOf({
  repositoryId,
  functionalAreaId,
}: SuggestedFunctionalArea): WorkItemFunctionalArea {
  return { repositoryId, functionalAreaId };
}

function SuggestedFunctionalAreas({
  state,
  suggestions,
  taken = [],
  names,
  onTake,
  onDismiss,
  className,
}: {
  readonly state: AidState;
  readonly suggestions: readonly SuggestedFunctionalArea[];
  /** The draft's functional areas: a suggestion among them is not shown. */
  readonly taken?: readonly WorkItemFunctionalArea[] | undefined;
  /** A functional area's name, as the picker shows it. */
  readonly names: (repositoryId: string, functionalAreaId: string) => string;
  /** Add these to the draft, in this order (the primary first). One call per click. */
  readonly onTake: (areas: WorkItemFunctionalArea[]) => void;
  readonly onDismiss: () => void;
  readonly className?: string | undefined;
}) {
  const shownSuggestions = suggestions.filter(
    (suggestion) => !taken.some((area) => same(area, suggestion)),
  );
  const shown = state === 'ready' && shownSuggestions.length === 0 ? 'idle' : state;
  return (
    <ModelAid
      state={shown}
      layout="inline"
      title="Suggested"
      dismissLabel="Dismiss the suggested functional areas"
      thinkingLabel="Looking for functional areas"
      onDismiss={onDismiss}
      className={className}
    >
      {shownSuggestions.map((suggestion) => {
        const name = names(suggestion.repositoryId, suggestion.functionalAreaId);
        return (
          <Button
            key={`${suggestion.repositoryId}:${suggestion.functionalAreaId}`}
            type="button"
            variant="outline"
            size="sm"
            title={suggestion.reason}
            aria-label={`Add ${name}`}
            className="h-6 gap-1 rounded-sm border-dashed border-info/45 bg-info/5 px-2 text-xs hover:bg-info/15"
            onClick={() => {
              onTake([areaOf(suggestion)]);
            }}
          >
            <PlusIcon className="size-2.75" />
            {name}
          </Button>
        );
      })}
      {shownSuggestions.length > 1 ? (
        <Button
          type="button"
          variant="link"
          className="h-auto p-0 text-xs"
          onClick={() => {
            onTake(shownSuggestions.map((suggestion) => areaOf(suggestion)));
          }}
        >
          Take all
        </Button>
      ) : null}
    </ModelAid>
  );
}

export { SuggestedFunctionalAreas };
