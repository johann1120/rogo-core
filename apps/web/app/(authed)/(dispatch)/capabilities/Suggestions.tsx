'use client';

// Suggested, above the list (_plans/initiatives-and-epics/detailed-design-stage4.md, 10): each
// functional area id present in two or more of the customer's repositories and in no capability
// yet, with its name in each repository, one click to make it a capability. Nothing is made
// until that click.

import type { CapabilitySuggestion } from '@rogo/api-schemas';

import { Button } from '@/shared/components/ui/button';

export interface SuggestionsProps {
  readonly suggestions: readonly CapabilitySuggestion[];
  /** The id of the suggestion being made, if any: its button waits. */
  readonly making: string | null;
  /** Each member's name in its own repository, by `repositoryId:functionalAreaId`. */
  readonly names: ReadonlyMap<string, string>;
  readonly onMake: (suggestion: CapabilitySuggestion) => void;
}

export function Suggestions({ suggestions, making, names, onMake }: SuggestionsProps) {
  if (suggestions.length === 0) return null;
  return (
    <section
      aria-labelledby="capability-suggestions"
      data-slot="capability-suggestions"
      className="flex flex-col gap-2 rounded-lg border border-dashed border-muted-foreground/40 bg-muted/20 px-3.5 py-3"
    >
      <h2
        id="capability-suggestions"
        className="flex flex-wrap items-baseline gap-x-2 text-sm font-semibold"
      >
        Suggested
        <span className="text-xs font-normal text-muted-foreground">
          the same functional area id in more than one repository, in no capability yet
        </span>
      </h2>
      <ul className="flex flex-col">
        {suggestions.map((suggestion) => (
          <li
            key={suggestion.functionalAreaId}
            data-slot="capability-suggestion"
            className="flex flex-wrap items-center gap-2.5 border-t border-border/70 py-1.5 text-[13px] first:border-t-0"
          >
            <b className="font-medium">{suggestion.name}</b>
            <code className="font-mono text-xs text-muted-foreground">
              {suggestion.functionalAreaId}
            </code>
            <span className="inline-flex flex-wrap items-center gap-1.5">
              {suggestion.members.map((member) => (
                <span
                  key={member.repositoryId}
                  className="inline-flex h-5.5 items-center gap-1 whitespace-nowrap rounded-sm bg-muted px-1.5 text-xs font-medium"
                >
                  {names.get(`${member.repositoryId}:${member.functionalAreaId}`) ??
                    suggestion.name}
                  <span className="font-normal text-muted-foreground">{member.repositoryName}</span>
                </span>
              ))}
            </span>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={making !== null}
              className="ml-auto h-7 px-2.5"
              onClick={() => {
                onMake(suggestion);
              }}
            >
              Make it a capability
              <span className="sr-only">{`: ${suggestion.name}`}</span>
            </Button>
          </li>
        ))}
      </ul>
    </section>
  );
}
