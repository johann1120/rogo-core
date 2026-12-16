// The area-placement service (plan-review-on-the-shared-doer-reviewer-base 2.7, inventory §7.2):
// on a repository with a code map, every line of a delivery names the functional areas it lands
// in, and each one is the map's, `unmapped`, or one the delivery creates. One rule, held by the
// architect's `architect.area-placement` (its components) and the detailed design's
// `detailed-design.area-placement` (its files and artifacts) alike; each level supplies its lines,
// the areas it creates and its own finding codes, and keeps only what is its own (the architect's
// code-map proposal and list rules).
//
// Pure.

import { UNMAPPED_AREA } from '@rogo/api-schemas';

/** One line of a delivery as it is placed: its label, and the functional areas it names. */
export interface PlacedLine {
  readonly label: string;
  // Absent: the line names none.
  readonly areas: readonly string[] | undefined;
}

export interface AreaPlacementInput {
  readonly lines: readonly PlacedLine[];
  // Every id the map declares (`knownAreaIds`); undefined: the repository has no map, and nothing
  // is placed.
  readonly known: readonly string[] | undefined;
  // The functional areas the delivery creates (`designAreaChanges(…).created`, or its upstream's).
  readonly created: readonly string[];
}

/** The level's own finding for each way a placement fails. */
export interface AreaPlacementFindings<TFinding> {
  // The labels of the lines that name no area.
  missing(labels: string[]): TFinding;
  // `<label> → <id>, <id>` per line naming an area it may not, and every id a line may name.
  unknown(entries: string[], accepted: string[]): TFinding;
}

/**
 * What placing a delivery's lines finds: the first rule that fails — a line naming no area, else
 * a line naming one that is neither the map's, `unmapped`, nor created here — as the level's
 * finding; null when every line is placed, or when the repository has no map.
 */
export function areaPlacementFinding<TFinding>(
  input: AreaPlacementInput,
  findings: AreaPlacementFindings<TFinding>,
): TFinding | null {
  if (input.known === undefined) return null;
  const missing = input.lines.filter((line) => line.areas === undefined).map((line) => line.label);
  if (missing.length > 0) return findings.missing(missing);

  const accepted = new Set([...input.known, UNMAPPED_AREA, ...input.created]);
  const unknown = input.lines.flatMap((line) => {
    const bad = (line.areas ?? []).filter((id) => !accepted.has(id));
    return bad.length === 0 ? [] : [`${line.label} → ${bad.join(', ')}`];
  });
  return unknown.length === 0 ? null : findings.unknown(unknown, [...accepted]);
}
