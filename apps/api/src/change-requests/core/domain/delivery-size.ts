// A design's size (design-levels-adoption 10.1): how many pages its rendered documents run to and
// how many claims it makes, measured when it is delivered and kept on its output, so the run
// record holds it (the Run Recorder captures the `activity_records` row in full) and the run
// audit's `designs.size@1` lands it in `run_insights.numbers`.
//
// A guide, never a gate (principle 2): the prompts say about 2 pages and ~10 claims for the
// solution design, about 3 pages and ~25 claims for the detailed design; nothing refuses a submit
// for its size, and a reviewer may call a bloated design out as a judgement.
//
// A page is `CHARACTERS_PER_PAGE` characters of the rendered markdown — the `## ` section sequence
// of each design document the delivery keeps under `renderedDocuments` (the title block left out,
// as the review surface keeps it), counted as JavaScript string length — rounded to one decimal.
// Deterministic: the same payload always measures the same.
//
// Pure. No ports, no clock. Read off a record through the delivery reader (`@rogo/api-schemas`):
// `delivered['size']` in the delivery layout, the top-level `size` in the legacy one.

import { readDoerDelivery, SOLUTION_DESIGN_DELIVERY } from '@rogo/api-schemas';

/** The output key a delivery's size is kept under. */
export const DELIVERY_SIZE_KEY = 'size';

/** Characters of rendered markdown to a page. */
export const CHARACTERS_PER_PAGE = 3000;

export interface DeliverySize {
  readonly pages: number;
  readonly characters: number;
  readonly claims: number;
}

/** The size of a delivery from its rendered documents and its claims. */
export function deliverySizeOf(input: {
  renderedDocuments: Readonly<Record<string, string>>;
  claims: readonly unknown[] | undefined;
}): DeliverySize {
  const characters = Object.values(input.renderedDocuments).reduce(
    (sum, text) => sum + text.length,
    0,
  );
  return {
    pages: Math.round((characters / CHARACTERS_PER_PAGE) * 10) / 10,
    characters,
    claims: input.claims?.length ?? 0,
  };
}

/** The size an output carries; null for one with none (a delivery from before 10.1). */
export function deliverySizeIn(output: unknown): DeliverySize | null {
  if (output === null || typeof output !== 'object') return null;
  // A designer's delivered field: read by the record's own declaration, else — a record whose
  // contract declares none, or that names no contract, as a prior output holds it — by the
  // designer pair's.
  const raw: unknown =
    readDoerDelivery(output).delivered['size'] ??
    readDoerDelivery(output, { extension: SOLUTION_DESIGN_DELIVERY, side: 'doer' }).delivered.size;
  if (raw === null || typeof raw !== 'object') return null;
  const pages: unknown = Reflect.get(raw, 'pages');
  const characters: unknown = Reflect.get(raw, 'characters');
  const claims: unknown = Reflect.get(raw, 'claims');
  return isCount(pages) && isCount(characters) && isCount(claims)
    ? { pages, characters, claims }
    : null;
}

function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}
