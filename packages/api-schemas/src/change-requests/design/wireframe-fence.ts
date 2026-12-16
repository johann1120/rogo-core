// A wireframe inside markdown text: a ```wireframe fence whose body is one wireframe view as JSON
// (`wireframeViewSchema`, the high-level design's own). The web draws it as the design page does;
// anything that writes one — the form assistant — is held to the same schema, so a fence that
// reaches a text always draws. `kind` may be left out of the body.

import { splitLines } from '../../primitives/lines.js';
import { closesFence, type Fence, fenceOpening } from '../../primitives/markdown.js';
import { schemaIssuesOf } from '../../shared/schema-issues.js';
import { type WireframeView, wireframeViewSchema } from './high-level-design.js';

export const WIREFRAME_FENCE = 'wireframe';

export type WireframeFenceResult =
  | { readonly ok: true; readonly view: WireframeView }
  | { readonly ok: false; readonly error: string };

// One fence's body, read as a wireframe view.
export function parseWireframeFence(body: string): WireframeFenceResult {
  let json: unknown;
  try {
    json = JSON.parse(body);
  } catch {
    return { ok: false, error: 'its body is not JSON' };
  }
  if (typeof json !== 'object' || json === null || Array.isArray(json)) {
    return { ok: false, error: 'its body is not a JSON object' };
  }
  const parsed = wireframeViewSchema.safeParse({ kind: WIREFRAME_FENCE, ...json });
  if (parsed.success) return { ok: true, view: parsed.data };
  return { ok: false, error: schemaIssuesOf(parsed.error, { separator: '; ', cap: 5 }) };
}

// A fence's language: the first word of its info string, as the web reads it when it draws one.
const FENCE_LANG = /^\w+/;

// What is wrong with each ```wireframe fence in a text, numbered from 1; empty when all draw.
// Fences are the shared rule's (`fenceOpening` / `closesFence`: ``` or ~~~, up to 3 spaces before,
// closed by a run of the same character at least as long), so the fences checked here are the
// ones the web draws; another fence's content is skipped whole.
export function wireframeFenceErrors(text: string): string[] {
  const lines = splitLines(text);
  const errors: string[] = [];
  let fence = 0;
  let n = 0;
  while (n < lines.length) {
    const opening = fenceOpening(lines.at(n) ?? '');
    n += 1;
    if (opening === null) continue;
    const block = fencedBlock(lines, n, opening);
    n = block.next;
    if (FENCE_LANG.exec(opening.info)?.[0] !== WIREFRAME_FENCE) continue;
    fence += 1;
    const result = block.closed
      ? parseWireframeFence(block.body.join('\n'))
      : { ok: false as const, error: 'it is never closed' };
    if (!result.ok) errors.push(`wireframe ${String(fence)}: ${result.error}`);
  }
  return errors;
}

// The lines of the block `opening` opened, from line index `start` to its closing line (or the end):
// its body, whether it closed, and the index after it.
function fencedBlock(
  lines: readonly string[],
  start: number,
  opening: Fence,
): { body: string[]; closed: boolean; next: number } {
  const body: string[] = [];
  for (let n = start; n < lines.length; n += 1) {
    const line = lines.at(n) ?? '';
    if (closesFence(line, opening)) return { body, closed: true, next: n + 1 };
    body.push(line);
  }
  return { body, closed: false, next: lines.length };
}
