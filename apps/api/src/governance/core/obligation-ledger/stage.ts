// Stage tags (design-levels-adoption 3.4) — which design level's list an item is on. A numbered
// item of a delivered document is extracted for every step that gets the document; a stage tag
// right after its marker (`3. [code] **…**`, beside a level tag or `[in-code]`) keeps it off the
// lists of the other stages, so one document gives each level its own list:
//
//   architect  the solution architect (and its design reviews, which attest its list)
//   design     the detailed design and the release planner
//   code       the developer and its code review
//
// Untagged, an item is on every stage's list (the behaviour before the tags). A step with no stage
// (an analyst, a final review) is given every item, tagged or not.
//
// The step's stage comes from its level declaration (`change-requests/core/levels/levels.ts`,
// `stageOfActivity`), stamped on each document it is delivered when its slice is selected
// (`profileForActivity`) — the ledger reads only that stamp, never an activity type.

import { OBLIGATION_STAGES } from '@rogo/api-schemas';

export type ObligationStage = (typeof OBLIGATION_STAGES)[number];

export function isObligationStage(value: string): value is ObligationStage {
  return (OBLIGATION_STAGES as readonly string[]).includes(value);
}

/** An item's stage tag — the first of its tags that names a stage; null when none does. */
export function stageTagOf(tags: readonly string[]): ObligationStage | null {
  return tags.find((tag) => isObligationStage(tag)) ?? null;
}

/**
 * Whether an item with these tags is on the list of a step at `stage`: untagged, or tagged with
 * that stage. A step with no stage (`undefined`) keeps every item.
 */
export function onStage(tags: readonly string[], stage: ObligationStage | undefined): boolean {
  if (stage === undefined) return true;
  const tagged = tags.filter((tag) => isObligationStage(tag));
  return tagged.length === 0 || tagged.includes(stage);
}

/** Whether a list with these item stages (`listedItemStages`) carries an item tagged `stage`. */
export function carriesStage(
  itemStages: readonly (ObligationStage | null)[],
  stage: ObligationStage | undefined,
): boolean {
  return stage !== undefined && itemStages.includes(stage);
}
